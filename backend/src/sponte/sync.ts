import pino from "pino";
import { config } from "../config.js";
import { getDb } from "../db/connection.js";
import { recordSyncError, recordSyncSuccess } from "../sync/state.js";
import {
  CODIGOS_CREDENCIAL,
  SponteError,
  chamarSponte,
  type MetodoSponte,
} from "./client.js";
import { dataBR, inteiro, periodo, semDadosSensiveis, texto, valor } from "./parse.js";
import { gravarUnidades, lerUnidades, type UnidadeSponte } from "./unidades.js";

/**
 * Sync do Sponte: le as unidades (tabela `units` do MySQL ou exportacao dela) e espelha no
 * SQLite contas a receber, contas a pagar e matriculas.
 *
 * Estrategia por unidade, a cada ciclo:
 *  - Receber e pagar: recarrega por VENCIMENTO, em janelas trimestrais, de
 *    SPONTE_HISTORICO_DESDE ate hoje + 90 dias. Cada janela que volta OK
 *    substitui o que havia nela (parcela apagada/cancelada no Sponte some
 *    daqui tambem). Depois le os PAGAMENTOS dos ultimos 60 dias, que pegam
 *    parcela antiga (vencida antes do historico) paga agora.
 *  - Matriculas: le por data de matricula (desde 2020) e depois por data de
 *    encerramento (janelas anuais), que atualiza o contrato que deixou de
 *    ser vigente.
 *
 * Uma janela com erro nao apaga nada: os dados anteriores dela ficam.
 */

const logger = pino({
  level: config.LOG_LEVEL,
  transport: { target: "pino-pretty", options: { colorize: true } },
});

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isoDia(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function somarDias(iso: string, dias: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return isoDia(d);
}

/** Quebra [inicio, fim] em janelas de `meses` meses (a ultima pode ser menor). */
export function janelas(inicio: string, fim: string, meses: number): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let cursor = new Date(`${inicio}T00:00:00Z`);
  const limite = new Date(`${fim}T00:00:00Z`);
  while (cursor <= limite) {
    const prox = new Date(cursor);
    prox.setUTCMonth(prox.getUTCMonth() + meses);
    const ultimo = new Date(prox);
    ultimo.setUTCDate(ultimo.getUTCDate() - 1);
    out.push([isoDia(cursor), isoDia(ultimo < limite ? ultimo : limite)]);
    cursor = prox;
  }
  return out;
}

type Contexto = {
  unidade: UnidadeSponte;
  agora: string;
  erros: string[];
};

class CredencialInvalida extends Error {}

async function chamar(
  ctx: Contexto,
  metodo: MetodoSponte,
  parametros: string,
): Promise<Record<string, unknown>[] | null> {
  const inicio = Date.now();
  const iniciadoEm = new Date().toISOString();
  let linhas = 0;
  let retorno: string | null = null;
  let erro: string | null = null;
  try {
    const r = await chamarSponte(metodo, ctx.unidade, { sParametrosBusca: parametros });
    linhas = r.itens.length;
    retorno = r.retorno;
    return r.itens;
  } catch (err) {
    erro = err instanceof Error ? err.message : String(err);
    if (err instanceof SponteError && err.codigo !== null && CODIGOS_CREDENCIAL.has(err.codigo)) {
      throw new CredencialInvalida(erro);
    }
    ctx.erros.push(`${metodo} [${parametros}]: ${erro}`);
    return null;
  } finally {
    getDb()
      .prepare(
        `INSERT INTO sponte_sync_log
           (codigo_cliente, metodo, parametros, iniciado_em, duracao_ms, linhas, retorno, erro)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(ctx.unidade.codigoCliente, metodo, parametros, iniciadoEm, Date.now() - inicio, linhas, retorno, erro);
    if (config.SPONTE_PAUSA_MS > 0) await espera(config.SPONTE_PAUSA_MS);
  }
}

function raw(item: Record<string, unknown>): string {
  const { Disciplinas: _d, DisciplinasComTurma: _dt, ...resto } = item;
  return JSON.stringify(semDadosSensiveis(resto));
}

// ---------------------------------------------------------------------------
// Contas a receber / a pagar
// ---------------------------------------------------------------------------

type TipoConta = "receber" | "pagar";

const CONTA = {
  receber: { metodo: "GetParcelas", tabela: "sponte_parcelas_receber", id: "conta_receber_id", campoId: "ContaReceberID" },
  pagar: { metodo: "GetParcelasPagar", tabela: "sponte_parcelas_pagar", id: "conta_pagar_id", campoId: "ContaPagarID" },
} as const;

export function linhaParcela(tipo: TipoConta, item: Record<string, unknown>, codigoCliente: number, agora: string) {
  const id = inteiro(item[CONTA[tipo].campoId]);
  if (id === null || id <= 0) return null;
  return {
    codigo_cliente: codigoCliente,
    id,
    numero_parcela: texto(item.NumeroParcela) ?? "0",
    aluno_id: inteiro(item.AlunoID),
    situacao: texto(item.SituacaoParcela),
    vencimento: dataBR(item.Vencimento),
    data_pagamento: dataBR(item.DataPagamento),
    valor_parcela: valor(item.ValorParcela),
    valor_pago: valor(item.ValorPago),
    categoria_id: inteiro(item.CategoriaID),
    categoria: texto(item.Categoria),
    forma_cobranca: texto(item.FormaCobranca),
    tipo_recebimento: texto(item.TipoRecebimento),
    raw_json: raw(item),
    synced_at: agora,
  };
}

function gravarParcelas(
  tipo: TipoConta,
  ctx: Contexto,
  itens: Record<string, unknown>[],
  substituirVencimento?: [string, string],
): number {
  const { tabela, id } = CONTA[tipo];
  const db = getDb();
  const colAluno = tipo === "receber" ? "aluno_id," : "";
  const valAluno = tipo === "receber" ? "@aluno_id," : "";
  const upsert = db.prepare(
    `INSERT OR REPLACE INTO ${tabela}
       (codigo_cliente, ${id}, numero_parcela, ${colAluno} situacao, vencimento, data_pagamento,
        valor_parcela, valor_pago, categoria_id, categoria, forma_cobranca, tipo_recebimento,
        raw_json, synced_at)
     VALUES (@codigo_cliente, @id, @numero_parcela, ${valAluno} @situacao, @vencimento, @data_pagamento,
        @valor_parcela, @valor_pago, @categoria_id, @categoria, @forma_cobranca, @tipo_recebimento,
        @raw_json, @synced_at)`,
  );
  let n = 0;
  db.transaction(() => {
    if (substituirVencimento) {
      db.prepare(
        `DELETE FROM ${tabela} WHERE codigo_cliente = ? AND vencimento BETWEEN ? AND ?`,
      ).run(ctx.unidade.codigoCliente, substituirVencimento[0], substituirVencimento[1]);
    }
    for (const item of itens) {
      const linha = linhaParcela(tipo, item, ctx.unidade.codigoCliente, ctx.agora);
      if (!linha) continue;
      if (tipo === "pagar") delete (linha as Partial<typeof linha>).aluno_id;
      upsert.run(linha);
      n++;
    }
  })();
  return n;
}

async function syncContas(tipo: TipoConta, ctx: Contexto, hoje: string): Promise<number> {
  const { metodo } = CONTA[tipo];
  let total = 0;
  for (const janela of janelas(config.SPONTE_HISTORICO_DESDE, somarDias(hoje, 90), 3)) {
    const itens = await chamar(ctx, metodo, periodo("DataVencimento", janela[0], janela[1]));
    if (itens) total += gravarParcelas(tipo, ctx, itens, janela);
  }
  const pagos = await chamar(ctx, metodo, periodo("DataPagamento", somarDias(hoje, -60), hoje));
  if (pagos) total += gravarParcelas(tipo, ctx, pagos);
  return total;
}

// ---------------------------------------------------------------------------
// Matriculas
// ---------------------------------------------------------------------------

export function linhaMatricula(item: Record<string, unknown>, codigoCliente: number, agora: string) {
  const contrato = inteiro(item.ContratoID);
  const aulaLivre = inteiro(item.ContratoAulaLivreID);
  const chave =
    contrato && contrato > 0 ? `T${contrato}` : aulaLivre && aulaLivre > 0 ? `L${aulaLivre}` : null;
  if (!chave) return null;
  return {
    codigo_cliente: codigoCliente,
    contrato_key: chave,
    aluno_id: inteiro(item.AlunoID),
    situacao_id: inteiro(item.SituacaoID),
    situacao: texto(item.Situacao),
    tipo_contrato_id: inteiro(item.TipoContratoID),
    curso: texto(item.NomeCurso),
    turma: texto(item.NomeTurma),
    numero_contrato: texto(item.NumeroContrato),
    data_matricula: dataBR(item.DataMatricula),
    data_inicio: dataBR(item.DataInicio),
    data_termino: dataBR(item.DataTermino),
    data_encerramento: dataBR(item.DataEncerramento),
    raw_json: raw(item),
    synced_at: agora,
  };
}

function gravarMatriculas(ctx: Contexto, itens: Record<string, unknown>[]): Set<string> {
  const db = getDb();
  const upsert = db.prepare(
    `INSERT OR REPLACE INTO sponte_matriculas
       (codigo_cliente, contrato_key, aluno_id, situacao_id, situacao, tipo_contrato_id, curso, turma,
        numero_contrato, data_matricula, data_inicio, data_termino, data_encerramento, raw_json, synced_at)
     VALUES (@codigo_cliente, @contrato_key, @aluno_id, @situacao_id, @situacao, @tipo_contrato_id, @curso,
        @turma, @numero_contrato, @data_matricula, @data_inicio, @data_termino, @data_encerramento,
        @raw_json, @synced_at)`,
  );
  const chaves = new Set<string>();
  db.transaction(() => {
    for (const item of itens) {
      const linha = linhaMatricula(item, ctx.unidade.codigoCliente, ctx.agora);
      if (!linha) continue;
      upsert.run(linha);
      chaves.add(linha.contrato_key);
    }
  })();
  return chaves;
}

/**
 * Matriculas sao poucas por unidade, entao a leitura por data de matricula
 * vai mais longe que o historico financeiro: contrato de 2023 que segue
 * vigente precisa entrar na contagem de alunos ativos.
 *
 * Nao use o filtro SituacaoID=1 para achar os vigentes: em Londrina ele
 * devolveu "43 - Nenhum registro" com contratos de aula livre vigentes na
 * base. Contrato que encerra e atualizado pela janela de DataEncerramento.
 */
const MATRICULAS_DESDE = "2020-01-01";

async function syncMatriculas(ctx: Contexto, hoje: string): Promise<number> {
  const desdeMatricula =
    config.SPONTE_HISTORICO_DESDE < MATRICULAS_DESDE ? config.SPONTE_HISTORICO_DESDE : MATRICULAS_DESDE;
  let total = 0;
  for (const janela of janelas(desdeMatricula, hoje, 12)) {
    const itens = await chamar(ctx, "GetMatriculas", periodo("DataMatricula", janela[0], janela[1]));
    if (itens) total += gravarMatriculas(ctx, itens).size;
  }
  // Por ultimo: um contrato encerrado recentemente sobrescreve a versao
  // "Vigente" que a janela de matricula possa ter gravado antes.
  for (const janela of janelas(config.SPONTE_HISTORICO_DESDE, hoje, 12)) {
    const itens = await chamar(ctx, "GetMatriculas", periodo("DataEncerramento", janela[0], janela[1]));
    if (itens) total += gravarMatriculas(ctx, itens).size;
  }
  return total;
}

/**
 * Alunos ativos pelo cadastro do Sponte (SituacaoAlunoID=-1, "Ativo"): e o
 * numero que a escola ve no Sponte. So o contrato vigente nao basta: em
 * Tatui (dez/2026) 135 alunos inativos no cadastro seguiam com contrato de
 * aula livre "Vigente" e sem data de termino, e o BI contava 223 ativos
 * contra 89 do Sponte.
 *
 * GetAlunos devolve o cadastro inteiro (CPF, endereco, senha do portal).
 * Daqui so sai o AlunoID; o resto nao e gravado nem logado.
 */
async function syncAlunosAtivos(ctx: Contexto): Promise<number> {
  const itens = await chamar(ctx, "GetAlunos", "SituacaoAlunoID=-1");
  if (!itens) return 0;
  const ids = [
    ...new Set(
      itens.map((i) => inteiro(i.AlunoID)).filter((n): n is number => n !== null && n > 0),
    ),
  ];
  const db = getDb();
  const c = ctx.unidade.codigoCliente;
  db.transaction(() => {
    db.prepare(`DELETE FROM sponte_alunos_ativos WHERE codigo_cliente = ?`).run(c);
    const ins = db.prepare(
      `INSERT INTO sponte_alunos_ativos (codigo_cliente, aluno_id, synced_at) VALUES (?, ?, ?)`,
    );
    for (const id of ids) ins.run(c, id, ctx.agora);
    db.prepare(
      `INSERT INTO sponte_alunos_leitura (codigo_cliente, lido_em) VALUES (?, ?)
       ON CONFLICT(codigo_cliente) DO UPDATE SET lido_em = excluded.lido_em`,
    ).run(c, ctx.agora);
  })();
  return ids.length;
}

// ---------------------------------------------------------------------------
// Orquestracao
// ---------------------------------------------------------------------------

export type ResultadoUnidade = {
  codigoCliente: number;
  nome: string;
  ok: boolean;
  receber: number;
  pagar: number;
  matriculas: number;
  alunosAtivos: number;
  erros: string[];
};

export async function syncUnidade(unidade: UnidadeSponte, hoje = isoDia(new Date())): Promise<ResultadoUnidade> {
  const ctx: Contexto = { unidade, agora: new Date().toISOString(), erros: [] };
  const res: ResultadoUnidade = {
    codigoCliente: unidade.codigoCliente,
    nome: unidade.nome,
    ok: false,
    receber: 0,
    pagar: 0,
    matriculas: 0,
    alunosAtivos: 0,
    erros: ctx.erros,
  };
  try {
    res.receber = await syncContas("receber", ctx, hoje);
    res.pagar = await syncContas("pagar", ctx, hoje);
    res.matriculas = await syncMatriculas(ctx, hoje);
    res.alunosAtivos = await syncAlunosAtivos(ctx);
  } catch (err) {
    ctx.erros.push(err instanceof Error ? err.message : String(err));
  }
  res.ok = ctx.erros.length === 0;

  const db = getDb();
  if (res.ok) {
    db.prepare(`UPDATE sponte_unidades SET ultimo_sync_ok_em = ?, ultimo_erro = NULL WHERE codigo_cliente = ?`)
      .run(new Date().toISOString(), unidade.codigoCliente);
  } else {
    db.prepare(`UPDATE sponte_unidades SET ultimo_erro = ?, ultimo_erro_em = ? WHERE codigo_cliente = ?`)
      .run(ctx.erros.slice(0, 3).join(" | ").slice(0, 1000), new Date().toISOString(), unidade.codigoCliente);
  }
  return res;
}

let emAndamento = false;

export async function syncSponte(opts: { codigos?: number[] } = {}): Promise<ResultadoUnidade[]> {
  if (emAndamento) {
    logger.info("sync sponte adiado: ciclo anterior ainda em andamento");
    return [];
  }
  emAndamento = true;
  try {
    const todas = await lerUnidades();
    gravarUnidades(todas);
    const alvo = opts.codigos?.length
      ? todas.filter((u) => opts.codigos!.includes(u.codigoCliente))
      : todas;

    getDb()
      .prepare(`DELETE FROM sponte_sync_log WHERE iniciado_em < ?`)
      .run(new Date(Date.now() - 30 * 86_400_000).toISOString());

    const resultados: ResultadoUnidade[] = [];
    for (const unidade of alvo) {
      const inicio = Date.now();
      const r = await syncUnidade(unidade);
      resultados.push(r);
      logger[r.ok ? "info" : "warn"](
        { unidade: r.nome, codigo: r.codigoCliente, receber: r.receber, pagar: r.pagar, matriculas: r.matriculas, alunosAtivos: r.alunosAtivos, erros: r.erros.length, ms: Date.now() - inicio },
        "sync sponte unidade",
      );
    }
    const ok = resultados.filter((r) => r.ok).length;
    if (ok > 0 || resultados.length === 0) {
      recordSyncSuccess({ entity: "sponte", rowCount: ok, fullSync: true });
    }
    if (ok < resultados.length) {
      recordSyncError("sponte", new Error(`${resultados.length - ok} de ${resultados.length} unidades com erro`));
    }
    return resultados;
  } catch (err) {
    recordSyncError("sponte", err);
    throw err;
  } finally {
    emAndamento = false;
  }
}
