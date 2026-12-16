/**
 * Perfis de acesso por conta.
 *
 * "executive" ve o painel inteiro. "unidades" ve so a aba Unidades My Robot
 * (dados do Sponte): o servidor recusa qualquer outra rota da API para essa
 * conta, entao esconder o menu no navegador nao e a unica barreira.
 *
 * A conta em si (e-mail e senha inicial) nasce de USUARIOS_INICIAIS; aqui
 * fica so qual perfil ela recebe. O e-mail nao e segredo.
 */
export type Perfil = "executive" | "unidades";

const CONTAS_SO_UNIDADES = new Set(["samantha@cip.com"]);

/** Rotas da API (relativas a /api) que o perfil "unidades" pode chamar. */
const ROTAS_PERFIL_UNIDADES = ["/sponte/", "/auth/session", "/auth/trocar-senha"];

export function perfilDaConta(email: string): Perfil {
  return CONTAS_SO_UNIDADES.has(email.trim().toLowerCase()) ? "unidades" : "executive";
}

export function rotaPermitida(role: string, path: string): boolean {
  if (role !== "unidades") return true;
  return ROTAS_PERFIL_UNIDADES.some((rota) =>
    rota.endsWith("/") ? path.startsWith(rota) : path === rota,
  );
}
