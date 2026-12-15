-- ============================================================================
-- Schema do snapshot SQLite — Dashboard Sankhya
--
-- Este arquivo é a fonte da verdade do DDL. Toda mudança incompatível bumpa
-- metadata.schema_version e adiciona um bloco "-- vN" abaixo do anterior.
--
-- Referência: PLAN_DATA_BASE.md seções 5 (schema), 6 (índices) e 14 (telas).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- metadata: controle interno (versão do schema, flags)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS metadata (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

INSERT OR IGNORE INTO metadata (key, value) VALUES
  ('schema_version', '3'),
  ('created_at',     CURRENT_TIMESTAMP);

-- ----------------------------------------------------------------------------
-- sync_state: rastreia última sincronização por entidade
--   resolve item 11 do PLAN_REVIEW (granularidade do `stale`)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sync_state (
  entity            TEXT PRIMARY KEY,
  last_synced_at    TEXT,
  last_full_sync_at TEXT,
  last_error        TEXT,
  last_error_at     TEXT,
  success_count     INTEGER NOT NULL DEFAULT 0,
  error_count       INTEGER NOT NULL DEFAULT 0,
  row_count         INTEGER NOT NULL DEFAULT 0
);

-- ----------------------------------------------------------------------------
-- empresas: seed estático (entidade Empresa bloqueada para BIMKR)
--   ver PLAN.md seção 9 (multi-empresa)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS empresas (
  CODEMP        INTEGER PRIMARY KEY,
  NOMEFANTASIA  TEXT NOT NULL,
  RAZAOSOCIAL   TEXT,
  CGC           TEXT,
  ativa         INTEGER NOT NULL DEFAULT 1,
  ordem         INTEGER NOT NULL DEFAULT 0,
  synced_at     TEXT
);

-- ----------------------------------------------------------------------------
-- parceiros: clientes + fornecedores (a flag separa)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS parceiros (
  CODPARC       INTEGER PRIMARY KEY,
  NOMEPARC      TEXT NOT NULL,
  RAZAOSOCIAL   TEXT,
  CGC_CPF       TEXT,
  TIPPESSOA     TEXT,
  EMAIL         TEXT,
  TELEFONE      TEXT,
  CELULAR       TEXT,
  DTCAD         TEXT,
  LIMCRED       REAL NOT NULL DEFAULT 0,
  CIDADE        TEXT,
  UF            TEXT,
  is_cliente    INTEGER NOT NULL DEFAULT 0,
  is_fornecedor INTEGER NOT NULL DEFAULT 0,
  ativo         INTEGER NOT NULL DEFAULT 1,
  synced_at     TEXT NOT NULL
);

-- ----------------------------------------------------------------------------
-- produtos
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS produtos (
  CODPROD       INTEGER PRIMARY KEY,
  DESCRPROD     TEXT NOT NULL,
  REFERENCIA    TEXT,
  MARCA         TEXT,
  USOPROD       TEXT,
  CODVOL        TEXT,
  CODGRUPOPROD  INTEGER,
  GRUPO_DESCR   TEXT,
  UNIDADE       TEXT,
  ativo         INTEGER NOT NULL DEFAULT 1,
  synced_at     TEXT NOT NULL
);

-- ----------------------------------------------------------------------------
-- estoque de produtos (inventário por produto e local)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS produto_estoque (
  CODEMP        INTEGER NOT NULL DEFAULT 0,
  CODPROD       INTEGER NOT NULL,
  CODLOCALORIG  INTEGER NOT NULL DEFAULT 0,
  CONTROLE      TEXT NOT NULL DEFAULT '',
  CODPARC       INTEGER NOT NULL DEFAULT 0,
  TIPO          TEXT NOT NULL DEFAULT '',
  ESTOQUE       REAL NOT NULL DEFAULT 0,
  EST_MINIMO    REAL NOT NULL DEFAULT 0,
  EST_MAXIMO    REAL NOT NULL DEFAULT 0,
  UNIDADE       TEXT,
  LOCAL_DESCR   TEXT,
  EMPRESA_NOMEFANTASIA TEXT,
  PARCEIRO_NOMEPARC TEXT,
  synced_at     TEXT NOT NULL,
  PRIMARY KEY (CODEMP, CODPROD, CODLOCALORIG, CONTROLE, CODPARC, TIPO),
  FOREIGN KEY (CODPROD) REFERENCES produtos(CODPROD)
);

CREATE INDEX IF NOT EXISTS idx_produto_estoque_prod ON produto_estoque(CODPROD);
CREATE INDEX IF NOT EXISTS idx_produto_estoque_emp ON produto_estoque(CODEMP);

-- ----------------------------------------------------------------------------
-- vendedores
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS vendedores (
  CODVEND       INTEGER PRIMARY KEY,
  APELIDO       TEXT NOT NULL,
  ativo         INTEGER NOT NULL DEFAULT 1,
  synced_at     TEXT NOT NULL
);

-- ----------------------------------------------------------------------------
-- tipos_operacao: TGFTOP. Define se um pedido é Venda (V) ou Compra (C)
--   resolve item 1 do PLAN_REVIEW (TIPMOV é chave pra TGFTOP)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tipos_operacao (
  CODTIPOPER  INTEGER PRIMARY KEY,
  DESCROPER   TEXT NOT NULL,
  TIPMOV      TEXT NOT NULL,
  ATIVO       INTEGER NOT NULL DEFAULT 1,
  synced_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tipos_operacao_tipmov ON tipos_operacao(TIPMOV);

-- ----------------------------------------------------------------------------
-- tipos_titulo + naturezas: dimensões pequenas para join legível
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tipos_titulo (
  CODTIPTIT   INTEGER PRIMARY KEY,
  DESCRTIPTIT TEXT NOT NULL,
  synced_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS naturezas (
  CODNAT      INTEGER PRIMARY KEY,
  DESCRNAT    TEXT NOT NULL,
  synced_at   TEXT NOT NULL
);

-- ----------------------------------------------------------------------------
-- projetos: dimensão de projetos / finalidade (TCSPRJ)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS projetos (
  CODPROJ      INTEGER PRIMARY KEY,
  CODPROJPAI   INTEGER,
  GRAU         INTEGER,
  ANALITICO    TEXT,
  IDENTIFICACAO TEXT,
  DESCRPROJ    TEXT,
  ativo        INTEGER NOT NULL DEFAULT 1,
  synced_at    TEXT NOT NULL
);

-- ----------------------------------------------------------------------------
-- centros_resultado: dimensão de centros de resultado (TSICUS)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS centros_resultado (
  CODCENCUS   INTEGER PRIMARY KEY,
  DESCRCENCUS TEXT NOT NULL,
  ativo       INTEGER NOT NULL DEFAULT 1,
  synced_at   TEXT NOT NULL
);

-- ----------------------------------------------------------------------------
-- titulos: Financeiro (contas a receber + a pagar)
--
-- Campos derivados (preenchidos pelo sync, NÃO vêm do Sankhya):
--   tipo          'receber' (RECDESP=1) | 'pagar' (RECDESP=-1)
--   valor_aberto  VLRDESDOB - VLRBAIXA quando DHBAIXA IS NULL, senão 0
--   is_em_aberto  1 quando DHBAIXA IS NULL, senão 0
--
-- NOTA: FKs de CODPARC/CODTIPTIT/CODNAT removidas no MVP (mesma decisão de
-- `pedidos` — parceiros ainda não tem sync, e títulos podem referenciar
-- CODTIPTIT/CODNAT pontuais que não passariam no enforcement). Reativar via
-- migration quando todos os syncs estiverem maduros. FK em CODEMP mantida;
-- o sync auto-cria stubs de empresas desconhecidas (mesmo padrão de pedidos).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS titulos (
  NUFIN         INTEGER PRIMARY KEY,
  NUNOTA        INTEGER,
  CODEMP        INTEGER NOT NULL,
  CODPARC       INTEGER NOT NULL,
  CODCENCUS     INTEGER,
  CODPROJ       INTEGER,
  CODTIPTIT     INTEGER,
  CODTIPOPER    INTEGER,
  CODNAT        INTEGER,
  RECDESP       INTEGER NOT NULL,
  PROVISAO      TEXT,
  tipo          TEXT NOT NULL,
  DTNEG         TEXT,
  DTVENC        TEXT,
  DHBAIXA       TEXT,
  DHCONCIL      TEXT,
  DTCONTAB      TEXT,
  VLRDESDOB     REAL NOT NULL DEFAULT 0,
  VLRBAIXA      REAL NOT NULL DEFAULT 0,
  VLRJURO       REAL NOT NULL DEFAULT 0,
  VLRMULTA      REAL NOT NULL DEFAULT 0,
  VLRDESC       REAL NOT NULL DEFAULT 0,
  HISTORICO     TEXT,
  RATEADO       TEXT,
  NUMNOTA       INTEGER,
  SERIENOTA     TEXT,
  valor_aberto  REAL NOT NULL DEFAULT 0,
  is_em_aberto  INTEGER NOT NULL DEFAULT 1,
  synced_at     TEXT NOT NULL,
  FOREIGN KEY (CODEMP) REFERENCES empresas(CODEMP)
);

-- ----------------------------------------------------------------------------
-- titulos_rateio: rateio por projeto (extraído de TGFRAT)
-- Armazena percentuais e projetos vinculados a um NUFIN
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS titulos_rateio (
  NUFIN       INTEGER NOT NULL,
  CODPROJ     INTEGER,
  PERCRATEIO  REAL NOT NULL DEFAULT 0,
  CODEMP      INTEGER,
  synced_at   TEXT NOT NULL,
  PRIMARY KEY (NUFIN, CODPROJ)
);

CREATE INDEX IF NOT EXISTS idx_titulos_rateio_nufin ON titulos_rateio(NUFIN);
CREATE INDEX IF NOT EXISTS idx_titulos_rateio_proj ON titulos_rateio(CODPROJ);
CREATE INDEX IF NOT EXISTS idx_centros_resultado_descr ON centros_resultado(DESCRCENCUS);


-- ----------------------------------------------------------------------------
-- pedidos: CabecalhoNota (vendas + compras + devoluções)
--
-- NOTA: FKs removidas no MVP porque as tabelas-pai (parceiros, vendedores)
-- ainda não são sincronizadas; e o seed de `empresas` cobre 7 CODEMPs
-- conhecidos, mas o Sankhya pode retornar pedidos de CODEMPs 3/4/7/9/10
-- (alertado em PLAN.md seção 9). O service `syncPedidos` insere uma
-- empresa stub automaticamente quando encontra CODEMP desconhecido.
-- As FKs voltam via migration quando todos os syncs estiverem rodando.
-- Ver PLAN_DATA_BASE.md seção 13 (riscos).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pedidos (
  NUNOTA      INTEGER PRIMARY KEY,
  CODEMP      INTEGER NOT NULL,
  CODPARC     INTEGER NOT NULL,
  CODCENCUS   INTEGER,
  CODPROJ     INTEGER,
  CODVEND     INTEGER,
  CODTIPOPER  INTEGER NOT NULL,
  TIPMOV      TEXT NOT NULL,
  NUMNOTA     INTEGER,
  SERIENOTA   TEXT,
  DTNEG       TEXT NOT NULL,
  DTFATUR     TEXT,
  DTENTSAI    TEXT,
  CODPARCTRANSP INTEGER,
  TRANSPORTADORA_NOME TEXT,
  CIF_FOB     TEXT,
  QTDVOL      REAL NOT NULL DEFAULT 0,
  STATUSNOTA  TEXT,
  PENDENTE    TEXT,
  VLRNOTA     REAL NOT NULL DEFAULT 0,
  VLRDESC     REAL NOT NULL DEFAULT 0,
  VLRFRETE    REAL NOT NULL DEFAULT 0,
  AD_OBS      TEXT,
  synced_at   TEXT NOT NULL
);

-- ----------------------------------------------------------------------------
-- pedido_itens: ItemNota
--   FKs removidas no MVP pelo mesmo motivo de `pedidos` acima.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pedido_itens (
  NUNOTA       INTEGER NOT NULL,
  SEQUENCIA    INTEGER NOT NULL,
  CODPROD      INTEGER NOT NULL,
  QTDNEG       REAL NOT NULL DEFAULT 0,
  VLRUNIT      REAL NOT NULL DEFAULT 0,
  VLRTOT       REAL NOT NULL DEFAULT 0,
  VLRDESC      REAL NOT NULL DEFAULT 0,
  CODLOCALORIG INTEGER,
  -- TGFITE.USOPROD. 'D' = componente de kit desmembrado: o valor dele ja esta
  -- no item do conjunto, entao soma de faturamento por item precisa ignora-lo.
  USOPROD      TEXT,
  synced_at    TEXT NOT NULL,
  PRIMARY KEY (NUNOTA, SEQUENCIA)
);

-- ----------------------------------------------------------------------------
-- pedido_nota: vínculo pedido -> nota fiscal (origem TGFVAR)
--
-- Na TGFCAB o pedido e a nota são lançamentos separados: TIPMOV 'P' é o
-- pedido de venda, TIPMOV 'V' é a nota emitida a partir dele. A TGFVAR liga
-- os dois (NUNOTAORIG = pedido, NUNOTA = nota) com uma linha por item; aqui
-- fica consolidado em um par por vínculo.
--
-- Sem esta tabela não dá para responder "quais pedidos ainda não viraram
-- nota", que é a pergunta da tela comercial.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pedido_nota (
  NUNOTA_PEDIDO INTEGER NOT NULL,
  NUNOTA_NOTA   INTEGER NOT NULL,
  synced_at     TEXT NOT NULL,
  PRIMARY KEY (NUNOTA_PEDIDO, NUNOTA_NOTA)
);

CREATE INDEX IF NOT EXISTS idx_pedido_nota_pedido ON pedido_nota(NUNOTA_PEDIDO);
CREATE INDEX IF NOT EXISTS idx_pedido_nota_nota   ON pedido_nota(NUNOTA_NOTA);

-- ============================================================================
-- v2 (2026-05-14): categorização de despesas para o donut da tela Financeira
--   ver PLAN_DATA_BASE.md seção 14.2.
--   Naturezas Sankhya (~30) são agrupadas em 6 categorias macro.
--   'OUTROS' funciona como fallback — nenhum gasto desaparece do total.
-- ============================================================================

CREATE TABLE IF NOT EXISTS categorias_despesa (
  codigo     TEXT PRIMARY KEY,
  descricao  TEXT NOT NULL,
  cor_hex    TEXT,
  ordem      INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO categorias_despesa (codigo, descricao, cor_hex, ordem) VALUES
  ('CMV',        'Custo da Mercadoria Vendida',  '#FFD600', 1),
  ('PESSOAL',    'Pessoal e Encargos',           '#3B82F6', 2),
  ('LOGISTICA',  'Logística e Transporte',       '#10B981', 3),
  ('ADMIN',      'Administrativo',               '#A855F7', 4),
  ('MARKETING',  'Marketing e Publicidade',      '#EF4444', 5),
  ('OUTROS',     'Outros',                       '#6B7280', 99);

CREATE TABLE IF NOT EXISTS natureza_categoria (
  CODNAT    INTEGER PRIMARY KEY,
  categoria TEXT NOT NULL,
  FOREIGN KEY (CODNAT)    REFERENCES naturezas(CODNAT),
  FOREIGN KEY (categoria) REFERENCES categorias_despesa(codigo)
);

-- ============================================================================
-- Índices (justificados por endpoint — ver PLAN_DATA_BASE.md seção 6)
-- ============================================================================

-- /api/receber, /api/pagar
CREATE INDEX IF NOT EXISTS idx_titulos_emp_aberto_tipo
  ON titulos(CODEMP, is_em_aberto, tipo);

-- /api/dashboard/aging-receber
CREATE INDEX IF NOT EXISTS idx_titulos_emp_tipo_venc
  ON titulos(CODEMP, tipo, DTVENC)
  WHERE is_em_aberto = 1;

-- /api/recebidos (range em DHCONCIL ou DHBAIXA)
CREATE INDEX IF NOT EXISTS idx_titulos_emp_concil ON titulos(CODEMP, DHCONCIL);
CREATE INDEX IF NOT EXISTS idx_titulos_emp_baixa  ON titulos(CODEMP, DHBAIXA);

-- /api/vendas, /api/compras, /api/dashboard/faturamento*
CREATE INDEX IF NOT EXISTS idx_pedidos_emp_tipmov_dtneg
  ON pedidos(CODEMP, TIPMOV, DTNEG);

-- /api/dashboard/empresa/* e /api/dashboard/vendedores/*
-- As telas usam faturamento por DTFATUR/CODTIPOPER, não DTNEG/TIPMOV.
CREATE INDEX IF NOT EXISTS idx_pedidos_faturamento_status_dt_top_emp
  ON pedidos(STATUSNOTA, DTFATUR, CODTIPOPER, CODEMP);

CREATE INDEX IF NOT EXISTS idx_pedidos_faturamento_vend_status_dt_top
  ON pedidos(CODVEND, STATUSNOTA, DTFATUR, CODTIPOPER);

-- /api/dashboard/top-clientes (pesado, reavaliar)
CREATE INDEX IF NOT EXISTS idx_pedidos_emp_tipmov_parc_dtneg
  ON pedidos(CODEMP, TIPMOV, CODPARC, DTNEG);

-- Joins
CREATE INDEX IF NOT EXISTS idx_pedido_itens_prod ON pedido_itens(CODPROD);

-- Autocomplete
CREATE INDEX IF NOT EXISTS idx_parceiros_nome ON parceiros(NOMEPARC);
CREATE INDEX IF NOT EXISTS idx_produtos_descr ON produtos(DESCRPROD);

-- v2: tela Financeira (14.2)
CREATE INDEX IF NOT EXISTS idx_titulos_emp_tipo_dtneg
  ON titulos(CODEMP, tipo, DTNEG);

CREATE INDEX IF NOT EXISTS idx_titulos_emp_natureza_dtneg
  ON titulos(CODEMP, CODNAT, DTNEG)
  WHERE tipo = 'despesa';

CREATE INDEX IF NOT EXISTS idx_titulos_rec_prov_dtneg
  ON titulos(RECDESP, PROVISAO, DTNEG);

CREATE INDEX IF NOT EXISTS idx_titulos_aberto_rec_prov
  ON titulos(is_em_aberto, RECDESP, PROVISAO);

CREATE INDEX IF NOT EXISTS idx_titulos_dhbaixa
  ON titulos(DHBAIXA);

CREATE INDEX IF NOT EXISTS idx_natcat_categoria
  ON natureza_categoria(categoria);

-- ============================================================================
-- v3 raw Sankhya: inventario e extracao ampla de entidades/campos/registros.
--
-- Essas tabelas NAO alimentam diretamente o dashboard. Elas guardam o que o
-- usuario Sankhya atual consegue ler, em JSON, para exploracao e posterior
-- modelagem em tabelas tratadas.
-- ============================================================================

CREATE TABLE IF NOT EXISTS sankhya_raw_runs (
  run_id      TEXT PRIMARY KEY,
  mode        TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  status      TEXT NOT NULL,
  config_json TEXT NOT NULL,
  error       TEXT
);

CREATE TABLE IF NOT EXISTS sankhya_raw_entities (
  entity          TEXT PRIMARY KEY,
  description     TEXT,
  table_name      TEXT,
  status          TEXT NOT NULL,
  field_count     INTEGER NOT NULL DEFAULT 0,
  sample_count    INTEGER NOT NULL DEFAULT 0,
  total_reported  INTEGER,
  last_error      TEXT,
  last_probed_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sankhya_raw_fields (
  entity        TEXT NOT NULL,
  field_name    TEXT NOT NULL,
  field_order   INTEGER NOT NULL,
  raw_meta_json TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  PRIMARY KEY (entity, field_name)
);

CREATE TABLE IF NOT EXISTS sankhya_raw_records (
  run_id     TEXT NOT NULL,
  entity     TEXT NOT NULL,
  page       INTEGER NOT NULL,
  row_number INTEGER NOT NULL,
  data_json  TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (run_id, entity, page, row_number)
);

CREATE INDEX IF NOT EXISTS idx_sankhya_raw_records_entity
  ON sankhya_raw_records(entity);

-- ----------------------------------------------------------------------------
-- usuarios: contas com senha propria, guardadas no snapshot.
--
-- As contas de APP_LOGIN_* e JULIANA_LOGIN_* continuam vindo do ambiente e nao
-- aparecem aqui. Esta tabela existe porque 'trocar a senha no primeiro acesso'
-- precisa de estado por usuario, e variavel de ambiente nao guarda estado.
--
-- A senha nunca e gravada em texto: senha_hash e scrypt sobre senha + salt.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS usuarios (
  email              TEXT PRIMARY KEY,
  senha_hash         TEXT NOT NULL,
  senha_salt         TEXT NOT NULL,
  deve_trocar_senha  INTEGER NOT NULL DEFAULT 1,
  criado_em          TEXT NOT NULL,
  senha_alterada_em  TEXT
);

-- ----------------------------------------------------------------------------
-- metas_vendedor: meta mensal de venda por vendedor, digitada no painel.
--
-- O modulo de metas do Sankhya esta instalado mas com as tabelas de valor
-- vazias, entao a meta nasce aqui. Uma linha por vendedor e mes (YYYY-MM);
-- apagar a meta e apagar a linha. alterado_por guarda o e-mail de quem
-- gravou, para saber de onde veio cada numero.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS metas_vendedor (
  CODVEND       INTEGER NOT NULL,
  ano_mes       TEXT NOT NULL,
  valor         REAL NOT NULL,
  alterado_por  TEXT,
  alterado_em   TEXT NOT NULL,
  PRIMARY KEY (CODVEND, ano_mes)
);

-- ============================================================================
-- Sponte: BI das unidades My Robot School
--
-- Espelho do Sponte (WSAPIEdu) sem regra de negocio; as regras (receita,
-- inadimplencia, matriculas) ficam em services/sponte-bi.ts. Toda linha guarda
-- o codigo do cliente Sponte (uma unidade = um CodigoCliente), o ID original
-- do Sponte, o JSON cru devolvido (sem dado pessoal sensivel) e quando foi lido.
-- ============================================================================

-- Unidades lidas da tabela `units` do MySQL do MyRobot. O token NAO fica aqui.
CREATE TABLE IF NOT EXISTS sponte_unidades (
  codigo_cliente       INTEGER PRIMARY KEY,
  idunits              INTEGER,
  nome                 TEXT NOT NULL,
  empresa              TEXT,
  cnpj                 TEXT,
  idcountry            INTEGER,
  moeda                TEXT,
  ativa                INTEGER NOT NULL DEFAULT 1,
  ultimo_sync_ok_em    TEXT,
  ultimo_erro          TEXT,
  ultimo_erro_em       TEXT,
  atualizado_em        TEXT NOT NULL
);

-- Contas a receber (GetParcelas): uma linha por parcela.
CREATE TABLE IF NOT EXISTS sponte_parcelas_receber (
  codigo_cliente    INTEGER NOT NULL,
  conta_receber_id  INTEGER NOT NULL,
  numero_parcela    TEXT NOT NULL,
  aluno_id          INTEGER,
  situacao          TEXT,
  vencimento        TEXT,
  data_pagamento    TEXT,
  valor_parcela     REAL NOT NULL DEFAULT 0,
  valor_pago        REAL NOT NULL DEFAULT 0,
  categoria_id      INTEGER,
  categoria         TEXT,
  forma_cobranca    TEXT,
  tipo_recebimento  TEXT,
  raw_json          TEXT NOT NULL,
  synced_at         TEXT NOT NULL,
  PRIMARY KEY (codigo_cliente, conta_receber_id, numero_parcela)
);
CREATE INDEX IF NOT EXISTS idx_sponte_receber_pagamento
  ON sponte_parcelas_receber(data_pagamento);
CREATE INDEX IF NOT EXISTS idx_sponte_receber_vencimento
  ON sponte_parcelas_receber(codigo_cliente, vencimento);

-- Contas a pagar (GetParcelasPagar): uma linha por parcela.
CREATE TABLE IF NOT EXISTS sponte_parcelas_pagar (
  codigo_cliente    INTEGER NOT NULL,
  conta_pagar_id    INTEGER NOT NULL,
  numero_parcela    TEXT NOT NULL,
  situacao          TEXT,
  vencimento        TEXT,
  data_pagamento    TEXT,
  valor_parcela     REAL NOT NULL DEFAULT 0,
  valor_pago        REAL NOT NULL DEFAULT 0,
  categoria_id      INTEGER,
  categoria         TEXT,
  forma_cobranca    TEXT,
  tipo_recebimento  TEXT,
  raw_json          TEXT NOT NULL,
  synced_at         TEXT NOT NULL,
  PRIMARY KEY (codigo_cliente, conta_pagar_id, numero_parcela)
);
CREATE INDEX IF NOT EXISTS idx_sponte_pagar_pagamento
  ON sponte_parcelas_pagar(data_pagamento);
CREATE INDEX IF NOT EXISTS idx_sponte_pagar_vencimento
  ON sponte_parcelas_pagar(codigo_cliente, vencimento);

-- Matriculas / contratos (GetMatriculas). contrato_key = 'T<ContratoID>' para
-- turma ou 'L<ContratoAulaLivreID>' para aula livre.
-- situacao_id: 1 Vigente, 2 Encerrado, 3 Rescindido, 4 Cancelado, 5 Trancado,
-- 6 Pre-Matricula. tipo_contrato_id: -1 Matricula, -2 Rematricula.
CREATE TABLE IF NOT EXISTS sponte_matriculas (
  codigo_cliente     INTEGER NOT NULL,
  contrato_key       TEXT NOT NULL,
  aluno_id           INTEGER,
  situacao_id        INTEGER,
  situacao           TEXT,
  tipo_contrato_id   INTEGER,
  curso              TEXT,
  turma              TEXT,
  numero_contrato    TEXT,
  data_matricula     TEXT,
  data_inicio        TEXT,
  data_termino       TEXT,
  data_encerramento  TEXT,
  raw_json           TEXT NOT NULL,
  synced_at          TEXT NOT NULL,
  PRIMARY KEY (codigo_cliente, contrato_key)
);
CREATE INDEX IF NOT EXISTS idx_sponte_matriculas_datas
  ON sponte_matriculas(data_matricula, data_encerramento);

-- Alunos com a situacao "Ativo" no cadastro do Sponte (GetAlunos com
-- SituacaoAlunoID=-1): e o numero de ativos que a escola ve no Sponte. So o
-- ID fica aqui; CPF, endereco e senha do portal sao descartados no sync.
CREATE TABLE IF NOT EXISTS sponte_alunos_ativos (
  codigo_cliente  INTEGER NOT NULL,
  aluno_id        INTEGER NOT NULL,
  synced_at       TEXT NOT NULL,
  PRIMARY KEY (codigo_cliente, aluno_id)
);

-- Quando a lista de ativos de cada unidade foi lida. Unidade sem linha aqui
-- (antes do primeiro ciclo) conta os ativos pelo contrato vigente.
CREATE TABLE IF NOT EXISTS sponte_alunos_leitura (
  codigo_cliente  INTEGER PRIMARY KEY,
  lido_em         TEXT NOT NULL
);

-- Log de cada chamada ao Sponte, para rastrear qualquer numero ate a origem.
CREATE TABLE IF NOT EXISTS sponte_sync_log (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo_cliente   INTEGER NOT NULL,
  metodo           TEXT NOT NULL,
  parametros       TEXT,
  iniciado_em      TEXT NOT NULL,
  duracao_ms       INTEGER NOT NULL,
  linhas           INTEGER NOT NULL DEFAULT 0,
  retorno          TEXT,
  erro             TEXT
);
CREATE INDEX IF NOT EXISTS idx_sponte_sync_log_quando
  ON sponte_sync_log(iniciado_em);
