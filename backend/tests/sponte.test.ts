import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "sponte-")), "teste.db");
process.env.SANKHYA_BASE_URL ??= "https://exemplo.invalido";
process.env.SANKHYA_TOKEN ??= "token-de-teste";
process.env.SANKHYA_CLIENT_ID ??= "cliente";
process.env.SANKHYA_CLIENT_SECRET ??= "segredo";
process.env.APP_TOTP_SECRET ??= "JBSWY3DPEHPK3PXP";
process.env.APP_SESSION_SECRET ??= "segredo-de-sessao-para-teste-123456";
process.env.APP_LOGIN_EMAIL ??= "dono@exemplo.com";
process.env.APP_LOGIN_PASSWORD ??= "senha-do-dono-1234";

const { migrate } = await import("../src/db/migrate.js");
const { getDb } = await import("../src/db/connection.js");
const P = await import("../src/sponte/parse.js");
const C = await import("../src/sponte/client.js");
const U = await import("../src/sponte/unidades.js");
const S = await import("../src/sponte/sync.js");
const BI = await import("../src/services/sponte-bi.js");

migrate();
const db = getDb();

const envelope = (metodo: string, itens: string) =>
  `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
  `<soap:Body><${metodo}Response xmlns="http://api.sponteeducacional.net.br/"><${metodo}Result>${itens}` +
  `</${metodo}Result></${metodo}Response></soap:Body></soap:Envelope>`;

test("parse: datas do Sponte viram ISO; vazio e 1900 viram null", () => {
  assert.equal(P.dataBR("25/10/2026"), "2026-10-25");
  assert.equal(P.dataBR("5/3/2026 14:03:00"), "2026-03-05");
  assert.equal(P.dataBR("01/01/1900"), null);
  assert.equal(P.dataBR(""), null);
  assert.equal(P.dataBR(undefined), null);
});

test("parse: valores com virgula, ponto de milhar ou ponto decimal", () => {
  assert.equal(P.valor("1.234,56"), 1234.56);
  assert.equal(P.valor("150,00"), 150);
  assert.equal(P.valor("150.5"), 150.5);
  assert.equal(P.valor(""), 0);
  assert.equal(P.valor("abc"), 0);
  assert.equal(P.periodo("DataPagamento", "2026-10-01", "2026-10-31"), "DataPagamento=2026/10/01 e 2026/10/31");
});

test("parse: raw_json nao leva senha do portal nem documento", () => {
  const limpo = P.semDadosSensiveis({ AlunoID: 1, SenhaPortal: "x", CPF: "1", Responsaveis: [{ Nome: "A", CPFCNPJ: "2" }] });
  assert.deepEqual(limpo, { AlunoID: 1, Responsaveis: [{ Nome: "A" }] });
});

test("client: envelope escapa o token e manda todos os parametros", () => {
  const xml = C.montarEnvelope("GetParcelas", { codigoCliente: 10, token: "a<b&c" }, {});
  assert.match(xml, /<nCodigoCliente>10<\/nCodigoCliente>/);
  assert.match(xml, /<sToken>a&lt;b&amp;c<\/sToken>/);
  assert.match(xml, /<sParametrosBusca><\/sParametrosBusca>/);
});

test("client: lista com um ou varios itens", () => {
  const um = C.interpretarResposta(
    "GetParcelas",
    envelope("GetParcelas", `<wsParcela><RetornoOperacao>01 - Operação Realizada com Sucesso.</RetornoOperacao><ContaReceberID>7</ContaReceberID></wsParcela>`),
  );
  assert.equal(um.itens.length, 1);
  assert.equal(um.itens[0].ContaReceberID, "7");

  const dois = C.interpretarResposta(
    "GetParcelas",
    envelope("GetParcelas", `<wsParcela><ContaReceberID>7</ContaReceberID></wsParcela><wsParcela><ContaReceberID>8</ContaReceberID></wsParcela>`),
  );
  assert.equal(dois.itens.length, 2);
});

test("client: retorno 43 e lista vazia; 23 e erro de credencial; 57 pode tentar de novo", () => {
  const vazio = C.interpretarResposta(
    "GetParcelas",
    envelope("GetParcelas", `<wsParcela><RetornoOperacao>43 - Nenhum registro foi encontrado.</RetornoOperacao></wsParcela>`),
  );
  assert.deepEqual(vazio.itens, []);

  assert.throws(
    () => C.interpretarResposta(
      "GetFormasCobrancas",
      envelope("GetFormasCobrancas", `<wsFormasCobrancas><RetornoOperacao>23 - Cliente não possui token cadastrado.</RetornoOperacao></wsFormasCobrancas>`),
    ),
    (err: unknown) => err instanceof C.SponteError && err.codigo === 23 && !err.retentavel,
  );
  assert.throws(
    () => C.interpretarResposta(
      "GetParcelas",
      envelope("GetParcelas", `<wsParcela><RetornoOperacao>57 - Número de requisições excedido.</RetornoOperacao></wsParcela>`),
    ),
    (err: unknown) => err instanceof C.SponteError && err.retentavel,
  );
});

test("client: metodo fora da lista de leitura e recusado sem chamar a rede", async () => {
  await assert.rejects(
    C.chamarSponte("GetBoletos" as never, { codigoCliente: 1, token: "t" }),
    /nao permitido/,
  );
});

test("unidades: ignora linha sem credencial, deduplica codigo e marca moeda", () => {
  const unidades = U.montarUnidades([
    { idunits: 1, description: "Londrina", unityname: "mrlondrina", sEmpresa: "myrobotlondrina", cnpj: "12.345.678/0001-90", idcountry: 1, nCodigoClienteSponte: "416722", sTokenSponte: "tok" },
    { idunits: 2, description: "Londrina dup", unityname: null, sEmpresa: null, cnpj: null, idcountry: 1, nCodigoClienteSponte: 416722, sTokenSponte: "tok2" },
    { idunits: 3, description: "Sem token", unityname: null, sEmpresa: null, cnpj: null, idcountry: 1, nCodigoClienteSponte: "5", sTokenSponte: null },
    { idunits: 4, description: null, unityname: null, sEmpresa: "asuncion", cnpj: null, idcountry: 2, nCodigoClienteSponte: "9", sTokenSponte: "t9" },
  ]);
  assert.equal(unidades.length, 2);
  const londrina = unidades.find((u) => u.codigoCliente === 416722)!;
  assert.equal(londrina.nome, "Londrina");
  assert.equal(londrina.cnpj, "12345678000190");
  assert.equal(londrina.moeda, "BRL");
  assert.equal(unidades.find((u) => u.codigoCliente === 9)?.moeda, null);
});

test("unidades: le o CSV do Workbench com virgula ou ponto e virgula", () => {
  const virgula =
    'idunits,description,unityname,sEmpresa,cnpj,idcountry,nCodigoClienteSponte,sTokenSponte\r\n' +
    '1,"Londrina, PR",mrlondrina,myrobotlondrina,12.345.678/0001-90,1,416722,"tok""1"\r\n' +
    "2,Sem token,x,x,,1,5,NULL\r\n";
  const a = U.montarUnidades(U.lerCsvUnidades(virgula));
  assert.equal(a.length, 1);
  assert.equal(a[0].nome, "Londrina, PR");
  assert.equal(a[0].token, 'tok"1');
  assert.equal(a[0].moeda, "BRL");

  const pontoVirgula =
    "﻿idunits;description;nCodigoClienteSponte;sTokenSponte;idcountry\n7;Criciuma;99;abc;1\n";
  const b = U.montarUnidades(U.lerCsvUnidades(pontoVirgula));
  assert.deepEqual(b.map((u) => [u.codigoCliente, u.nome, u.token]), [[99, "Criciuma", "abc"]]);

  assert.throws(() => U.lerCsvUnidades("idunits,description\n1,x\n"), /nCodigoClienteSponte/);
});

test("sync: janelas trimestrais cobrem o intervalo sem buraco", () => {
  assert.deepEqual(S.janelas("2025-01-01", "2025-08-10", 3), [
    ["2025-01-01", "2025-03-31"],
    ["2025-04-01", "2025-06-30"],
    ["2025-07-01", "2025-08-10"],
  ]);
});

test("sync: parcela e matricula viram linha do snapshot", () => {
  const p = S.linhaParcela("receber", {
    ContaReceberID: "12", NumeroParcela: "3", AlunoID: "55", SituacaoParcela: "Quitada",
    Vencimento: "10/10/2026", DataPagamento: "09/10/2026", ValorParcela: "350,00", ValorPago: "350,00",
    Categoria: "Mensalidade", TipoRecebimento: "PIX",
  }, 1, "agora")!;
  assert.equal(p.id, 12);
  assert.equal(p.vencimento, "2026-10-10");
  assert.equal(p.valor_pago, 350);

  const m = S.linhaMatricula({ ContratoID: "0", ContratoAulaLivreID: "44", SituacaoID: "1", TipoContratoID: "-2" }, 1, "agora")!;
  assert.equal(m.contrato_key, "L44");
  assert.equal(m.tipo_contrato_id, -2);
});

test("bi: receita, despesa, inadimplencia e matriculas com consolidado so em reais", () => {
  const agora = "2026-11-24T00:00:00.000Z";
  U.gravarUnidades(
    [
      { codigoCliente: 1, token: "x", idunits: 1, nome: "Londrina", empresa: null, cnpj: null, idcountry: 1, moeda: "BRL" },
      { codigoCliente: 2, token: "x", idunits: 2, nome: "Criciuma", empresa: null, cnpj: null, idcountry: 1, moeda: "BRL" },
      { codigoCliente: 3, token: "x", idunits: 3, nome: "Asuncion", empresa: null, cnpj: null, idcountry: 2, moeda: null },
      { codigoCliente: 4, token: "x", idunits: 4, nome: "Parada", empresa: null, cnpj: null, idcountry: 1, moeda: "BRL" },
    ],
    agora,
  );
  const rec = db.prepare(
    `INSERT INTO sponte_parcelas_receber (codigo_cliente, conta_receber_id, numero_parcela, aluno_id, situacao,
       vencimento, data_pagamento, valor_parcela, valor_pago, categoria, tipo_recebimento, raw_json, synced_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?)`,
  );
  // Londrina: 2 pagas em outubro (uma de aluno, uma avulsa), 1 vencida ha 60 dias em aberto, 1 cancelada.
  rec.run(1, 1, "1", 10, "Quitada", "2026-10-05", "2026-10-05", 300, 300, "Mensalidade", "PIX", agora);
  rec.run(1, 2, "1", 0, "Quitada", "2026-10-07", "2026-10-07", 100, 100, "Outros", "Dinheiro", agora);
  rec.run(1, 3, "1", 11, "Pendente", "2026-09-20", null, 200, 0, "Mensalidade", null, agora);
  rec.run(1, 4, "1", 12, "Cancelada", "2026-09-20", null, 999, 0, "Mensalidade", null, agora);
  // Ex-aluno (contrato cancelado) com parcela que segue Pendente: fica fora da
  // inadimplencia dos ativos e entra em vencido_ex_alunos.
  rec.run(1, 5, "1", 12, "Pendente", "2026-08-10", null, 120, 0, "Mensalidade", null, agora);
  // Criciuma: 1 paga em outubro, 1 vencida ontem (fora do corte de 30 dias).
  rec.run(2, 1, "1", 20, "Quitada", "2026-10-10", "2026-10-11", 250, 250, "Mensalidade", "Boleto", agora);
  rec.run(2, 2, "1", 21, "Pendente", "2026-11-23", null, 250, 0, "Mensalidade", null, agora);
  // Asuncion (fora do BRL): nao entra no consolidado.
  rec.run(3, 1, "1", 30, "Quitada", "2026-10-10", "2026-10-10", 900000, 900000, "Mensalidade", "PIX", agora);
  // Capital de Giro nao e receita: vai para aportes.
  rec.run(1, 6, "1", 0, "Quitada", "2026-10-12", "2026-10-12", 5000, 5000, "Capital de Giro", "Transferência", agora);
  // Renegociada: a divida passou para parcelas novas, nao conta como aberto.
  rec.run(1, 7, "1", 11, "Renegociada", "2026-09-15", null, 999, 0, "Mensalidade", null, agora);
  // Pagamento com data futura (cartao a cair em 30/11; hoje = 24/11) nao conta ainda.
  rec.run(1, 8, "1", 10, "Quitada", "2026-11-30", "2026-11-30", 300, 300, "Mensalidade", "Cartão", agora);
  // Parada: ultima baixa em jan/2026 e parcela "vencida" de aluno ativo. Fica
  // fora da inadimplencia porque a unidade nao da baixa no Sponte.
  rec.run(4, 1, "1", 40, "Quitada", "2026-01-10", "2026-01-10", 100, 100, "Mensalidade", "PIX", agora);
  rec.run(4, 2, "1", 40, "Pendente", "2026-06-10", null, 5000, 0, "Mensalidade", null, agora);

  db.prepare(
    `INSERT INTO sponte_parcelas_pagar (codigo_cliente, conta_pagar_id, numero_parcela, situacao, vencimento,
       data_pagamento, valor_parcela, valor_pago, categoria, raw_json, synced_at)
     VALUES (1, 1, '1', 'Quitada', '2026-10-15', '2026-10-15', 150, 150, 'Aluguel', '{}', ?)`,
  ).run(agora);
  // Criciuma lanca so 10 de despesa (4% da receita de 250): abaixo do minimo,
  // conta nas despesas mas nao entra no saldo (caso de Macae em out/2026).
  db.prepare(
    `INSERT INTO sponte_parcelas_pagar (codigo_cliente, conta_pagar_id, numero_parcela, situacao, vencimento,
       data_pagamento, valor_parcela, valor_pago, categoria, raw_json, synced_at)
     VALUES (2, 1, '1', 'Quitada', '2026-10-15', '2026-10-15', 10, 10, 'Energia', '{}', ?)`,
  ).run(agora);

  const mat = db.prepare(
    `INSERT INTO sponte_matriculas (codigo_cliente, contrato_key, aluno_id, situacao_id, tipo_contrato_id,
       data_matricula, data_encerramento, raw_json, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, '{}', ?)`,
  );
  mat.run(1, "T1", 10, 1, -1, "2026-10-02", null, agora); // nova
  mat.run(1, "T2", 11, 1, -2, "2026-10-03", null, agora); // rematricula
  mat.run(1, "T3", 12, 4, -1, "2025-02-01", "2026-10-20", agora); // cancelado em outubro
  mat.run(1, "T4", 13, 6, -1, "2026-10-04", null, agora); // pre-matricula: nao conta
  mat.run(2, "T1", 20, 1, -1, "2025-03-01", null, agora);
  mat.run(2, "T2", 21, 2, -1, "2025-03-01", "2026-10-30", agora); // encerrado: nao e saida
  mat.run(4, "T1", 40, 1, -1, "2025-03-01", null, agora); // Parada: aluno ativo

  const r = BI.resumoSponte({
    inicio: "2026-10-01",
    fim: "2026-10-31",
    unidades: { modo: "todas" },
    diasAtraso: 30,
    hoje: "2026-11-24",
  });

  assert.equal(r.kpis.receita_alunos, 550);
  assert.equal(r.kpis.outras_receitas, 100);
  assert.equal(r.kpis.aportes, 5000);
  assert.equal(r.kpis.despesas, 160);
  // Saldo so de quem lanca despesa completa: Londrina (300 + 100 - 150).
  // Criciuma lancou despesa abaixo do minimo: fica fora do saldo.
  assert.equal(r.kpis.saldo, 250);
  assert.equal(r.kpis.unidades_com_despesa, 2);
  assert.equal(r.kpis.unidades_com_saldo, 1);
  assert.equal(r.kpis.unidades_no_total, 3);
  assert.equal(r.ranking.find((u) => u.nome === "Criciuma")!.saldo, null);
  // Corte em 24/10. Alunos com contrato vigente: 10, 11 (Londrina) e 20 (Criciuma).
  // Em aberto deles: a parcela de 20/09 do aluno 11. Venceu ate o corte para eles: 300 + 200 + 250 = 750.
  assert.equal(r.kpis.vencido_aberto, 200);
  assert.equal(Math.round(r.kpis.inadimplencia_pct! * 100) / 100, Math.round((200 / 750) * 100 * 100) / 100);
  assert.equal(r.kpis.alunos_inadimplentes, 1);
  // Base em alunos: ativos das unidades em dia (Londrina 10 e 11, Criciuma 20); Parada fica fora.
  assert.equal(r.kpis.alunos_ativos_inad, 3);
  assert.equal(r.kpis.unidades_inad, 2);
  assert.equal(r.kpis.vencido_ex_alunos, 120);
  assert.equal(r.kpis.ex_alunos_devedores, 1);
  assert.equal(r.kpis.alunos_ativos, 4);
  const parada = r.ranking.find((u) => u.nome === "Parada")!;
  assert.equal(parada.financeiro_em_dia, false);
  assert.equal(parada.inadimplencia_pct, null);
  assert.deepEqual(r.sem_baixa_recente.map((u) => u.nome), []); // sem ultimo_sync_ok_em no teste
  assert.equal(r.receita_por_categoria.some((c) => c.nome === "Capital de Giro"), false);

  const novembro = BI.resumoSponte({
    inicio: "2026-11-01", fim: "2026-11-30", unidades: { modo: "todas" }, diasAtraso: 30, hoje: "2026-11-24",
  });
  assert.equal(novembro.kpis.receita_alunos, 0); // o cartao de 30/11 ainda nao caiu
  assert.equal(r.kpis.matriculas_novas, 1);
  assert.equal(r.kpis.rematriculas, 1);
  assert.deepEqual(r.kpis.saidas, { total: 1, rescindidos: 0, cancelados: 1, trancados: 0 });

  assert.equal(r.ranking[0].nome, "Asuncion"); // ordena por receita, mas fica fora do consolidado
  assert.equal(r.ranking[0].no_consolidado, false);
  assert.deepEqual(r.fora_do_consolidado.map((u) => u.nome), ["Asuncion"]);

  const outubro = r.serie_mensal.find((m) => m.mes === "2026-10")!;
  assert.equal(outubro.receita, 650);
  assert.equal(outubro.despesas, 160);
  assert.equal(outubro.saldo, 250);
  assert.equal(outubro.unidades_com_saldo, 1);
  assert.equal(r.serie_mensal.find((m) => m.mes === "2026-09")!.saldo, null);
  assert.equal(r.serie_mensal.length, 12);
  assert.equal(r.receita_por_forma[0].nome, "PIX");

  const soLondrina = BI.resumoSponte({
    inicio: "2026-10-01", fim: "2026-10-31", unidades: { modo: "lista", codigos: [1] }, diasAtraso: 30, hoje: "2026-11-24",
  });
  assert.equal(soLondrina.kpis.receita_alunos, 300);
  assert.equal(soLondrina.ranking.length, 1);
});

test("bi: unidade que quita pouco no Sponte fica fora da inadimplencia (taxa de baixa)", () => {
  const agora = "2026-11-24T00:00:00.000Z";
  db.prepare(
    `INSERT INTO sponte_unidades (codigo_cliente, nome, moeda, ativa, atualizado_em) VALUES (5, 'Baixa fora', 'BRL', 1, ?)`,
  ).run(agora);
  db.prepare(
    `INSERT INTO sponte_matriculas (codigo_cliente, contrato_key, aluno_id, situacao_id, tipo_contrato_id, data_matricula, raw_json, synced_at)
     VALUES (5, 'T1', 50, 1, -1, '2025-01-10', '{}', ?)`,
  ).run(agora);
  const rec = db.prepare(
    `INSERT INTO sponte_parcelas_receber (codigo_cliente, conta_receber_id, numero_parcela, aluno_id, situacao,
       vencimento, data_pagamento, valor_parcela, valor_pago, raw_json, synced_at)
     VALUES (5, ?, '1', 50, ?, ?, ?, 100, ?, '{}', ?)`,
  );
  // Baixa recente (dentro de 60 dias), mas so 1 de 12 parcelas da janela quitada.
  rec.run(1, "Quitada", "2026-09-10", "2026-11-01", 100, agora);
  for (let i = 2; i <= 12; i++) rec.run(i, "Pendente", "2026-09-15", null, 0, agora);

  const r = BI.resumoSponte({
    inicio: "2026-10-01", fim: "2026-10-31", unidades: { modo: "lista", codigos: [5] }, diasAtraso: 30, hoje: "2026-11-24",
  });
  const u = r.ranking[0];
  assert.equal(Math.round(u.taxa_baixa_pct!), 8);
  assert.equal(u.financeiro_em_dia, false);
  assert.equal(u.inadimplencia_pct, null);
  assert.equal(r.kpis.vencido_aberto, 0);
});

test("bi: unidade que o Sponte nunca deixou ler sai do ranking e aparece com o motivo", () => {
  const agora = "2026-11-24T00:00:00.000Z";
  db.prepare(
    `INSERT INTO sponte_unidades (codigo_cliente, nome, moeda, ativa, ultimo_erro, ultimo_erro_em, atualizado_em)
     VALUES (6, 'Inexistente', 'BRL', 1, 'GetParcelas: Sponte 24 - Cliente não encontrado', ?, ?),
            (7, 'Bloqueada', 'BRL', 1, 'GetParcelas [x]: GetParcelas: Sponte 123 - Existem restrições', ?, ?)`,
  ).run(agora, agora, agora, agora);
  const r = BI.resumoSponte({
    inicio: "2026-10-01", fim: "2026-10-31", unidades: { modo: "todas" }, diasAtraso: 30, hoje: "2026-11-24",
  });
  assert.equal(r.ranking.some((u) => u.nome === "Inexistente" || u.nome === "Bloqueada"), false);
  assert.deepEqual(
    r.sem_acesso.map((u) => [u.nome, u.motivo]).sort(),
    [["Bloqueada", "conta bloqueada no Sponte"], ["Inexistente", "código não encontrado no Sponte"]],
  );
});

test("bi: unidade fechada mantem o historico com a marca e sai dos avisos", () => {
  const agora = "2026-11-24T00:00:00.000Z";
  // Barra da Tijuca (489435): lida, ultima baixa em set/2026, depois fechou.
  // Canoas (413382): o Sponte ja apagou o cliente (erro 24).
  db.prepare(
    `INSERT INTO sponte_unidades (codigo_cliente, nome, moeda, ativa, ultimo_sync_ok_em, ultimo_erro, ultimo_erro_em, atualizado_em)
     VALUES (489435, 'Barra da Tijuca', 'BRL', 1, ?, NULL, NULL, ?),
            (413382, 'My Robot Canoas', 'BRL', 1, NULL, 'GetParcelas: Sponte 24 - Cliente não encontrado', ?, ?)`,
  ).run(agora, agora, agora, agora);
  db.prepare(
    `INSERT INTO sponte_parcelas_receber (codigo_cliente, conta_receber_id, numero_parcela, aluno_id, situacao,
       vencimento, data_pagamento, valor_parcela, valor_pago, categoria, raw_json, synced_at)
     VALUES (489435, 1, '1', 90, 'Quitada', '2026-09-05', '2026-09-05', 400, 400, 'Mensalidade', '{}', ?)`,
  ).run(agora);

  const set = BI.resumoSponte({
    inicio: "2026-09-01", fim: "2026-09-30", unidades: { modo: "todas" }, diasAtraso: 30, hoje: "2026-11-24",
  });
  const barra = set.ranking.find((u) => u.codigo_cliente === 489435)!;
  assert.equal(barra.fechada, true);
  assert.equal(barra.receita_alunos, 400); // historico continua contando
  assert.equal(set.sem_baixa_recente.some((u) => u.codigo_cliente === 489435), false);
  assert.equal(set.sem_acesso.some((u) => u.codigo_cliente === 413382), false);
  assert.deepEqual(
    set.fechadas.map((u) => [u.nome, u.com_historico]).sort(),
    [["Barra da Tijuca", true], ["My Robot Canoas", false]],
  );
  assert.equal(BI.listarUnidadesSponte().unidades.find((u) => u.codigo_cliente === 489435)!.fechada, true);
});

test("bi: categorias com grafia diferente entre unidades viram uma so", () => {
  assert.equal(BI.chaveCategoria("Mensalidades"), BI.chaveCategoria("mensalidade"));
  assert.equal(BI.chaveCategoria("MATRICULA"), BI.chaveCategoria("Matrícula"));
  assert.notEqual(BI.chaveCategoria("Matricula + Parcelas"), BI.chaveCategoria("Matrícula"));
  assert.deepEqual(
    BI.agruparPorNome([
      { nome: "Mensalidades", valor: 100 },
      { nome: "Mensalidade", valor: 30 },
      { nome: "Apostilas", valor: 50 },
    ]),
    [
      { nome: "Mensalidades", valor: 130 },
      { nome: "Apostilas", valor: 50 },
    ],
  );
});

test("client: cadastro de alunos e de leitura; boleto continua bloqueado", () => {
  const env = C.montarEnvelope("GetAlunos", { codigoCliente: 1, token: "t" }, { sParametrosBusca: "SituacaoAlunoID=-1" });
  assert.match(env, /<GetAlunos xmlns=/);
  assert.match(env, /<sParametrosBusca>SituacaoAlunoID=-1<\/sParametrosBusca>/);
});

test("bi: ativos pelo cadastro do Sponte, contrato aberto de inativo e atraso de exatamente 30 dias", () => {
  const agora = "2026-12-14T00:00:00.000Z";
  db.prepare(
    `INSERT INTO sponte_unidades (codigo_cliente, nome, moeda, ativa, ultimo_sync_ok_em, atualizado_em)
     VALUES (8, 'Cadastro', 'BRL', 1, ?, ?)`,
  ).run(agora, agora);
  const mat = db.prepare(
    `INSERT INTO sponte_matriculas (codigo_cliente, contrato_key, aluno_id, situacao_id, tipo_contrato_id,
       data_matricula, raw_json, synced_at) VALUES (8, ?, ?, 1, -1, '2025-03-01', '{}', ?)`,
  );
  // 80 e 81 ativos com contrato; 82 saiu (inativo no cadastro) mas o contrato
  // ficou "Vigente"; 83 esta ativo no cadastro sem contrato lido.
  mat.run("L80", 80, agora);
  mat.run("L81", 81, agora);
  mat.run("L82", 82, agora);
  const ativo = db.prepare(`INSERT INTO sponte_alunos_ativos (codigo_cliente, aluno_id, synced_at) VALUES (8, ?, ?)`);
  for (const a of [80, 81, 83]) ativo.run(a, agora);
  db.prepare(`INSERT INTO sponte_alunos_leitura (codigo_cliente, lido_em) VALUES (8, ?)`).run(agora);

  const rec = db.prepare(
    `INSERT INTO sponte_parcelas_receber (codigo_cliente, conta_receber_id, numero_parcela, aluno_id, situacao,
       vencimento, data_pagamento, valor_parcela, valor_pago, categoria, raw_json, synced_at)
     VALUES (8, ?, '1', ?, ?, ?, ?, ?, ?, 'Mensalidade', '{}', ?)`,
  );
  rec.run(1, 81, "Quitada", "2026-12-05", "2026-12-05", 150, 150, agora); // baixa recente: unidade em dia
  rec.run(2, 80, "Pendente", "2026-11-14", null, 100, 0, agora); // exatamente 30 dias de atraso
  rec.run(3, 82, "Pendente", "2026-10-15", null, 200, 0, agora); // 60 dias, de quem saiu
  rec.run(4, 81, "Pendente", "2026-12-20", null, 150, 0, agora); // a vencer
  rec.run(5, 81, "Pendente", "2026-12-14", null, 70, 0, agora); // vence hoje: ainda nao atrasou
  const pag = db.prepare(
    `INSERT INTO sponte_parcelas_pagar (codigo_cliente, conta_pagar_id, numero_parcela, situacao, vencimento,
       data_pagamento, valor_parcela, valor_pago, categoria, raw_json, synced_at)
     VALUES (8, ?, '1', ?, ?, ?, ?, ?, 'Aluguel', '{}', ?)`,
  );
  pag.run(1, "Pendente", "2026-12-01", null, 50, 0, agora); // 13 dias de atraso
  pag.run(2, "Pendente", "2026-12-30", null, 80, 0, agora); // a vencer
  pag.run(3, "Quitada", "2026-11-30", "2026-11-30", 999, 999, agora); // paga: fora

  const resumo = (diasAtraso: number) =>
    BI.resumoSponte({
      inicio: "2026-12-01", fim: "2026-12-31", unidades: { modo: "lista", codigos: [8] }, diasAtraso, hoje: "2026-12-14",
    });
  const r = resumo(30);
  const u = r.ranking[0];
  assert.equal(u.alunos_ativos, 3); // 80, 81 e 83 pelo cadastro
  assert.equal(u.ativos_pelo_cadastro, true);
  assert.equal(u.alunos_contrato_vigente, 3); // 80, 81 e 82 pelo contrato
  assert.equal(u.contratos_abertos_inativos, 1); // 82
  assert.deepEqual(r.contratos_abertos.map((c) => [c.nome, c.alunos]), [["Cadastro", 1]]);
  // 30 dias certos conta em "30+"; a divida de 82 (inativo) vai para ex-alunos.
  assert.equal(r.kpis.vencido_aberto, 100);
  assert.equal(r.kpis.vencido_ex_alunos, 200);
  assert.equal(resumo(31).kpis.vencido_aberto, 0);
  // "1+ dia" nao pega o que vence hoje.
  assert.equal(resumo(1).kpis.vencido_aberto, 100);

  assert.deepEqual(u.contas.receber, {
    a_vencer: { valor: 220, parcelas: 2 }, // 20/12 e hoje
    ate_29: { valor: 0, parcelas: 0 },
    de_30_59: { valor: 100, parcelas: 1 },
    de_60_89: { valor: 200, parcelas: 1 },
    de_90: { valor: 0, parcelas: 0 },
  });
  assert.deepEqual(u.contas.pagar.ate_29, { valor: 50, parcelas: 1 });
  assert.deepEqual(u.contas.pagar.a_vencer, { valor: 80, parcelas: 1 });
  assert.equal(r.kpis.contas.receber.de_30_59.valor, 100);
  assert.equal(r.kpis.contas.pagar.a_vencer.valor, 80);
});

test("bi: quem nao lanca financeiro no Sponte tem aviso proprio; a receber de quem nao da baixa fica fora do total", () => {
  const agora = "2026-12-14T00:00:00.000Z";
  db.prepare(
    `INSERT INTO sponte_unidades (codigo_cliente, nome, moeda, ativa, ultimo_sync_ok_em, atualizado_em)
     VALUES (9, 'So matricula', 'BRL', 1, ?, ?), (10, 'Baixa parada', 'BRL', 1, ?, ?)`,
  ).run(agora, agora, agora, agora);
  db.prepare(
    `INSERT INTO sponte_matriculas (codigo_cliente, contrato_key, aluno_id, situacao_id, tipo_contrato_id,
       data_matricula, raw_json, synced_at) VALUES (9, 'T1', 90, 1, -1, '2025-03-01', '{}', ?)`,
  ).run(agora);
  const rec = db.prepare(
    `INSERT INTO sponte_parcelas_receber (codigo_cliente, conta_receber_id, numero_parcela, aluno_id, situacao,
       vencimento, data_pagamento, valor_parcela, valor_pago, raw_json, synced_at)
     VALUES (10, ?, '1', 100, ?, ?, ?, 500, ?, '{}', ?)`,
  );
  rec.run(1, "Quitada", "2025-08-10", "2025-08-10", 500, agora); // ultima baixa ha mais de um ano
  rec.run(2, "Pendente", "2026-10-10", null, 0, agora);

  const r = BI.resumoSponte({
    inicio: "2026-12-01", fim: "2026-12-31", unidades: { modo: "lista", codigos: [9, 10] }, diasAtraso: 30, hoje: "2026-12-14",
  });
  assert.deepEqual(r.sem_lancamento.map((u) => u.nome), ["So matricula"]);
  assert.deepEqual(r.sem_baixa_recente.map((u) => u.nome), ["Baixa parada"]);
  assert.equal(r.ranking.find((u) => u.nome === "Baixa parada")!.contas.receber.de_60_89.valor, 500);
  assert.equal(r.kpis.contas.receber.de_60_89.valor, 0); // fora do total
  assert.deepEqual(r.kpis.contas.receber_fora_do_total, ["Baixa parada"]);
  assert.deepEqual(r.fora_do_sponte, []); // so aparece na visao de todas as escolas
});

test("bi: multa por rescisao com nomes diferentes vira uma categoria so", () => {
  assert.equal(BI.chaveCategoria("RECISÃO"), BI.chaveCategoria("Rescisao Contratual"));
  assert.equal(BI.chaveCategoria("Multa Rescisória"), BI.chaveCategoria("RECISÃO"));
  assert.deepEqual(
    BI.agruparPorNome([
      { nome: "Rescisao Contratual", valor: 300 },
      { nome: "RECISÃO", valor: 100 },
      { nome: "Multa Rescisória", valor: 50 },
    ]),
    [{ nome: "Multa rescisória", valor: 450 }],
  );
});
