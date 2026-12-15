import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownUp,
  CalendarDays,
  ChevronDown,
  GraduationCap,
  Landmark,
  RefreshCw,
  School,
  TrendingDown,
  UserMinus,
  UserPlus,
  Wallet,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { KpiCard } from "@/components/dashboard/KpiCard";
import { MultiSelect } from "@/components/layout/GlobalFilters";
import { PanelCard } from "@/components/dashboard/PanelCard";
import { QueryState } from "@/components/dashboard/QueryState";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiJson } from "@/lib/api";
import {
  barTooltipCursor,
  chartTooltipItemStyle,
  chartTooltipLabelStyle,
  chartTooltipStyle,
} from "@/lib/chart-style";
import { formatCurrency, formatDate, formatDateTime, formatInt, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Tipos da API (/api/sponte/*)
// ---------------------------------------------------------------------------

type UnidadeResumo = {
  codigo_cliente: number;
  nome: string;
  moeda: string | null;
  no_consolidado: boolean;
  /** Falso quando a unidade nao da baixa de pagamento no Sponte ha 60+ dias. */
  /** Unidade que fechou: fica no ranking pelo historico, com a marca. */
  fechada: boolean;
  financeiro_em_dia: boolean;
  ultimo_pagamento: string | null;
  /** % quitado das parcelas vencidas ha 30-120 dias; null se poucas parcelas. */
  taxa_baixa_pct: number | null;
  receita_alunos: number;
  outras_receitas: number;
  aportes: number;
  despesas: number;
  /** Lancou alguma despesa no Sponte no periodo. */
  lanca_despesas: boolean;
  // null sem despesa completa (abaixo do minimo) ou sem baixa da receita.
  saldo: number | null;
  // null quando financeiro_em_dia e falso: sem baixa, o "vencido" nao e real.
  vencido_aberto: number | null;
  inadimplencia_pct: number | null;
  alunos_inadimplentes: number | null;
  vencido_ex_alunos: number | null;
  ex_alunos_devedores: number | null;
  /** Situacao "Ativo" no cadastro do Sponte (ou contrato vigente, se o cadastro nao foi lido). */
  alunos_ativos: number;
  ativos_pelo_cadastro: boolean;
  alunos_contrato_vigente: number;
  /** Inativos no cadastro com contrato ainda vigente; null sem cadastro lido. */
  contratos_abertos_inativos: number | null;
  /** Tem alguma parcela a receber no historico do Sponte. */
  lanca_financeiro: boolean;
  contas: { receber: ContasPorFaixa; pagar: ContasPorFaixa };
  matriculas_novas: number;
  rematriculas: number;
  saidas: number;
  ultimo_sync_ok_em: string | null;
  ultimo_erro: string | null;
};

type FaixaConta = "a_vencer" | "ate_29" | "de_30_59" | "de_60_89" | "de_90";
type ContasPorFaixa = Record<FaixaConta, { valor: number; parcelas: number }>;

type Fatia = { nome: string; valor: number };

type ResumoSponte = {
  periodo: { inicio: string; fim: string };
  hoje: string;
  dias_atraso: number;
  corte_vencimento: string;
  kpis: {
    receita_alunos: number;
    outras_receitas: number;
    aportes: number;
    despesas: number;
    /** Soma do saldo das unidades com despesa completa; null se nenhuma tem. */
    saldo: number | null;
    unidades_com_saldo: number;
    unidades_com_despesa: number;
    unidades_no_total: number;
    despesa_minima_pct: number;
    vencido_aberto: number;
    /** Em valor: aberto / tudo que ja venceu dos alunos ativos. */
    inadimplencia_pct: number | null;
    alunos_inadimplentes: number;
    /** Base da inadimplencia em alunos: ativos das unidades em dia. */
    alunos_ativos_inad: number;
    unidades_inad: number;
    vencido_ex_alunos: number;
    ex_alunos_devedores: number;
    alunos_ativos: number;
    alunos_contrato_vigente: number;
    contratos_abertos_inativos: number;
    contas: {
      /** So unidades que dao baixa no Sponte. */
      receber: ContasPorFaixa;
      pagar: ContasPorFaixa;
      receber_fora_do_total: string[];
    };
    matriculas_novas: number;
    rematriculas: number;
    saidas: { total: number; rescindidos: number; cancelados: number; trancados: number };
  };
  serie_mensal: Array<{
    mes: string;
    receita: number;
    despesas: number;
    saldo: number | null;
    unidades_com_saldo: number;
    matriculas_novas: number;
    rematriculas: number;
    saidas: number;
  }>;
  ranking: UnidadeResumo[];
  receita_por_categoria: Fatia[];
  receita_por_forma: Fatia[];
  despesas_por_categoria: Fatia[];
  fora_do_consolidado: Array<{ codigo_cliente: number; nome: string; moeda: string | null }>;
  dias_sem_baixa: number;
  taxa_baixa_minima: number;
  sem_baixa_recente: Array<{
    codigo_cliente: number;
    nome: string;
    ultimo_pagamento: string | null;
    taxa_baixa_pct: number | null;
  }>;
  /** Unidades que o Sponte nunca deixou ler; ficam fora do ranking e dos totais. */
  sem_acesso: Array<{ codigo_cliente: number; nome: string; motivo: string }>;
  /** Unidades que fecharam; com_historico = tem dados lidos (aparecem no ranking). */
  fechadas: Array<{ codigo_cliente: number; nome: string; com_historico: boolean }>;
  /** Lidas, abertas e sem nenhuma parcela a receber: nao usam o financeiro do Sponte. */
  sem_lancamento: Array<{ codigo_cliente: number; nome: string; alunos_ativos: number }>;
  /** Em operacao, mas fora do Sponte (sem dado no BI). */
  fora_do_sponte: Array<{ nome: string; observacao?: string }>;
  /** Alunos inativos no cadastro com contrato ainda vigente. */
  contratos_abertos: Array<{ codigo_cliente: number; nome: string; alunos: number }>;
  sync: {
    ultimo_ciclo_em: string | null;
    ultimo_erro: string | null;
    unidades: number;
    unidades_com_erro: number;
    unidades_sem_sync: number;
  };
};

type UnidadesResponse = {
  unidades: Array<{
    codigo_cliente: number;
    nome: string;
    ativa: number;
    ultimo_sync_ok_em: string | null;
    fechada: boolean;
  }>;
};

export const Route = createFileRoute("/sponte")({ component: SpontePage });

// ---------------------------------------------------------------------------
// Periodo: mes de um ano, ou o ano inteiro
// ---------------------------------------------------------------------------

const MESES = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"];
const nomeMes = (m: string) => {
  const nome = new Intl.DateTimeFormat("pt-BR", { month: "long" }).format(
    new Date(2026, Number(m) - 1, 1),
  );
  return nome.charAt(0).toUpperCase() + nome.slice(1);
};
/** Eixo do grafico em "280 mil" / "1,2 mi": curto o bastante para nao quebrar. */
const eixoReais = (v: number) =>
  Math.abs(v) >= 1_000_000
    ? `${(v / 1_000_000).toFixed(1).replace(".", ",")} mi`
    : `${Math.round(v / 1000)} mil`;
const mesCurto = (anoMes: string) => {
  const [ano, mes] = anoMes.split("-").map(Number);
  return new Intl.DateTimeFormat("pt-BR", { month: "short", year: "2-digit" })
    .format(new Date(ano, mes - 1, 1))
    .replace(".", "");
};

function faixa(mes: string, ano: string) {
  if (mes === "ano") return { inicio: `${ano}-01-01`, fim: `${ano}-12-31` };
  const ultimo = new Date(Number(ano), Number(mes), 0).getDate();
  return { inicio: `${ano}-${mes}-01`, fim: `${ano}-${mes}-${String(ultimo).padStart(2, "0")}` };
}

type Ordem = keyof Pick<
  UnidadeResumo,
  | "receita_alunos"
  | "despesas"
  | "saldo"
  | "vencido_aberto"
  | "vencido_ex_alunos"
  | "inadimplencia_pct"
  | "alunos_ativos"
  | "matriculas_novas"
  | "saidas"
>;

function SpontePage() {
  const hoje = new Date();
  const [mes, setMes] = useState(String(hoje.getMonth() + 1).padStart(2, "0"));
  const [ano, setAno] = useState(String(hoje.getFullYear()));
  // Escolas marcadas no filtro; vazio = todas.
  const [escolas, setEscolas] = useState<number[]>([]);
  const unidade = escolas.length > 0 ? [...escolas].sort((a, b) => a - b).join(",") : "todas";
  const [diasAtraso, setDiasAtraso] = useState("30");
  const [ordem, setOrdem] = useState<Ordem>("receita_alunos");

  const anos = useMemo(
    () => Array.from({ length: 4 }, (_, i) => String(hoje.getFullYear() - i)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const { inicio, fim } = faixa(mes, ano);

  const unidades = useQuery({
    queryKey: ["sponte-unidades"],
    queryFn: () => apiJson<UnidadesResponse>("/api/sponte/unidades"),
  });
  const resumo = useQuery({
    queryKey: ["sponte-resumo", inicio, fim, unidade, diasAtraso],
    queryFn: () =>
      apiJson<ResumoSponte>("/api/sponte/resumo", { inicio, fim, unidades: unidade, diasAtraso }),
  });
  const data = resumo.data;

  const ranking = useMemo(() => {
    const linhas = [...(data?.ranking ?? [])];
    return linhas.sort((a, b) => (Number(b[ordem]) || 0) - (Number(a[ordem]) || 0));
  }, [data, ordem]);

  const semDados = data && data.sync.unidades === 0;
  const rotuloPeriodo = mes === "ano" ? `Ano de ${ano}` : `${nomeMes(mes)} de ${ano}`;

  return (
    <div className="space-y-5">
      <section className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-primary">
            My Robot School · Sponte
          </p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">
            Desempenho das unidades
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Receita, despesas, inadimplência e matrículas de todas as unidades. {rotuloPeriodo}.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 rounded-lg border border-border/50 bg-surface p-1.5 text-sm text-muted-foreground">
            <CalendarDays className="ml-1 h-4 w-4 text-primary" />
            <Select value={mes} onValueChange={setMes}>
              <SelectTrigger
                className="h-8 w-[130px] border-0 bg-transparent px-2 shadow-none"
                aria-label="Mês"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ano">Ano inteiro</SelectItem>
                {MESES.map((m) => (
                  <SelectItem key={m} value={m}>
                    {nomeMes(m)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={ano} onValueChange={setAno}>
              <SelectTrigger
                className="h-8 w-[82px] border-0 bg-transparent px-2 shadow-none"
                aria-label="Ano"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {anos.map((a) => (
                  <SelectItem key={a} value={a}>
                    {a}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <MultiSelect
            label="Escolas"
            icon={<School className="h-4 w-4 text-primary" />}
            options={(unidades.data?.unidades ?? [])
              // So escolas que o Sponte ja deixou ler: as outras nao tem dado.
              .filter((u) => u.ativa === 1 && u.ultimo_sync_ok_em)
              .map((u) => ({
                value: u.codigo_cliente,
                label: u.fechada ? `${u.nome} (sem dados)` : u.nome,
              }))}
            selected={escolas}
            onChange={setEscolas}
            emptyLabel="Todas"
            allLabel="Todas"
            selecionadosLabel="selecionadas"
            triggerClassName="h-11 rounded-lg border-border/50 px-3"
          />
          <div className="flex items-center gap-2 rounded-lg border border-border/50 bg-surface p-1.5 text-sm text-muted-foreground">
            <AlertTriangle className="ml-1 h-4 w-4 text-warning" />
            <Select value={diasAtraso} onValueChange={setDiasAtraso}>
              <SelectTrigger
                className="h-8 w-[170px] border-0 bg-transparent px-2 shadow-none"
                aria-label="Atraso para inadimplência"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="1">Atraso de 1+ dia</SelectItem>
                <SelectItem value="30">Atraso de 30+ dias</SelectItem>
                <SelectItem value="60">Atraso de 60+ dias</SelectItem>
                <SelectItem value="90">Atraso de 90+ dias</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </section>

      <QueryState
        loading={resumo.isLoading}
        error={resumo.error}
        retry={() => void resumo.refetch()}
      />

      {semDados && (
        <div className="grid min-h-[280px] place-items-center rounded-2xl border border-border/60 bg-surface p-8 text-center">
          <div>
            <RefreshCw className="mx-auto h-8 w-8 text-primary" />
            <h2 className="mt-4 text-lg font-semibold text-foreground">
              O Sponte ainda não foi sincronizado
            </h2>
            <p className="mt-2 max-w-md text-sm text-muted-foreground">
              A primeira carga lê as unidades da tabela de credenciais e busca o histórico de cada
              uma. Ela roda sozinha alguns minutos depois de o servidor subir.
            </p>
          </div>
        </div>
      )}

      {data && !semDados && (
        <>
          <AvisosDados data={data} />

          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard
              label="Receita de alunos"
              value={formatCurrency(data.kpis.receita_alunos)}
              hint={
                data.kpis.outras_receitas > 0
                  ? `+ ${formatCurrency(data.kpis.outras_receitas)} de outras receitas`
                  : "Parcelas pagas no período"
              }
              detail={
                data.kpis.aportes > 0
                  ? `Fora da receita: ${formatCurrency(data.kpis.aportes)} de capital de giro e aportes`
                  : undefined
              }
              tone="primary"
              icon={Wallet}
            />
            <KpiCard
              label="Despesas pagas"
              value={formatCurrency(data.kpis.despesas)}
              hint={`Lançadas no Sponte por ${formatInt(data.kpis.unidades_com_despesa)} de ${formatInt(data.kpis.unidades_no_total)} unidades`}
              detail={
                data.kpis.unidades_com_despesa < data.kpis.unidades_no_total
                  ? "As demais pagam as contas fora do Sponte"
                  : undefined
              }
              tone="warning"
              icon={TrendingDown}
            />
            <KpiCard
              label="Saldo"
              value={data.kpis.saldo == null ? "—" : formatCurrency(data.kpis.saldo)}
              hint={
                data.kpis.saldo == null
                  ? "Nenhuma unidade lançou as despesas completas no Sponte no período"
                  : `Receita menos despesa das ${formatInt(data.kpis.unidades_com_saldo)} unidades com despesas completas`
              }
              detail={`Entra no saldo quem lança despesa de pelo menos ${data.kpis.despesa_minima_pct}% da receita e dá baixa no Sponte`}
              tone={
                data.kpis.saldo == null ? "neutral" : data.kpis.saldo >= 0 ? "success" : "danger"
              }
              icon={Landmark}
            />
            <KpiCard
              label="Inadimplência"
              value={formatPercent(data.kpis.inadimplencia_pct)}
              // O % e em valor; em alunos o numero e outro, entao os dois aparecem.
              hint={`Do valor vencido há ${data.dias_atraso}+ dias · ${formatCurrency(data.kpis.vencido_aberto)} em aberto`}
              detail={[
                `${formatInt(data.kpis.alunos_inadimplentes)} de ${formatInt(data.kpis.alunos_ativos_inad)} alunos ativos${
                  data.kpis.alunos_ativos_inad > 0
                    ? ` (${formatPercent((data.kpis.alunos_inadimplentes / data.kpis.alunos_ativos_inad) * 100)})`
                    : ""
                } em ${formatInt(data.kpis.unidades_inad)} unidades`,
                data.kpis.vencido_ex_alunos > 0
                  ? `ex-alunos fora do %: ${formatCurrency(data.kpis.vencido_ex_alunos)}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
              tone={(data.kpis.inadimplencia_pct ?? 0) >= 10 ? "danger" : "warning"}
              icon={AlertTriangle}
            />
            <KpiCard
              label="Alunos ativos"
              value={formatInt(data.kpis.alunos_ativos)}
              hint="Situação Ativo no cadastro do Sponte, hoje"
              detail={
                data.kpis.contratos_abertos_inativos > 0
                  ? `${formatInt(data.kpis.contratos_abertos_inativos)} inativos ainda com contrato aberto (fora da conta)`
                  : undefined
              }
              tone="primary"
              icon={GraduationCap}
            />
            <KpiCard
              label="Matrículas novas"
              value={formatInt(data.kpis.matriculas_novas)}
              hint="Primeiro contrato no período"
              tone="success"
              icon={UserPlus}
            />
            <KpiCard
              label="Rematrículas"
              value={formatInt(data.kpis.rematriculas)}
              hint="Renovações no período"
              tone="success"
              icon={RefreshCw}
            />
            <KpiCard
              label="Saídas"
              value={formatInt(data.kpis.saidas.total)}
              hint={`${formatInt(data.kpis.saidas.cancelados)} cancel. · ${formatInt(data.kpis.saidas.rescindidos)} resc. · ${formatInt(data.kpis.saidas.trancados)} tranc.`}
              tone={data.kpis.saidas.total > 0 ? "danger" : "neutral"}
              icon={UserMinus}
            />
          </section>

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <PanelCard
              title="Receita, despesas e saldo"
              description="Últimos 12 meses · saldo só das unidades com despesas completas no mês"
              bodyClassName="p-0"
            >
              <div className="h-[320px] w-full px-2 py-4">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={data.serie_mensal.map((m) => ({ ...m, rotulo: mesCurto(m.mes) }))}
                    margin={{ left: 8, right: 16 }}
                  >
                    <CartesianGrid
                      stroke="var(--color-border)"
                      strokeDasharray="3 3"
                      opacity={0.4}
                      vertical={false}
                    />
                    <XAxis
                      dataKey="rotulo"
                      stroke="var(--color-muted-foreground)"
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                    />
                    <YAxis
                      stroke="var(--color-muted-foreground)"
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                      width={64}
                      tickFormatter={(v) => eixoReais(v as number)}
                    />
                    <Tooltip
                      contentStyle={chartTooltipStyle}
                      labelStyle={chartTooltipLabelStyle}
                      itemStyle={chartTooltipItemStyle}
                      cursor={barTooltipCursor}
                      formatter={(v: number) => formatCurrency(v)}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar
                      dataKey="receita"
                      name="Receita"
                      fill="var(--color-chart-1)"
                      radius={[4, 4, 0, 0]}
                    />
                    <Bar
                      dataKey="despesas"
                      name="Despesas"
                      fill="var(--color-chart-3)"
                      radius={[4, 4, 0, 0]}
                    />
                    <Line
                      dataKey="saldo"
                      name="Saldo"
                      stroke="var(--color-chart-2)"
                      strokeWidth={2}
                      dot={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </PanelCard>

            <PanelCard
              title="Entradas e saídas de alunos"
              description="Matrículas novas, rematrículas e saídas por mês"
              bodyClassName="p-0"
            >
              <div className="h-[320px] w-full px-2 py-4">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={data.serie_mensal.map((m) => ({ ...m, rotulo: mesCurto(m.mes) }))}
                    margin={{ left: 0, right: 16 }}
                  >
                    <CartesianGrid
                      stroke="var(--color-border)"
                      strokeDasharray="3 3"
                      opacity={0.4}
                      vertical={false}
                    />
                    <XAxis
                      dataKey="rotulo"
                      stroke="var(--color-muted-foreground)"
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                    />
                    <YAxis
                      stroke="var(--color-muted-foreground)"
                      fontSize={11}
                      tickLine={false}
                      axisLine={false}
                      width={40}
                      allowDecimals={false}
                    />
                    <Tooltip
                      contentStyle={chartTooltipStyle}
                      labelStyle={chartTooltipLabelStyle}
                      itemStyle={chartTooltipItemStyle}
                      cursor={barTooltipCursor}
                    />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar
                      dataKey="matriculas_novas"
                      name="Novas"
                      stackId="entrada"
                      fill="var(--color-chart-2)"
                    />
                    <Bar
                      dataKey="rematriculas"
                      name="Rematrículas"
                      stackId="entrada"
                      fill="var(--color-chart-1)"
                      radius={[4, 4, 0, 0]}
                    />
                    <Bar
                      dataKey="saidas"
                      name="Saídas"
                      fill="var(--color-chart-4)"
                      radius={[4, 4, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </PanelCard>
          </div>

          <PanelCard
            title="Ranking das unidades"
            description={`${rotuloPeriodo} · clique no título da coluna para ordenar`}
            bodyClassName="p-0"
          >
            <div className="overflow-x-auto">
              <Table className="[&_td]:whitespace-nowrap">
                <TableHeader>
                  <TableRow className="border-border/60 hover:bg-transparent">
                    <TableHead className="sticky left-0 z-10 bg-surface text-[11px] uppercase text-muted-foreground">
                      Unidade
                    </TableHead>
                    <ColunaOrdem
                      label="Receita alunos"
                      chave="receita_alunos"
                      ordem={ordem}
                      onOrdem={setOrdem}
                    />
                    <ColunaOrdem
                      label="Despesas"
                      chave="despesas"
                      ordem={ordem}
                      onOrdem={setOrdem}
                    />
                    <ColunaOrdem label="Saldo" chave="saldo" ordem={ordem} onOrdem={setOrdem} />
                    <ColunaOrdem
                      label="Aberto ativos"
                      chave="vencido_aberto"
                      ordem={ordem}
                      onOrdem={setOrdem}
                    />
                    <ColunaOrdem
                      label="Aberto ex-alunos"
                      chave="vencido_ex_alunos"
                      ordem={ordem}
                      onOrdem={setOrdem}
                    />
                    <ColunaOrdem
                      label="Inadimpl."
                      chave="inadimplencia_pct"
                      ordem={ordem}
                      onOrdem={setOrdem}
                    />
                    <ColunaOrdem
                      label="Ativos"
                      chave="alunos_ativos"
                      ordem={ordem}
                      onOrdem={setOrdem}
                    />
                    <ColunaOrdem
                      label="Novas + rem."
                      chave="matriculas_novas"
                      ordem={ordem}
                      onOrdem={setOrdem}
                    />
                    <ColunaOrdem label="Saídas" chave="saidas" ordem={ordem} onOrdem={setOrdem} />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ranking.map((u) => {
                    const dinheiro = (v: number | null) =>
                      v == null
                        ? "—"
                        : u.no_consolidado
                          ? formatCurrency(v)
                          : `${formatInt(v)} ${u.moeda ?? ""}`.trim();
                    // Sem baixa no Sponte, receita e saldo sao parciais: tom apagado.
                    const parcial = !u.financeiro_em_dia;
                    return (
                      <TableRow key={u.codigo_cliente} className="border-border/40">
                        <TableCell className="sticky left-0 z-10 bg-surface font-medium text-foreground">
                          <div className="flex items-center gap-2">
                            {u.nome}
                            {!u.no_consolidado && (
                              <span className="whitespace-nowrap rounded bg-white/10 px-1.5 py-0.5 text-[10px] uppercase text-muted-foreground">
                                fora do total
                              </span>
                            )}
                            {u.ultimo_erro && (
                              <span
                                title={u.ultimo_erro}
                                className="whitespace-nowrap rounded bg-danger/15 px-1.5 py-0.5 text-[10px] uppercase text-danger"
                              >
                                erro no sync
                              </span>
                            )}
                            {u.fechada && (
                              <span
                                title="Sem dados no Sponte: os números ficam pelo histórico"
                                className="whitespace-nowrap rounded bg-white/10 px-1.5 py-0.5 text-[10px] uppercase text-muted-foreground"
                              >
                                sem dados
                              </span>
                            )}
                            {!u.fechada && !u.lanca_financeiro && u.ultimo_sync_ok_em && (
                              <span
                                title="Nenhuma mensalidade lançada no Sponte: só as matrículas"
                                className="whitespace-nowrap rounded bg-warning/15 px-1.5 py-0.5 text-[10px] uppercase text-warning"
                              >
                                não lança
                              </span>
                            )}
                            {!u.fechada &&
                              u.lanca_financeiro &&
                              !u.financeiro_em_dia &&
                              u.ultimo_sync_ok_em && (
                                <span
                                  title={motivoSemBaixa(u, data)}
                                  className="whitespace-nowrap rounded bg-warning/15 px-1.5 py-0.5 text-[10px] uppercase text-warning"
                                >
                                  sem baixa
                                </span>
                              )}
                          </div>
                        </TableCell>
                        <TableCell
                          className={cn(
                            "text-right tabular-nums",
                            parcial && "text-muted-foreground",
                          )}
                        >
                          {dinheiro(u.receita_alunos)}
                        </TableCell>
                        <TableCell
                          className="text-right tabular-nums text-muted-foreground"
                          title={
                            u.lanca_despesas ? undefined : "Não lançou despesa no Sponte no período"
                          }
                        >
                          {u.lanca_despesas ? dinheiro(u.despesas) : "—"}
                        </TableCell>
                        <TableCell
                          className={cn(
                            "text-right tabular-nums",
                            parcial || u.saldo == null || u.saldo === 0
                              ? "text-muted-foreground"
                              : u.saldo < 0
                                ? "text-danger"
                                : "text-success",
                          )}
                          title={
                            u.saldo == null
                              ? u.lanca_despesas
                                ? "Despesa lançada incompleta ou receita sem baixa: fora do saldo"
                                : "Sem despesa lançada: o saldo seria só a receita"
                              : undefined
                          }
                        >
                          {dinheiro(u.saldo)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {dinheiro(u.vencido_aberto)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-muted-foreground">
                          {dinheiro(u.vencido_ex_alunos)}
                        </TableCell>
                        <TableCell
                          className={cn(
                            "text-right tabular-nums",
                            (u.inadimplencia_pct ?? 0) >= 10 && "text-danger",
                          )}
                        >
                          {formatPercent(u.inadimplencia_pct)}
                        </TableCell>
                        <TableCell
                          className="text-right tabular-nums"
                          title={
                            u.ativos_pelo_cadastro
                              ? `Ativos no cadastro do Sponte. Com contrato vigente: ${formatInt(u.alunos_contrato_vigente)}${
                                  (u.contratos_abertos_inativos ?? 0) > 0
                                    ? ` (${formatInt(u.contratos_abertos_inativos)} já inativos)`
                                    : ""
                                }`
                              : "Pelo contrato vigente: o cadastro ainda não foi lido"
                          }
                        >
                          {formatInt(u.alunos_ativos)}
                          {(u.contratos_abertos_inativos ?? 0) > 0 && (
                            <span className="ml-1 text-[10px] text-warning">
                              +{formatInt(u.contratos_abertos_inativos)}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatInt(u.matriculas_novas)} + {formatInt(u.rematriculas)}
                        </TableCell>
                        <TableCell
                          className={cn("text-right tabular-nums", u.saidas > 0 && "text-danger")}
                        >
                          {formatInt(u.saidas)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {ranking.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={10} className="py-10 text-center text-muted-foreground">
                        Nenhuma unidade para este filtro.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
            {data.fora_do_consolidado.length > 0 && (
              <p className="border-t border-border/50 px-5 py-3 text-xs text-muted-foreground">
                Fora dos totais em reais (outra moeda ou país):{" "}
                {data.fora_do_consolidado.map((u) => u.nome).join(", ")}.
              </p>
            )}
          </PanelCard>

          <QuadroContas key={diasAtraso} data={data} faixaInicial={diasAtraso} />

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
            <PanelCard title="Receita por categoria" description={rotuloPeriodo}>
              <ListaBarras itens={data.receita_por_categoria} cor="bg-chart-1" />
            </PanelCard>
            <PanelCard title="Receita por forma de pagamento" description={rotuloPeriodo}>
              <ListaBarras itens={data.receita_por_forma} cor="bg-chart-2" />
            </PanelCard>
            <PanelCard title="Despesas por categoria" description={rotuloPeriodo}>
              <ListaBarras
                itens={data.despesas_por_categoria}
                cor="bg-chart-3"
                vazio="Nenhuma despesa paga lançada no Sponte neste período."
              />
            </PanelCard>
          </div>

          <ComoCalculamos data={data} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Contas a receber e a pagar (posicao de hoje)
// ---------------------------------------------------------------------------

/** Opcao do filtro -> faixas de atraso somadas. "a_vencer" = sem atraso. */
const FAIXAS_DO_FILTRO: Record<string, FaixaConta[]> = {
  a_vencer: ["a_vencer"],
  "1": ["ate_29", "de_30_59", "de_60_89", "de_90"],
  "30": ["de_30_59", "de_60_89", "de_90"],
  "60": ["de_60_89", "de_90"],
  "90": ["de_90"],
};
const ROTULO_FILTRO_CONTAS: Record<string, string> = {
  a_vencer: "Sem atraso (a vencer)",
  "1": "Atrasadas 1+ dia",
  "30": "Atrasadas 30+ dias",
  "60": "Atrasadas 60+ dias",
  "90": "Atrasadas 90+ dias",
};

function somaFaixas(c: ContasPorFaixa, faixas: FaixaConta[]) {
  return faixas.reduce(
    (s, f) => ({ valor: s.valor + c[f].valor, parcelas: s.parcelas + c[f].parcelas }),
    { valor: 0, parcelas: 0 },
  );
}

function QuadroContas({ data, faixaInicial }: { data: ResumoSponte; faixaInicial: string }) {
  const [filtro, setFiltro] = useState(faixaInicial in FAIXAS_DO_FILTRO ? faixaInicial : "30");
  const faixas = FAIXAS_DO_FILTRO[filtro];
  const linhas = data.ranking
    .filter((u) => u.no_consolidado)
    .map((u) => ({
      u,
      receber: somaFaixas(u.contas.receber, faixas),
      pagar: somaFaixas(u.contas.pagar, faixas),
      // Sem baixa no Sponte, o "a receber" ja foi recebido por fora.
      receberConfiavel: u.financeiro_em_dia,
    }))
    .filter((l) => l.receber.valor > 0 || l.pagar.valor > 0)
    // Quem da baixa primeiro; o a receber de quem nao da (riscado) vai para o fim.
    .sort(
      (a, b) =>
        Number(b.receberConfiavel) - Number(a.receberConfiavel) ||
        b.receber.valor - a.receber.valor ||
        b.pagar.valor - a.pagar.valor,
    );
  const totalReceber = somaFaixas(data.kpis.contas.receber, faixas);
  const totalPagar = somaFaixas(data.kpis.contas.pagar, faixas);
  const atrasadas = filtro !== "a_vencer";

  return (
    <PanelCard
      title="Contas a receber e a pagar"
      description="Posição de hoje, não depende do mês escolhido · valor em aberto no Sponte"
      bodyClassName="p-0"
      action={
        <Select value={filtro} onValueChange={setFiltro}>
          <SelectTrigger className="h-8 w-[190px]" aria-label="Situação das contas">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(ROTULO_FILTRO_CONTAS).map(([v, rotulo]) => (
              <SelectItem key={v} value={v}>
                {rotulo}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    >
      <div className="grid grid-cols-2 gap-px border-b border-border/50 bg-border/40 md:grid-cols-2">
        <div className="bg-surface px-5 py-3">
          <p className="text-[11px] uppercase text-muted-foreground">
            A receber · {ROTULO_FILTRO_CONTAS[filtro].toLowerCase()}
          </p>
          <p className={cn("text-xl font-semibold tabular-nums", atrasadas && "text-danger")}>
            {formatCurrency(totalReceber.valor)}
          </p>
          <p className="text-xs text-muted-foreground">
            {formatInt(totalReceber.parcelas)} parcelas
          </p>
        </div>
        <div className="bg-surface px-5 py-3">
          <p className="text-[11px] uppercase text-muted-foreground">
            A pagar · {ROTULO_FILTRO_CONTAS[filtro].toLowerCase()}
          </p>
          <p className={cn("text-xl font-semibold tabular-nums", atrasadas && "text-warning")}>
            {formatCurrency(totalPagar.valor)}
          </p>
          <p className="text-xs text-muted-foreground">{formatInt(totalPagar.parcelas)} parcelas</p>
        </div>
      </div>
      <div className="overflow-x-auto">
        <Table className="[&_td]:whitespace-nowrap">
          <TableHeader>
            <TableRow className="border-border/60 hover:bg-transparent">
              <TableHead className="text-[11px] uppercase text-muted-foreground">Unidade</TableHead>
              <TableHead className="text-right text-[11px] uppercase text-muted-foreground">
                A receber
              </TableHead>
              <TableHead className="text-right text-[11px] uppercase text-muted-foreground">
                Parcelas
              </TableHead>
              <TableHead className="text-right text-[11px] uppercase text-muted-foreground">
                A pagar
              </TableHead>
              <TableHead className="text-right text-[11px] uppercase text-muted-foreground">
                Parcelas
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {linhas.map(({ u, receber, pagar, receberConfiavel }) => (
              <TableRow key={u.codigo_cliente} className="border-border/40">
                <TableCell className="font-medium text-foreground">
                  <div className="flex items-center gap-2">
                    {u.nome}
                    {!receberConfiavel && receber.valor > 0 && (
                      <span
                        title="A unidade não dá baixa no Sponte: o valor a receber inclui o que já foi pago por fora. Fica fora do total."
                        className="whitespace-nowrap rounded bg-warning/15 px-1.5 py-0.5 text-[10px] uppercase text-warning"
                      >
                        sem baixa
                      </span>
                    )}
                  </div>
                </TableCell>
                <TableCell
                  className={cn(
                    "text-right tabular-nums",
                    !receberConfiavel && "text-muted-foreground line-through decoration-warning/60",
                  )}
                >
                  {receber.valor > 0 ? formatCurrency(receber.valor) : "—"}
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {receber.parcelas > 0 ? formatInt(receber.parcelas) : "—"}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {pagar.valor > 0 ? formatCurrency(pagar.valor) : "—"}
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {pagar.parcelas > 0 ? formatInt(pagar.parcelas) : "—"}
                </TableCell>
              </TableRow>
            ))}
            {linhas.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                  Nenhuma conta em aberto nesta faixa.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
      <p className="border-t border-border/50 px-5 py-3 text-xs text-muted-foreground">
        A receber inclui alunos e ex-alunos. A pagar só aparece para quem lança as contas no Sponte;
        conta paga e não baixada lá aparece como atrasada.
        {data.kpis.contas.receber_fora_do_total.length > 0 &&
          ` Fora do total a receber (não dão baixa): ${data.kpis.contas.receber_fora_do_total.join(", ")}.`}
      </p>
    </PanelCard>
  );
}

// ---------------------------------------------------------------------------
// Como os numeros sao calculados
// ---------------------------------------------------------------------------

function ComoCalculamos({ data }: { data: ResumoSponte }) {
  const regras: Array<[string, string]> = [
    [
      "Receita",
      "Soma do valor pago das parcelas com data de pagamento no período (até hoje), fora as canceladas. Parcela ligada a aluno é receita de alunos; o resto, outras receitas. Capital de giro, empréstimo, aporte e ajuste de caixa ficam fora da receita.",
    ],
    [
      "Despesas",
      "Soma do valor pago das contas a pagar no período. Só algumas unidades lançam as despesas no Sponte.",
    ],
    [
      "Saldo",
      `Receita menos despesas, só das unidades que dão baixa no Sponte e lançam despesas de pelo menos ${data.kpis.despesa_minima_pct}% da receita. Nas outras o saldo seria quase toda a receita.`,
    ],
    [
      "Inadimplência",
      "Foto de hoje: valor em aberto de alunos ativos com parcela vencida há pelo menos o número de dias escolhido, dividido por tudo o que venceu até esse corte para esses alunos. Unidades que não dão baixa ficam fora. Dívida de ex-alunos aparece separada.",
    ],
    [
      "Alunos ativos",
      "Alunos com a situação Ativo no cadastro do Sponte hoje, o mesmo número que a escola vê lá. Aluno inativo com contrato ainda vigente não conta e aparece no aviso para a escola encerrar o contrato.",
    ],
    [
      "Matrículas e rematrículas",
      "Contratos com data de matrícula no período, separados pelo tipo do contrato no Sponte (matrícula ou rematrícula). Pré-matrícula não conta. Um contrato com dois cursos conta uma vez.",
    ],
    [
      "Saídas",
      "Contratos rescindidos, cancelados ou trancados com data de encerramento no período. Contrato que terminou no prazo normal não é saída.",
    ],
    [
      "Contas a receber e a pagar",
      'Valor em aberto hoje (não pago, não cancelado, não renegociado), separado por quanto tempo está vencido. "Sem atraso" são as contas que ainda vão vencer.',
    ],
    [
      "Atualização",
      "O CIP lê o Sponte de cada unidade a cada 6 horas e guarda uma cópia; a tela calcula em cima dessa cópia. Só leitura: nada é alterado no Sponte.",
    ],
  ];
  return (
    <details className="group rounded-2xl border border-border/60 bg-surface px-5 py-4 text-sm">
      <summary className="flex cursor-pointer list-none items-center justify-between font-medium text-foreground [&::-webkit-details-marker]:hidden">
        Como os números são calculados
        <ChevronDown className="h-4 w-4 text-primary transition-transform group-open:rotate-180" />
      </summary>
      <dl className="mt-4 grid gap-x-8 gap-y-3 border-t border-border/50 pt-4 md:grid-cols-2">
        {regras.map(([titulo, texto]) => (
          <div key={titulo}>
            <dt className="font-medium text-foreground">{titulo}</dt>
            <dd className="mt-0.5 text-muted-foreground">{texto}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** Por que a unidade ficou fora da inadimplencia, em uma frase curta. */
function motivoSemBaixa(
  u: { ultimo_pagamento: string | null; taxa_baixa_pct: number | null },
  data: Pick<ResumoSponte, "hoje" | "dias_sem_baixa" | "taxa_baixa_minima">,
): string {
  if (!u.ultimo_pagamento) return "nenhuma baixa registrada";
  const limite = new Date(`${data.hoje}T12:00:00`);
  limite.setDate(limite.getDate() - data.dias_sem_baixa);
  if (new Date(`${u.ultimo_pagamento}T12:00:00`) < limite) {
    return `última baixa em ${formatDate(u.ultimo_pagamento)}`;
  }
  return `só ${formatPercent(u.taxa_baixa_pct)} das parcelas recentes quitadas`;
}

/**
 * Uma linha com o estado da leitura e a contagem de problemas; o detalhe
 * (quais unidades e por que) fica recolhido para nao empurrar os numeros
 * para baixo, principalmente no celular.
 */
function AvisosDados({ data }: { data: ResumoSponte }) {
  const {
    sync,
    sem_acesso: semAcesso,
    sem_baixa_recente: semBaixa,
    fechadas,
    sem_lancamento: semLancamento,
    fora_do_sponte: foraDoSponte,
    contratos_abertos: contratosAbertos,
  } = data;
  const temDetalhe =
    semAcesso.length > 0 ||
    semBaixa.length > 0 ||
    fechadas.length > 0 ||
    semLancamento.length > 0 ||
    foraDoSponte.length > 0 ||
    contratosAbertos.length > 0;
  const atencao = sync.unidades_com_erro > 0 || sync.unidades_sem_sync > 0;

  // Sem acesso e "fechadas" aparecem juntas como "sem dados": nao da para
  // saber pelo Sponte se a unidade fechou, so que nao ha dado dela.
  const semDados = semAcesso.length + fechadas.length;

  const resumo = (
    <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span className="flex items-center gap-1.5">
        <RefreshCw className="h-3.5 w-3.5 text-primary" />
        Sponte atualizado em {formatDateTime(sync.ultimo_ciclo_em)}
      </span>
      <span>{formatInt(sync.unidades)} unidades lidas</span>
      {sync.unidades_com_erro > 0 && (
        <span className="text-warning">
          {formatInt(sync.unidades_com_erro)} falharam na última leitura
        </span>
      )}
      {sync.unidades_sem_sync > 0 && (
        <span className="text-warning">
          {formatInt(sync.unidades_sem_sync)} aguardando a primeira leitura
        </span>
      )}
      {semDados > 0 && (
        <span className="flex items-center gap-1 text-warning">
          <AlertTriangle className="h-3.5 w-3.5" />
          {formatInt(semDados)} sem dados no Sponte
        </span>
      )}
      {semLancamento.length > 0 && (
        <span className="flex items-center gap-1 text-warning">
          <AlertTriangle className="h-3.5 w-3.5" />
          {formatInt(semLancamento.length)} não lançam o financeiro
        </span>
      )}
      {semBaixa.length > 0 && (
        <span className="flex items-center gap-1 text-warning">
          <AlertTriangle className="h-3.5 w-3.5" />
          {formatInt(semBaixa.length)} dão baixa fora do Sponte
        </span>
      )}
      {foraDoSponte.length > 0 && <span>{formatInt(foraDoSponte.length)} fora do Sponte</span>}
    </span>
  );

  const caixa = cn(
    "rounded-lg border px-4 py-2.5 text-xs text-muted-foreground",
    atencao ? "border-warning/40 bg-warning/10" : "border-border/50 bg-surface",
  );

  if (!temDetalhe) return <div className={caixa}>{resumo}</div>;

  return (
    <details className={cn(caixa, "group")}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 [&::-webkit-details-marker]:hidden">
        {resumo}
        <span className="flex shrink-0 items-center gap-1 text-primary">
          <span className="group-open:hidden">Ver detalhes</span>
          <span className="hidden group-open:inline">Ocultar</span>
          <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
        </span>
      </summary>
      <div className="mt-3 grid gap-4 border-t border-border/50 pt-3 md:grid-cols-2">
        {semDados > 0 && (
          <div>
            <p className="font-medium text-foreground">Sem dados no Sponte · fora dos números</p>
            <ul className="mt-1.5 space-y-1">
              {semAcesso.map((u) => (
                <li key={u.codigo_cliente} className="text-foreground">
                  {u.nome}
                </li>
              ))}
              {fechadas.map((u) => (
                <li key={u.codigo_cliente}>
                  <span className="text-foreground">{u.nome}</span>
                  {u.com_historico && " — só o histórico antigo, no ranking"}
                </li>
              ))}
            </ul>
          </div>
        )}
        {semBaixa.length > 0 && (
          <div>
            <p className="font-medium text-foreground">
              Dão baixa dos pagamentos fora do Sponte · receita menor que a real, sem inadimplência
            </p>
            <ul className="mt-1.5 space-y-1">
              {semBaixa.map((u) => (
                <li key={u.codigo_cliente}>
                  <span className="text-foreground">{u.nome}</span> — {motivoSemBaixa(u, data)}
                </li>
              ))}
            </ul>
          </div>
        )}
        {semLancamento.length > 0 && (
          <div>
            <p className="font-medium text-foreground">
              Não lançam mensalidades no Sponte · receita e inadimplência zeradas
            </p>
            <ul className="mt-1.5 space-y-1">
              {semLancamento.map((u) => (
                <li key={u.codigo_cliente}>
                  <span className="text-foreground">{u.nome}</span> — nenhuma parcela a receber,{" "}
                  {formatInt(u.alunos_ativos)} alunos ativos
                </li>
              ))}
            </ul>
          </div>
        )}
        {contratosAbertos.length > 0 && (
          <div>
            <p className="font-medium text-foreground">
              Alunos inativos com contrato ainda vigente · encerrar no Sponte
            </p>
            <ul className="mt-1.5 space-y-1">
              {contratosAbertos.map((u) => (
                <li key={u.codigo_cliente}>
                  <span className="text-foreground">{u.nome}</span> — {formatInt(u.alunos)}{" "}
                  {u.alunos === 1 ? "aluno" : "alunos"}
                </li>
              ))}
            </ul>
          </div>
        )}
        {foraDoSponte.length > 0 && (
          <div>
            <p className="font-medium text-foreground">
              Em operação, mas fora do Sponte · sem dados no BI
            </p>
            <ul className="mt-1.5 space-y-1">
              {foraDoSponte.map((u) => (
                <li key={u.nome}>
                  <span className="text-foreground">{u.nome}</span>
                  {u.observacao ? ` — ${u.observacao}` : ""}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}

function ColunaOrdem({
  label,
  chave,
  ordem,
  onOrdem,
}: {
  label: string;
  chave: Ordem;
  ordem: Ordem;
  onOrdem: (o: Ordem) => void;
}) {
  const ativa = ordem === chave;
  return (
    <TableHead className="text-right text-[11px] uppercase text-muted-foreground">
      <button
        type="button"
        onClick={() => onOrdem(chave)}
        className={cn(
          "inline-flex items-center gap-1 uppercase hover:text-foreground",
          ativa && "text-primary",
        )}
        aria-pressed={ativa}
      >
        {label}
        <ArrowDownUp className="h-3 w-3" />
      </button>
    </TableHead>
  );
}

function ListaBarras({
  itens,
  cor,
  vazio = "Sem lançamentos no período.",
}: {
  itens: Fatia[];
  cor: string;
  vazio?: string;
}) {
  const total = itens.reduce((s, i) => s + i.valor, 0);
  const maior = itens[0]?.valor ?? 0;
  if (itens.length === 0)
    return <p className="py-6 text-center text-sm text-muted-foreground">{vazio}</p>;
  return (
    <ul className="space-y-3">
      {itens.slice(0, 8).map((i) => (
        <li key={i.nome}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="truncate text-foreground" title={i.nome}>
              {i.nome}
            </span>
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {formatCurrency(i.valor)} ·{" "}
              {formatPercent(total > 0 ? (i.valor / total) * 100 : null)}
            </span>
          </div>
          <div className="mt-1.5 h-1.5 rounded-full bg-white/5">
            <div
              className={cn("h-1.5 rounded-full", cor)}
              style={{ width: `${maior > 0 ? (i.valor / maior) * 100 : 0}%` }}
            />
          </div>
        </li>
      ))}
      {itens.length > 8 && (
        <li className="text-xs text-muted-foreground">
          + {itens.length - 8} outras ·{" "}
          {formatCurrency(itens.slice(8).reduce((s, i) => s + i.valor, 0))}
        </li>
      )}
    </ul>
  );
}
