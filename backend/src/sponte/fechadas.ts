/**
 * Unidades que fecharam, pelo codigo de cliente do Sponte (nao e segredo: o
 * token fica so na variavel do Railway). Confirmado com a rede em nov/2026.
 *
 * Fechada continua no BI para manter o historico: aparece com a marca
 * "fechada" e sai dos avisos de "sem acesso" e "da baixa fora do Sponte".
 * Alphaville (488157 e 489077) esta sendo repassada ou fechando: entra aqui
 * quando fechar de vez.
 */
export const UNIDADES_FECHADAS = new Map<number, string>([
  [413382, "Canoas"],
  [413668, "Gurupi"],
  [488798, "Santo André"],
  [489419, "Niterói"],
  [489435, "Barra da Tijuca"],
]);

export function unidadeFechada(codigoCliente: number): boolean {
  return UNIDADES_FECHADAS.has(codigoCliente);
}
