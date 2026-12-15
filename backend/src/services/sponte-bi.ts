import { getDb } from "../db/connection.js";
import { getSyncState } from "../sync/state.js";
import { unidadeFechada } from "../sponte/fechadas.js";
import { UNIDADES_FORA_DO_SPONTE } from "../sponte/fora-do-sponte.js";

/**
 * BI das unidades My Robot School (dados do Sponte).
 *
 * Regras, todas aqui para poderem mudar sem refazer a carga. Foram ajustadas
 * contra a base real em nov/2026 (25 unidades):
 *
 *  - Receita: soma do valor PAGO das parcelas a receber com data de pagamento
 *    no periodo e ate HOJE (cartao e recorrencia gravam a data em que o
 *    dinheiro cai, que pode ser futura), fora as canceladas. "De alunos" =
 *    parcela com AlunoID; o resto vai para "outras receitas".
 *  - Movimento nao operacional (Capital de Giro, emprestimo, aporte, mutuo,
 *    ajuste de caixa, suprimento) NAO e receita: sai da receita, do saldo e
 *    das quebras e aparece separado em `aportes`. Barra da Tijuca tinha
 *    R$ 600 mil de Capital de Giro lancado como conta a receber.
 *  - Despesas: soma do valor pago das contas a pagar no periodo (ate hoje).
 *    So ~5 das 19 unidades lancam despesa no Sponte, entao o saldo so soma
 *    as unidades com despesa de pelo menos DESPESA_MINIMA_PCT da receita e
 *    baixa em dia; as outras ficam com saldo nulo.
 *  - Inadimplencia (posicao de HOJE): parcela de aluno ATIVO (ver abaixo),
 *    nao cancelada, nao quitada, nao renegociada (a divida migrou para as
 *    parcelas novas), com saldo em aberto e vencida ha pelo menos
 *    `diasAtraso` dias. O % e o aberto sobre tudo o que venceu ate o corte
 *    para esses alunos. O aberto de ex-alunos sai separado (vencido_ex_alunos).
 *  - Unidade que nao da baixa de pagamento no Sponte fica fora da
 *    inadimplencia, com aviso na tela: sem baixa, toda parcela parece vencida.
 *    Criterio: nenhuma baixa nos ultimos 60 dias (Maringa parou em set/2025)
 *    OU menos de 30% quitado entre as parcelas vencidas ha 30-120 dias (Porto
 *    Alegre: ~8%, R$ 500 mil "em aberto" que eram baixas feitas fora).
 *  - Alunos ativos: alunos com a situacao "Ativo" no cadastro do Sponte
 *    (posicao de hoje), o mesmo numero que a escola ve la. Unidade cujo
 *    cadastro ainda nao foi lido conta pelo contrato Vigente. Contrato
 *    vigente de aluno inativo e erro de cadastro da escola: sai em
 *    `contratos_abertos_inativos` para ela encerrar no Sponte.
 *  - Contas a receber e a pagar (posicao de hoje, nao depende do periodo):
 *    saldo em aberto por faixa de atraso. A receber de unidade sem baixa fica
 *    fora do total (seria dinheiro ja recebido fora do Sponte).
 *  - Unidade lida sem nenhuma parcela a receber no historico nao lanca o
 *    financeiro no Sponte (Goiania): aviso proprio, separado de "sem baixa".
 *  - Matriculas novas / rematriculas: contratos com data de matricula no
 *    periodo, pelo TipoContratoID do Sponte (-1 matricula, -2 rematricula),
 *    sem pre-matricula.
 *  - Saidas: contratos Rescindidos, Cancelados ou Trancados com data de
 *    encerramento no periodo. Encerrado (fim natural do contrato) nao conta.
 *  - Consolidado so soma unidades em reais (moeda BRL).
 *  - Unidade fechada (sponte/fechadas.ts) continua no BI com o historico e a
 *    marca `fechada`; nao entra nos avisos de "sem acesso" nem "sem baixa".
 */

export type FiltroUnidades = { modo: "todas" } | { modo: "lista"; codigos: number[] };

export type ParamsResumo = {
  inicio: string;
  fim: string;
  unidades: FiltroUnidades;
  diasAtraso: number;
  hoje?: string;
};

const SIT = `LOWER(COALESCE(situacao, ''))`;
const CANCELADA = `${SIT} LIKE '%cancel%'`;
const QUITADA = `${SIT} LIKE '%quit%'`;
const RENEGOCIADA = `${SIT} LIKE '%renegoci%'`;
const ABERTO = `(NOT ${CANCELADA} AND NOT ${QUITADA} AND NOT ${RENEGOCIADA} AND (valor_parcela - valor_pago) > 0.009)`;
const DEVIDA = `(NOT ${CANCELADA} AND NOT ${RENEGOCIADA})`;

/** Categorias de dinheiro que entra mas nao e receita. `_` cobre acento. */
const CAT = `LOWER(COALESCE(categoria, ''))`;
export const NAO_OPERACIONAL = `(${[
  "capital de giro",
  "empr_stimo",
  "emprest",
  "aporte",
  "m_tuo",
  "ajuste de caixa",
  "suprimento",
]
  .map((p) => `${CAT} LIKE '%${p}%'`)
  .join(" OR ")})`;

const SAIDA_SITUACOES = [3, 4, 5];
const DIAS_SEM_BAIXA = 60;
/** % minimo de parcelas quitadas (vencidas ha 30-120 dias) para confiar na inadimplencia. */
const TAXA_BAIXA_MINIMA = 30;
/** Abaixo disso a taxa nao e calculada (unidade pequena demais para julgar). */
const MIN_PARCELAS_TAXA = 10;
/**
 * Despesa minima (em % da receita da unidade) para a unidade entrar no saldo.
 * Quem lanca as contas no Sponte fica acima de ~25% (Tatui, Goianesia, Porto
 * Velho, Piracicaba); Macae lancou 8% em out/2026 e entraria com a receita
 * quase inteira como saldo.
 */
const DESPESA_MINIMA_PCT = 20;

/** Despesa lancada e completa o bastante para o saldo da unidade fazer sentido. */
function saldoConfiavel(receita: number, despesa: number, emDia: boolean): boolean {
  return emDia && despesa > 0 && despesa >= (receita * DESPESA_MINIMA_PCT) / 100;
}

type Unidade = {
  codigo_cliente: number;
  nome: string;
  moeda: string | null;
  ativa: number;
  ultimo_sync_ok_em: string | null;
  ultimo_erro: string | null;
};

function hojeIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function menosDias(iso: string, dias: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - dias);
  return d.toISOString().slice(0, 10);
}

/** 12 meses terminando no mes de `fim`, em "AAAA-MM". */
export function mesesAte(fim: string, quantos = 12): string[] {
  const [ano, mes] = fim.split("-").map(Number);
  const out: string[] = [];
  for (let i = quantos - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(ano, mes - 1 - i, 1));
    out.push(d.toISOString().slice(0, 7));
  }
  return out;
}

function ultimoDiaDoMes(anoMes: string): string {
  const [ano, mes] = anoMes.split("-").map(Number);
  return new Date(Date.UTC(ano, mes, 0)).toISOString().slice(0, 10);
}

/**
 * Chave para juntar categorias que cada unidade cadastra de um jeito:
 * "Mensalidades" e "Mensalidade", "MATRICULA" e "Matrícula". Tira acento,
 * caixa, espacos extras e o plural simples (s final) de cada palavra.
 */
export function chaveCategoria(nome: string): string {
  const chave = nome
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => (p.length > 3 && p.endsWith("s") ? p.slice(0, -1) : p))
    .join(" ");
  // A multa por cancelar o contrato vem com tres nomes (dez/2026): "Rescisao
  // Contratual" (Tatui), "Multa Rescisoria" (Criciuma) e "RECISÃO" (Piracicaba).
  if (/\bre(s)?cis/.test(chave)) return "multa rescisoria";
  return chave;
}

/** Rotulo fixo para grupos cuja grafia mais comum nao serve de nome. */
const ROTULO_CATEGORIA: Record<string, string> = { "multa rescisoria": "Multa rescisória" };

/** Soma as linhas com a mesma chave; o rotulo e a grafia com mais valor. */
export function agruparPorNome(linhas: Array<{ nome: string; valor: number }>) {
  const grupos = new Map<string, { nome: string; maior: number; valor: number }>();
  for (const l of linhas) {
    const k = chaveCategoria(l.nome);
    const g = grupos.get(k);
    if (!g) grupos.set(k, { nome: ROTULO_CATEGORIA[k] ?? l.nome, maior: l.valor, valor: l.valor });
    else {
      g.valor += l.valor;
      if (l.valor > g.maior) {
        g.maior = l.valor;
        g.nome = ROTULO_CATEGORIA[k] ?? l.nome;
      }
    }
  }
  return [...grupos.values()]
    .map(({ nome, valor }) => ({ nome, valor }))
    .sort((a, b) => b.valor - a.valor);
}

/** Erro do sync em linguagem de gestor, pelo codigo de retorno do Sponte. */
export function motivoSemAcesso(erro: string | null): string {
  const codigo = Number(/Sponte (\d+)/.exec(erro ?? "")?.[1]);
  if (codigo === 24) return "código não encontrado no Sponte";
  if (codigo === 123) return "conta bloqueada no Sponte";
  if (codigo === 23 || codigo === 25) return "token inválido";
  return "erro de leitura";
}

export function listarUnidadesSponte() {
  const unidades = getDb()
    .prepare(
      `SELECT codigo_cliente, nome, empresa, cnpj, moeda, ativa, ultimo_sync_ok_em, ultimo_erro, ultimo_erro_em
         FROM sponte_unidades ORDER BY ativa DESC, nome`,
    )
    .all() as Array<{ codigo_cliente: number }>;
  return { unidades: unidades.map((u) => ({ ...u, fechada: unidadeFechada(u.codigo_cliente) })) };
}

type PorUnidade = Map<number, number>;

function somaPorUnidade(sql: string, params: unknown[]): PorUnidade {
  const rows = getDb().prepare(sql).all(...params) as Array<{ codigo_cliente: number; v: number | null }>;
  return new Map(rows.map((r) => [r.codigo_cliente, r.v ?? 0]));
}

/** Faixas de atraso das contas em aberto, em dias desde o vencimento. */
export const FAIXAS_CONTAS = ["a_vencer", "ate_29", "de_30_59", "de_60_89", "de_90"] as const;
export type FaixaConta = (typeof FAIXAS_CONTAS)[number];
export type ContasPorFaixa = Record<FaixaConta, { valor: number; parcelas: number }>;

export function contasVazias(): ContasPorFaixa {
  return Object.fromEntries(FAIXAS_CONTAS.map((f) => [f, { valor: 0, parcelas: 0 }])) as ContasPorFaixa;
}

export function somarContas(lista: ContasPorFaixa[]): ContasPorFaixa {
  const total = contasVazias();
  for (const c of lista) {
    for (const f of FAIXAS_CONTAS) {
      total[f].valor += c[f].valor;
      total[f].parcelas += c[f].parcelas;
    }
  }
  return total;
}

/**
 * Saldo em aberto de hoje (nao cancelado, nao quitado, nao renegociado) por
 * faixa: a vencer, atrasado ate 29 dias, 30-59, 60-89 e 90+. Movimento nao
 * operacional (Capital de Giro de Barra da Tijuca) fica fora.
 */
function contasPorFaixa(
  tabela: "sponte_parcelas_receber" | "sponte_parcelas_pagar",
  inUnidades: string,
  codigos: number[],
  hoje: string,
): Map<number, ContasPorFaixa> {
  const linhas = getDb()
    .prepare(
      `SELECT codigo_cliente,
              CASE WHEN vencimento >= ? THEN 'a_vencer'
                   WHEN vencimento > ? THEN 'ate_29'
                   WHEN vencimento > ? THEN 'de_30_59'
                   WHEN vencimento > ? THEN 'de_60_89'
                   ELSE 'de_90' END AS faixa,
              SUM(valor_parcela - valor_pago) AS valor, COUNT(*) AS parcelas
         FROM ${tabela}
        WHERE ${inUnidades} AND vencimento IS NOT NULL AND ${ABERTO} AND NOT ${NAO_OPERACIONAL}
        GROUP BY codigo_cliente, faixa`,
    )
    .all(hoje, menosDias(hoje, 30), menosDias(hoje, 60), menosDias(hoje, 90), ...codigos) as Array<{
    codigo_cliente: number;
    faixa: FaixaConta;
    valor: number;
    parcelas: number;
  }>;
  const out = new Map<number, ContasPorFaixa>();
  for (const l of linhas) {
    if (!out.has(l.codigo_cliente)) out.set(l.codigo_cliente, contasVazias());
    out.get(l.codigo_cliente)![l.faixa] = { valor: l.valor ?? 0, parcelas: l.parcelas };
  }
  return out;
}

export function resumoSponte(p: ParamsResumo) {
  const db = getDb();
  const hoje = p.hoje ?? hojeIso();
  const corteVencimento = menosDias(hoje, Math.max(0, p.diasAtraso));
  // Dinheiro so conta quando ja entrou: periodo cortado em hoje.
  const fimCaixa = p.fim < hoje ? p.fim : hoje;

  const todas = db
    .prepare(`SELECT codigo_cliente, nome, moeda, ativa, ultimo_sync_ok_em, ultimo_erro FROM sponte_unidades`)
    .all() as Unidade[];
  const escolhidas =
    p.unidades.modo === "todas"
      ? todas.filter((u) => u.ativa === 1)
      : todas.filter((u) => (p.unidades as { codigos: number[] }).codigos.includes(u.codigo_cliente));
  // Unidade que nunca foi lida (codigo inexistente, conta bloqueada) nao tem
  // dado nenhum: sai do ranking e dos totais e aparece so na lista de acesso.
  // Fechada nunca lida (o Sponte ja apagou o cliente) tambem fica sem dado,
  // mas aparece como fechada, nao como problema de acesso.
  const nuncaLidas = escolhidas.filter((u) => !u.ultimo_sync_ok_em && u.ultimo_erro);
  const semAcesso = nuncaLidas.filter((u) => !unidadeFechada(u.codigo_cliente));
  const selecionadas = escolhidas.filter((u) => !nuncaLidas.includes(u));
  const codigos = selecionadas.map((u) => u.codigo_cliente);
  const brl = new Set(selecionadas.filter((u) => u.moeda === "BRL").map((u) => u.codigo_cliente));

  // `IN (...)` com a lista de unidades selecionadas. Lista vazia nao casa nada.
  const inUnidades = codigos.length > 0 ? `codigo_cliente IN (${codigos.map(() => "?").join(",")})` : "0";

  // Ultima baixa de pagamento ate hoje, por unidade: diz se o financeiro do
  // Sponte esta em uso.
  const ultimoPagamento = new Map(
    (
      db
        .prepare(
          `SELECT codigo_cliente, MAX(data_pagamento) AS d FROM sponte_parcelas_receber
            WHERE ${inUnidades} AND data_pagamento <= ? AND valor_pago > 0 GROUP BY codigo_cliente`,
        )
        .all(...codigos, hoje) as Array<{ codigo_cliente: number; d: string | null }>
    ).map((r) => [r.codigo_cliente, r.d]),
  );
  const limiteBaixa = menosDias(hoje, DIAS_SEM_BAIXA);

  // Taxa de baixa: das parcelas que venceram entre 120 e 30 dias atras, quantas
  // estao quitadas no Sponte. Porto Alegre tinha baixas recentes, mas quitava
  // 8 de ~60 parcelas por mes: o dinheiro e registrado fora do Sponte.
  const taxaBaixa = new Map(
    (
      db
        .prepare(
          `SELECT codigo_cliente, SUM(${QUITADA}) AS quit, COUNT(*) AS total FROM sponte_parcelas_receber
            WHERE ${inUnidades} AND vencimento BETWEEN ? AND ? AND ${DEVIDA}
            GROUP BY codigo_cliente`,
        )
        .all(...codigos, menosDias(hoje, 120), menosDias(hoje, 30)) as Array<{
        codigo_cliente: number;
        quit: number;
        total: number;
      }>
    ).map((r) => [r.codigo_cliente, r]),
  );
  const taxaDe = (c: number) => {
    const t = taxaBaixa.get(c);
    return t && t.total >= MIN_PARCELAS_TAXA ? (t.quit / t.total) * 100 : null;
  };
  const financeiroEmDia = (c: number) => {
    if ((ultimoPagamento.get(c) ?? "") < limiteBaixa) return false;
    const taxa = taxaDe(c);
    return taxa === null || taxa >= TAXA_BAIXA_MINIMA;
  };

  const caixa = (tabela: string, extra: string) =>
    somaPorUnidade(
      `SELECT codigo_cliente, SUM(valor_pago) AS v FROM ${tabela}
        WHERE ${inUnidades} AND data_pagamento BETWEEN ? AND ? AND NOT ${CANCELADA} ${extra}
        GROUP BY codigo_cliente`,
      [...codigos, p.inicio, fimCaixa],
    );
  const receitaAlunos = caixa(
    "sponte_parcelas_receber",
    `AND NOT ${NAO_OPERACIONAL} AND COALESCE(aluno_id, 0) > 0`,
  );
  const outrasReceitas = caixa(
    "sponte_parcelas_receber",
    `AND NOT ${NAO_OPERACIONAL} AND COALESCE(aluno_id, 0) <= 0`,
  );
  const aportes = caixa("sponte_parcelas_receber", `AND ${NAO_OPERACIONAL}`);
  const despesas = caixa("sponte_parcelas_pagar", `AND NOT ${NAO_OPERACIONAL}`);

  // Inadimplencia separada em dois grupos. Em Londrina, 92% do aberto era de
  // ex-alunos: contrato rescindido cujas parcelas seguem "Pendente" no Sponte.
  // Ativo = situacao "Ativo" no cadastro do Sponte; antes da primeira leitura
  // do cadastro da unidade, contrato vigente.
  const ATIVO = `(CASE WHEN EXISTS (SELECT 1 FROM sponte_alunos_leitura l
                    WHERE l.codigo_cliente = sponte_parcelas_receber.codigo_cliente)
                  THEN aluno_id IN (SELECT a.aluno_id FROM sponte_alunos_ativos a
                    WHERE a.codigo_cliente = sponte_parcelas_receber.codigo_cliente)
                  ELSE aluno_id IN (SELECT m.aluno_id FROM sponte_matriculas m
                    WHERE m.codigo_cliente = sponte_parcelas_receber.codigo_cliente AND m.situacao_id = 1)
                  END)`;
  // "30+ dias": venceu ha 30 dias ou mais (vencimento <= hoje - 30). Parcela
  // que vence hoje ainda nao esta atrasada.
  const vencido = (select: string, filtro: string) =>
    somaPorUnidade(
      `SELECT codigo_cliente, ${select} AS v FROM sponte_parcelas_receber
        WHERE ${inUnidades} AND vencimento <= ? AND vencimento < ? AND ${filtro}
        GROUP BY codigo_cliente`,
      [...codigos, corteVencimento, hoje],
    );
  const vencidoAberto = vencido("SUM(valor_parcela - valor_pago)", `${ABERTO} AND ${ATIVO}`);
  const vencidoTotal = vencido("SUM(valor_parcela)", `${DEVIDA} AND ${ATIVO}`);
  const alunosInadimplentes = vencido("COUNT(DISTINCT aluno_id)", `${ABERTO} AND ${ATIVO}`);
  const vencidoExAlunos = vencido("SUM(valor_parcela - valor_pago)", `${ABERTO} AND NOT (${ATIVO})`);
  const exAlunosDevedores = vencido(
    "COUNT(DISTINCT aluno_id)",
    `${ABERTO} AND NOT (${ATIVO}) AND COALESCE(aluno_id, 0) > 0`,
  );

  // Unidades com o cadastro de alunos ja lido (GetAlunos). As demais contam
  // os ativos pelo contrato vigente.
  const cadastroLido = new Set(
    (
      db
        .prepare(`SELECT codigo_cliente FROM sponte_alunos_leitura WHERE ${inUnidades}`)
        .all(...codigos) as Array<{ codigo_cliente: number }>
    ).map((r) => r.codigo_cliente),
  );
  const ativosCadastro = somaPorUnidade(
    `SELECT codigo_cliente, COUNT(*) AS v FROM sponte_alunos_ativos
      WHERE ${inUnidades} GROUP BY codigo_cliente`,
    codigos,
  );
  const alunosContratoVigente = somaPorUnidade(
    `SELECT codigo_cliente, COUNT(DISTINCT aluno_id) AS v FROM sponte_matriculas
      WHERE ${inUnidades} AND situacao_id = 1
      GROUP BY codigo_cliente`,
    codigos,
  );
  // Aluno inativo no cadastro com contrato ainda "Vigente": a escola tirou o
  // aluno e nao encerrou o contrato (Tatui, dez/2026: 135).
  const contratosAbertosInativos = somaPorUnidade(
    `SELECT codigo_cliente, COUNT(DISTINCT aluno_id) AS v FROM sponte_matriculas m
      WHERE ${inUnidades} AND situacao_id = 1
        AND codigo_cliente IN (SELECT codigo_cliente FROM sponte_alunos_leitura)
        AND aluno_id NOT IN (SELECT a.aluno_id FROM sponte_alunos_ativos a WHERE a.codigo_cliente = m.codigo_cliente)
      GROUP BY codigo_cliente`,
    codigos,
  );
  const alunosAtivosDe = (c: number) =>
    cadastroLido.has(c) ? (ativosCadastro.get(c) ?? 0) : (alunosContratoVigente.get(c) ?? 0);

  // Unidade sem nenhuma parcela a receber no historico nao lanca o financeiro
  // no Sponte (Goiania, dez/2026: 99 alunos ativos e zero parcelas).
  const parcelasNoHistorico = somaPorUnidade(
    `SELECT codigo_cliente, COUNT(*) AS v FROM sponte_parcelas_receber
      WHERE ${inUnidades} GROUP BY codigo_cliente`,
    codigos,
  );

  // Contas em aberto hoje, por faixa de atraso (independe do periodo).
  const contasReceber = contasPorFaixa("sponte_parcelas_receber", inUnidades, codigos, hoje);
  const contasPagar = contasPorFaixa("sponte_parcelas_pagar", inUnidades, codigos, hoje);
  const matriculasNovas = somaPorUnidade(
    `SELECT codigo_cliente, COUNT(*) AS v FROM sponte_matriculas
      WHERE ${inUnidades} AND data_matricula BETWEEN ? AND ?
        AND COALESCE(situacao_id, 0) <> 6 AND COALESCE(tipo_contrato_id, -1) <> -2
      GROUP BY codigo_cliente`,
    [...codigos, p.inicio, p.fim],
  );
  const rematriculas = somaPorUnidade(
    `SELECT codigo_cliente, COUNT(*) AS v FROM sponte_matriculas
      WHERE ${inUnidades} AND data_matricula BETWEEN ? AND ?
        AND COALESCE(situacao_id, 0) <> 6 AND tipo_contrato_id = -2
      GROUP BY codigo_cliente`,
    [...codigos, p.inicio, p.fim],
  );
  const saidasRows = db
    .prepare(
      `SELECT codigo_cliente, situacao_id, COUNT(*) AS n FROM sponte_matriculas
        WHERE ${inUnidades} AND data_encerramento BETWEEN ? AND ?
          AND situacao_id IN (${SAIDA_SITUACOES.join(",")})
        GROUP BY codigo_cliente, situacao_id`,
    )
    .all(...codigos, p.inicio, p.fim) as Array<{ codigo_cliente: number; situacao_id: number; n: number }>;
  const saidas = new Map<number, number>();
  const saidasPorTipo = { rescindidos: 0, cancelados: 0, trancados: 0 };
  for (const r of saidasRows) {
    saidas.set(r.codigo_cliente, (saidas.get(r.codigo_cliente) ?? 0) + r.n);
    if (!brl.has(r.codigo_cliente)) continue;
    if (r.situacao_id === 3) saidasPorTipo.rescindidos += r.n;
    if (r.situacao_id === 4) saidasPorTipo.cancelados += r.n;
    if (r.situacao_id === 5) saidasPorTipo.trancados += r.n;
  }

  const v = (m: PorUnidade, c: number) => m.get(c) ?? 0;
  const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : null);

  const ranking = selecionadas
    .map((u) => {
      const c = u.codigo_cliente;
      const emDia = financeiroEmDia(c);
      const receita = v(receitaAlunos, c) + v(outrasReceitas, c);
      // So ~5 das 19 unidades lancam despesa no Sponte. Sem despesa (ou com
      // despesa de menos, ou sem baixa da receita), o saldo nao e real: nao mostra.
      const lancaDespesas = v(despesas, c) > 0;
      const temSaldo = saldoConfiavel(receita, v(despesas, c), emDia);
      // Sem baixa recente, "vencido em aberto" e so falta de baixa: nao mostra.
      const inad = <T>(valor: T) => (emDia ? valor : null);
      return {
        codigo_cliente: c,
        nome: u.nome,
        moeda: u.moeda,
        no_consolidado: brl.has(c),
        fechada: unidadeFechada(c),
        financeiro_em_dia: emDia,
        ultimo_pagamento: ultimoPagamento.get(c) ?? null,
        taxa_baixa_pct: taxaDe(c),
        receita_alunos: v(receitaAlunos, c),
        outras_receitas: v(outrasReceitas, c),
        aportes: v(aportes, c),
        despesas: v(despesas, c),
        lanca_despesas: lancaDespesas,
        saldo: temSaldo ? receita - v(despesas, c) : null,
        vencido_aberto: inad(v(vencidoAberto, c)),
        inadimplencia_pct: inad(pct(v(vencidoAberto, c), v(vencidoTotal, c))),
        alunos_inadimplentes: inad(v(alunosInadimplentes, c)),
        vencido_ex_alunos: inad(v(vencidoExAlunos, c)),
        ex_alunos_devedores: inad(v(exAlunosDevedores, c)),
        alunos_ativos: alunosAtivosDe(c),
        // true: ativos pelo cadastro do Sponte; false: pelo contrato vigente.
        ativos_pelo_cadastro: cadastroLido.has(c),
        alunos_contrato_vigente: v(alunosContratoVigente, c),
        contratos_abertos_inativos: cadastroLido.has(c) ? v(contratosAbertosInativos, c) : null,
        // Tem alguma parcela a receber no historico (usa o financeiro do Sponte).
        lanca_financeiro: v(parcelasNoHistorico, c) > 0,
        contas: {
          receber: contasReceber.get(c) ?? contasVazias(),
          pagar: contasPagar.get(c) ?? contasVazias(),
        },
        matriculas_novas: v(matriculasNovas, c),
        rematriculas: v(rematriculas, c),
        saidas: saidas.get(c) ?? 0,
        ultimo_sync_ok_em: u.ultimo_sync_ok_em,
        ultimo_erro: u.ultimo_erro,
      };
    })
    .sort((a, b) => b.receita_alunos - a.receita_alunos);

  type Linha = (typeof ranking)[number];
  const noTotal = ranking.filter((r) => r.no_consolidado);
  const soma = (linhas: Linha[], campo: keyof Linha) =>
    linhas.reduce((s, r) => s + (Number(r[campo]) || 0), 0);
  const somaBRL = (campo: keyof Linha) => soma(noTotal, campo);
  const emDiaBRL = noTotal.filter((r) => r.financeiro_em_dia);
  const vencidoTotalEmDia = emDiaBRL.reduce((s, r) => s + v(vencidoTotal, r.codigo_cliente), 0);
  // Saldo so das unidades que lancaram despesa no periodo: receita de 19
  // unidades menos despesa de 5 inflava o saldo da rede.
  const comDespesaBRL = noTotal.filter((r) => r.saldo !== null);

  const kpis = {
    receita_alunos: somaBRL("receita_alunos"),
    outras_receitas: somaBRL("outras_receitas"),
    aportes: somaBRL("aportes"),
    despesas: somaBRL("despesas"),
    saldo:
      comDespesaBRL.length > 0
        ? soma(comDespesaBRL, "saldo")
        : null,
    // Unidades que entram no saldo (despesa completa e baixa em dia).
    unidades_com_saldo: comDespesaBRL.length,
    // Unidades que lancaram alguma despesa no periodo.
    unidades_com_despesa: noTotal.filter((r) => r.lanca_despesas).length,
    despesa_minima_pct: DESPESA_MINIMA_PCT,
    unidades_no_total: noTotal.length,
    vencido_aberto: soma(emDiaBRL, "vencido_aberto"),
    // Percentual em valor: aberto / tudo que ja venceu dos alunos ativos.
    inadimplencia_pct: pct(soma(emDiaBRL, "vencido_aberto"), vencidoTotalEmDia),
    alunos_inadimplentes: soma(emDiaBRL, "alunos_inadimplentes"),
    // Base da inadimplencia em alunos: so os ativos das unidades em dia.
    alunos_ativos_inad: soma(emDiaBRL, "alunos_ativos"),
    unidades_inad: emDiaBRL.length,
    vencido_ex_alunos: soma(emDiaBRL, "vencido_ex_alunos"),
    ex_alunos_devedores: soma(emDiaBRL, "ex_alunos_devedores"),
    alunos_ativos: somaBRL("alunos_ativos"),
    alunos_contrato_vigente: somaBRL("alunos_contrato_vigente"),
    contratos_abertos_inativos: somaBRL("contratos_abertos_inativos"),
    // A receber so das unidades que dao baixa: nas outras o "aberto" ja foi
    // recebido fora do Sponte. A pagar de todas.
    contas: {
      receber: somarContas(emDiaBRL.map((r) => r.contas.receber)),
      pagar: somarContas(noTotal.map((r) => r.contas.pagar)),
      receber_fora_do_total: noTotal
        .filter((r) => !r.financeiro_em_dia && r.lanca_financeiro && !r.fechada)
        .map((r) => r.nome),
    },
    matriculas_novas: somaBRL("matriculas_novas"),
    rematriculas: somaBRL("rematriculas"),
    saidas: { total: somaBRL("saidas"), ...saidasPorTipo },
  };

  // ------------------------------------------------------------------------
  // Serie mensal (12 meses ate o mes de `fim`) e quebras, so unidades em BRL
  // ------------------------------------------------------------------------
  const codigosBRL = [...brl];
  const inBRL = codigosBRL.length > 0 ? `codigo_cliente IN (${codigosBRL.map(() => "?").join(",")})` : "0";
  const meses = mesesAte(p.fim);
  const iniSerie = `${meses[0]}-01`;
  const fimSerie = ultimoDiaDoMes(meses[meses.length - 1]);
  const fimSerieCaixa = fimSerie < hoje ? fimSerie : hoje;

  const porMes = (sql: string, ate = fimSerie) =>
    new Map(
      (db.prepare(sql).all(...codigosBRL, iniSerie, ate) as Array<{ mes: string; v: number }>).map((r) => [
        r.mes,
        r.v ?? 0,
      ]),
    );
  // Caixa por mes e por unidade: o saldo do mes so usa a receita das unidades
  // que lancaram despesa naquele mes.
  const caixaMes = (tabela: string) => {
    const linhas = db
      .prepare(
        `SELECT substr(data_pagamento, 1, 7) AS mes, codigo_cliente, SUM(valor_pago) AS v FROM ${tabela}
          WHERE ${inBRL} AND data_pagamento BETWEEN ? AND ? AND NOT ${CANCELADA} AND NOT ${NAO_OPERACIONAL}
          GROUP BY mes, codigo_cliente`,
      )
      .all(...codigosBRL, iniSerie, fimSerieCaixa) as Array<{ mes: string; codigo_cliente: number; v: number }>;
    const m = new Map<string, Map<number, number>>();
    for (const l of linhas) {
      if (!m.has(l.mes)) m.set(l.mes, new Map());
      m.get(l.mes)!.set(l.codigo_cliente, l.v ?? 0);
    }
    return m;
  };
  const receitaMesUnid = caixaMes("sponte_parcelas_receber");
  const despesaMesUnid = caixaMes("sponte_parcelas_pagar");
  const somaMapa = (m?: Map<number, number>) => [...(m?.values() ?? [])].reduce((s, x) => s + x, 0);
  const novasMes = porMes(
    `SELECT substr(data_matricula, 1, 7) AS mes, COUNT(*) AS v FROM sponte_matriculas
      WHERE ${inBRL} AND data_matricula BETWEEN ? AND ?
        AND COALESCE(situacao_id, 0) <> 6 AND COALESCE(tipo_contrato_id, -1) <> -2 GROUP BY mes`,
  );
  const rematMes = porMes(
    `SELECT substr(data_matricula, 1, 7) AS mes, COUNT(*) AS v FROM sponte_matriculas
      WHERE ${inBRL} AND data_matricula BETWEEN ? AND ?
        AND COALESCE(situacao_id, 0) <> 6 AND tipo_contrato_id = -2 GROUP BY mes`,
  );
  const saidasMes = porMes(
    `SELECT substr(data_encerramento, 1, 7) AS mes, COUNT(*) AS v FROM sponte_matriculas
      WHERE ${inBRL} AND data_encerramento BETWEEN ? AND ?
        AND situacao_id IN (${SAIDA_SITUACOES.join(",")}) GROUP BY mes`,
  );
  const serie_mensal = meses.map((mes) => {
    const recUnid = receitaMesUnid.get(mes);
    const despUnid = despesaMesUnid.get(mes);
    // Mesma regra do card: despesa completa no mes e baixa em dia (situacao de hoje).
    const comSaldo = [...(despUnid?.entries() ?? [])]
      .filter(([c, d]) => saldoConfiavel(recUnid?.get(c) ?? 0, d, financeiroEmDia(c)))
      .map(([c]) => c);
    const saldoMes = comSaldo.reduce((s, c) => s + (recUnid?.get(c) ?? 0) - (despUnid?.get(c) ?? 0), 0);
    return {
      mes,
      receita: somaMapa(recUnid),
      despesas: somaMapa(despUnid),
      saldo: comSaldo.length > 0 ? saldoMes : null,
      unidades_com_saldo: comSaldo.length,
      matriculas_novas: novasMes.get(mes) ?? 0,
      rematriculas: rematMes.get(mes) ?? 0,
      saidas: saidasMes.get(mes) ?? 0,
    };
  });

  const quebra = (sql: string) =>
    agruparPorNome(db.prepare(sql).all(...codigosBRL, p.inicio, fimCaixa) as Array<{ nome: string; valor: number }>);
  const receita_por_categoria = quebra(
    `SELECT COALESCE(categoria, 'Sem categoria') AS nome, SUM(valor_pago) AS valor FROM sponte_parcelas_receber
      WHERE ${inBRL} AND data_pagamento BETWEEN ? AND ? AND NOT ${CANCELADA} AND NOT ${NAO_OPERACIONAL}
      GROUP BY nome HAVING valor > 0 ORDER BY valor DESC`,
  );
  const receita_por_forma = quebra(
    `SELECT COALESCE(tipo_recebimento, forma_cobranca, 'Nao informada') AS nome, SUM(valor_pago) AS valor
       FROM sponte_parcelas_receber
      WHERE ${inBRL} AND data_pagamento BETWEEN ? AND ? AND NOT ${CANCELADA} AND NOT ${NAO_OPERACIONAL}
      GROUP BY nome HAVING valor > 0 ORDER BY valor DESC`,
  );
  const despesas_por_categoria = quebra(
    `SELECT COALESCE(categoria, 'Sem categoria') AS nome, SUM(valor_pago) AS valor FROM sponte_parcelas_pagar
      WHERE ${inBRL} AND data_pagamento BETWEEN ? AND ? AND NOT ${CANCELADA} AND NOT ${NAO_OPERACIONAL}
      GROUP BY nome HAVING valor > 0 ORDER BY valor DESC`,
  );

  const estado = getSyncState("sponte");
  return {
    periodo: { inicio: p.inicio, fim: p.fim },
    hoje,
    dias_atraso: p.diasAtraso,
    corte_vencimento: corteVencimento,
    dias_sem_baixa: DIAS_SEM_BAIXA,
    kpis,
    serie_mensal,
    ranking,
    receita_por_categoria,
    receita_por_forma,
    despesas_por_categoria,
    fora_do_consolidado: ranking
      .filter((r) => !r.no_consolidado)
      .map((r) => ({ codigo_cliente: r.codigo_cliente, nome: r.nome, moeda: r.moeda })),
    taxa_baixa_minima: TAXA_BAIXA_MINIMA,
    // Lidas, abertas e sem nenhuma parcela a receber: nao usam o financeiro do Sponte.
    sem_lancamento: ranking
      .filter((r) => !r.lanca_financeiro && r.ultimo_sync_ok_em && !r.fechada)
      .map((r) => ({ codigo_cliente: r.codigo_cliente, nome: r.nome, alunos_ativos: r.alunos_ativos })),
    // Em operacao mas fora do Sponte; so na visao de todas as escolas.
    fora_do_sponte: p.unidades.modo === "todas" ? UNIDADES_FORA_DO_SPONTE : [],
    // Alunos inativos no cadastro com contrato ainda vigente, por unidade.
    contratos_abertos: ranking
      .filter((r) => (r.contratos_abertos_inativos ?? 0) > 0 && !r.fechada)
      .map((r) => ({ codigo_cliente: r.codigo_cliente, nome: r.nome, alunos: r.contratos_abertos_inativos! }))
      .sort((a, b) => b.alunos - a.alunos),
    sem_baixa_recente: ranking
      // Fechada nao da baixa porque parou de operar; quem nao lanca nada tem aviso proprio.
      .filter((r) => !r.financeiro_em_dia && r.ultimo_sync_ok_em && !r.fechada && r.lanca_financeiro)
      .map((r) => ({
        codigo_cliente: r.codigo_cliente,
        nome: r.nome,
        ultimo_pagamento: r.ultimo_pagamento,
        taxa_baixa_pct: r.taxa_baixa_pct,
      })),
    // Todas as fechadas escolhidas, lidas (no ranking, com historico) ou nao.
    fechadas: escolhidas
      .filter((u) => unidadeFechada(u.codigo_cliente))
      .map((u) => ({ codigo_cliente: u.codigo_cliente, nome: u.nome, com_historico: !!u.ultimo_sync_ok_em })),
    sem_acesso: semAcesso.map((u) => ({
      codigo_cliente: u.codigo_cliente,
      nome: u.nome,
      motivo: motivoSemAcesso(u.ultimo_erro),
    })),
    sync: {
      ultimo_ciclo_em: estado?.last_synced_at ?? null,
      ultimo_erro: estado?.last_error ?? null,
      // Unidades com dado (lidas ao menos uma vez).
      unidades: selecionadas.length,
      // Ja foram lidas, mas a ultima leitura falhou: o dado delas pode estar velho.
      unidades_com_erro: selecionadas.filter((u) => u.ultimo_erro).length,
      // Nunca lidas e sem erro registrado: o primeiro ciclo ainda nao chegou nelas.
      unidades_sem_sync: selecionadas.filter((u) => !u.ultimo_sync_ok_em).length,
    },
  };
}

export type ResumoSponte = ReturnType<typeof resumoSponte>;
