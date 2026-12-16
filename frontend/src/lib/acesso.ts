/**
 * Areas que ficam escondidas para contas especificas. Nao e uma barreira de
 * seguranca: e o painel deixando de mostrar o que aquela conta nao usa. Quem
 * nao esta na lista continua vendo tudo.
 */
const SEM_VIA_CERTA = new Set(["admin@grupomkr.com.br"]);

function normalizar(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

/**
 * Perfil "unidades": a conta so ve a aba Unidades My Robot. Aqui so esconde
 * o resto da tela; quem barra de verdade e o servidor (backend/src/acesso.ts).
 */
export const ROTA_PERFIL_UNIDADES = "/sponte";

export function soUnidades(user: { role?: string } | null | undefined): boolean {
  return user?.role === "unidades";
}

/** Falso apenas para as contas listadas acima. */
export function podeVerViaCerta(email: string | null | undefined): boolean {
  return !SEM_VIA_CERTA.has(normalizar(email));
}
