/**
 * Unidades que estao em operacao e pagam royalties, mas nao usam o Sponte:
 * nao existem na tabela de credenciais e o BI nao tem dado nenhum delas.
 * Aparecem so no aviso, para ninguem achar que sumiram. Levantado com o
 * financeiro em nov/2026 (titulos de royalties no Sankhya).
 */
export const UNIDADES_FORA_DO_SPONTE: Array<{ nome: string; observacao?: string }> = [
  { nome: "Palotina" },
  { nome: "Dourados" },
  { nome: "Brasília Águas Claras" },
  { nome: "São José dos Campos" },
  { nome: "Joinville", observacao: "operação a confirmar" },
];
