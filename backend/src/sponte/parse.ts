/**
 * Conversores dos campos do Sponte.
 *
 * A API devolve quase tudo como texto: datas em Dia/Mes/Ano (as vezes com
 * hora) e valores com virgula decimal. Estes helpers sao a unica porta de
 * entrada desses formatos no snapshot.
 */

/** "25/10/2026" ou "25/10/2026 14:03:00" -> "2026-10-25". Vazio ou 1900 -> null. */
export function dataBR(valor: unknown): string | null {
  if (typeof valor !== "string") return null;
  const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(valor);
  if (m) {
    const [, d, mes, ano] = m;
    if (Number(ano) <= 1900) return null;
    return `${ano}-${mes.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  const iso = /^\s*(\d{4})-(\d{2})-(\d{2})/.exec(valor);
  if (iso && Number(iso[1]) > 1900) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  return null;
}

/** "1.234,56" | "1234,56" | "1234.56" | 1234.56 -> 1234.56. Invalido -> 0. */
export function valor(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v !== "string") return 0;
  let s = v.trim().replace(/^R\$\s*/, "");
  if (s === "") return 0;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

export function inteiro(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(typeof v === "string" ? v.trim() : v);
  return Number.isInteger(n) ? n : null;
}

export function texto(v: unknown): string | null {
  if (typeof v !== "string") return v === null || v === undefined ? null : String(v);
  const s = v.trim();
  return s === "" ? null : s;
}

/**
 * Campos pessoais ou secretos que nunca vao para o raw_json: o Sponte devolve
 * a senha do portal do aluno e dados de contato que o BI nao usa.
 */
const CAMPOS_SENSIVEIS = new Set([
  "SenhaPortal",
  "LoginPortal",
  "CPF",
  "CPFCNPJ",
  "RG",
  "DataNascimento",
  "Endereco",
  "NumeroEndereco",
  "ComplementoEndereco",
  "CEP",
  "Telefone",
  "Celular",
  "Email",
  "EmailPrincipal",
]);

export function semDadosSensiveis<T>(obj: T): T {
  if (Array.isArray(obj)) return obj.map((item) => semDadosSensiveis(item)) as T;
  if (obj && typeof obj === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (CAMPOS_SENSIVEIS.has(k)) continue;
      out[k] = semDadosSensiveis(v);
    }
    return out as T;
  }
  return obj;
}

/** "AAAA-MM-DD" -> "AAAA/MM/DD", formato que o sParametrosBusca aceita. */
export function dataParametro(iso: string): string {
  return iso.replace(/-/g, "/");
}

/** Filtro de periodo do Sponte: "Campo=2026/01/01 e 2026/03/31". */
export function periodo(campo: string, inicio: string, fim: string): string {
  return `${campo}=${dataParametro(inicio)} e ${dataParametro(fim)}`;
}
