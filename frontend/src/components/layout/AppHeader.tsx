import { useRouterState } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";

import { SidebarTrigger } from "@/components/ui/sidebar";

const TITLES: Record<string, { section: string; page: string }> = {
  "/": { section: "Dashboard", page: "Resumo executivo" },
  "/dre": { section: "Dashboard", page: "DRE por Projeto" },
  "/qualidade": { section: "Dashboard", page: "Rateio por projeto" },
  "/estoque": { section: "Dashboard", page: "Estoque" },
  "/comercial": { section: "Comercial", page: "Vendas por vendedor" },
  "/produtos": { section: "Produtos", page: "Curva ABC e ranking" },
  "/sponte": { section: "My Robot", page: "Desempenho das unidades" },
  "/via-certa": { section: "Via Certa", page: "Alunos ativos" },
};

export function AppHeader() {
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  const meta = TITLES[pathname] ?? TITLES["/"];

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border/40 bg-background/80 px-4 backdrop-blur-xl lg:px-6">
      <SidebarTrigger className="text-muted-foreground hover:text-foreground" />

      <nav className="flex items-center gap-1.5 text-sm">
        <span className="text-muted-foreground">{meta.section}</span>
        <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/60" />
        <span className="font-medium text-foreground">{meta.page}</span>
      </nav>
    </header>
  );
}
