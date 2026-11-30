import type { ReactNode } from "react";
import { useRouterState } from "@tanstack/react-router";

import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { AppHeader } from "./AppHeader";
import { AppSidebar } from "./AppSidebar";
import { GlobalFilters } from "./GlobalFilters";
import { useSnapshotAt } from "@/lib/snapshot-context";

/**
 * Telas com filtros proprios, onde Empresa/Projeto/Periodo do Sankhya nao
 * se aplicam: a barra global some para nao sugerir um filtro que nao filtra.
 */
const SEM_FILTROS_GLOBAIS = ["/sponte"];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  const comFiltrosGlobais = !SEM_FILTROS_GLOBAIS.some((rota) => pathname.startsWith(rota));
  const snapshotAt = useSnapshotAt();
  const snapshotLabel = snapshotAt
    ? new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(
        new Date(snapshotAt),
      )
    : "aguardando sincronizacao";

  return (
    <SidebarProvider>
      <div className="flex min-h-screen w-full bg-transparent text-foreground">
        <AppSidebar />
        <SidebarInset className="flex min-h-screen flex-col bg-transparent">
          <AppHeader />
          {comFiltrosGlobais && (
            <div className="overflow-x-auto border-b border-border/40 px-4 py-2 lg:px-6">
              <div className="min-w-max">
                <GlobalFilters />
              </div>
            </div>
          )}
          <main className="flex-1 px-4 py-5 lg:px-6 lg:py-6">{children}</main>
          {/* O rodape fala do snapshot do Sankhya; telas com fonte propria
              (Sponte) mostram a propria data de atualizacao no topo. */}
          {comFiltrosGlobais && (
            <footer className="border-t border-border/40 px-4 py-3 text-[11px] text-muted-foreground lg:px-6">
              {`Dados atualizados em: ${snapshotLabel} · Snapshot Sankhya`}
            </footer>
          )}
        </SidebarInset>
      </div>
    </SidebarProvider>
  );
}
