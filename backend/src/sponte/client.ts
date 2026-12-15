import { XMLParser } from "fast-xml-parser";
import { config } from "../config.js";

/**
 * Cliente SOAP do Sponte (WSAPIEdu).
 *
 * So fala com os metodos de LEITURA listados em METODOS. A API mistura
 * leitura e escrita com nomes parecidos, e alguns "Get" tem efeito colateral
 * (GetBoletos pode gerar boleto e mandar e-mail ao aluno), entao qualquer
 * metodo fora da lista e recusado antes de sair da maquina.
 *
 * Erros chegam com HTTP 200: a resposta traz um unico item cujo
 * RetornoOperacao e "NN - mensagem". 1 = sucesso, 43 = nenhum registro
 * (vira lista vazia), 57 = limite de requisicoes (tenta de novo).
 */

const NAMESPACE = "http://api.sponteeducacional.net.br/";

/** Metodo -> parametros alem de nCodigoCliente e sToken, na ordem do WSDL. */
const METODOS = {
  GetParcelas: ["sParametrosBusca"],
  GetParcelasPagar: ["sParametrosBusca"],
  GetMatriculas: ["sParametrosBusca"],
  // Cadastro do aluno. Traz CPF, endereco e senha do portal: o sync so usa o
  // AlunoID e descarta o resto antes de gravar.
  GetAlunos: ["sParametrosBusca"],
  GetCategoriasDespesas: [],
  GetFormasCobrancas: [],
  GetSituacoesAlunos: [],
} as const;

export type MetodoSponte = keyof typeof METODOS;

export type CredencialSponte = { codigoCliente: number; token: string };

export class SponteError extends Error {
  constructor(
    readonly codigo: number | null,
    message: string,
    readonly retentavel = false,
  ) {
    super(message);
    this.name = "SponteError";
  }
}

/**
 * Codigos que travam a unidade inteira: nao adianta tentar outro metodo.
 * 23/24/25 = credencial (sem token, cliente nao encontrado, token invalido).
 * 123 = "Existem restricoes na utilizacao do sistema" (conta bloqueada no
 * Sponte); nao esta na lista publica, apareceu em Campo Grande em nov/2026.
 */
export const CODIGOS_CREDENCIAL = new Set([23, 24, 25, 123]);

const parser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
});

function escapar(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function montarEnvelope(
  metodo: MetodoSponte,
  cred: CredencialSponte,
  args: Record<string, string>,
): string {
  const extras = METODOS[metodo]
    .map((nome) => `<${nome}>${escapar(args[nome] ?? "")}</${nome}>`)
    .join("");
  return (
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ` +
    `xmlns:xsd="http://www.w3.org/2001/XMLSchema" ` +
    `xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
    `<soap:Body><${metodo} xmlns="${NAMESPACE}">` +
    `<nCodigoCliente>${cred.codigoCliente}</nCodigoCliente>` +
    `<sToken>${escapar(cred.token)}</sToken>` +
    extras +
    `</${metodo}></soap:Body></soap:Envelope>`
  );
}

function comoLista<T>(v: T | T[] | undefined | null | ""): T[] {
  if (v === undefined || v === null || v === "") return [];
  return Array.isArray(v) ? v : [v];
}

export type RespostaSponte = {
  itens: Record<string, unknown>[];
  /** RetornoOperacao do primeiro item, como veio ("1 - Operacao ..."). */
  retorno: string | null;
};

/** "23 - Cliente nao possui token..." -> { codigo: 23, mensagem }. */
export function lerRetorno(retorno: unknown): { codigo: number | null; mensagem: string } | null {
  if (typeof retorno !== "string" || retorno.trim() === "") return null;
  const m = /^\s*(\d+)\s*-\s*(.*)$/s.exec(retorno);
  if (!m) return { codigo: null, mensagem: retorno.trim() };
  return { codigo: Number(m[1]), mensagem: m[2].trim() };
}

/**
 * Le o XML de resposta. Exportada para teste: e aqui que mora a regra de
 * "item unico com codigo de erro".
 */
export function interpretarResposta(metodo: MetodoSponte, xml: string): RespostaSponte {
  const doc = parser.parse(xml) as Record<string, any>;
  const body = doc?.Envelope?.Body;
  if (!body) throw new SponteError(null, `${metodo}: resposta sem SOAP Body`);
  if (body.Fault) {
    const motivo = body.Fault.faultstring ?? JSON.stringify(body.Fault).slice(0, 300);
    throw new SponteError(null, `${metodo}: SOAP Fault: ${motivo}`);
  }
  const result = body[`${metodo}Response`]?.[`${metodo}Result`];
  if (result === undefined || result === null || result === "") return { itens: [], retorno: null };

  // O Result tem um unico filho (wsParcela, wsMatricula...) que se repete.
  const chaves = Object.keys(result);
  const itens = chaves.length === 0 ? [] : comoLista(result[chaves[0]]) as Record<string, unknown>[];

  const primeiro = itens[0];
  const retornoBruto = primeiro?.RetornoOperacao ?? primeiro?.OperacaoRealizada ?? null;
  const retorno = lerRetorno(retornoBruto);

  if (retorno && retorno.codigo !== null && retorno.codigo !== 1) {
    if (retorno.codigo === 43) return { itens: [], retorno: String(retornoBruto) };
    if (itens.length === 1) {
      throw new SponteError(
        retorno.codigo,
        `${metodo}: Sponte ${retorno.codigo} - ${retorno.mensagem}`,
        retorno.codigo === 57,
      );
    }
  }
  return { itens, retorno: typeof retornoBruto === "string" ? retornoBruto : null };
}

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function chamarSponte(
  metodo: MetodoSponte,
  cred: CredencialSponte,
  args: Record<string, string> = {},
): Promise<RespostaSponte> {
  if (!Object.prototype.hasOwnProperty.call(METODOS, metodo)) {
    throw new SponteError(null, `Metodo Sponte nao permitido: ${String(metodo)}`);
  }
  const envelope = montarEnvelope(metodo, cred, args);
  const esperas = [2_000, 6_000, 15_000];

  for (let tentativa = 0; ; tentativa++) {
    try {
      const resp = await fetch(config.SPONTE_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "text/xml; charset=utf-8",
          SOAPAction: `"${NAMESPACE}${metodo}"`,
        },
        body: envelope,
        signal: AbortSignal.timeout(180_000),
      });
      const xml = await resp.text();
      if (resp.status >= 500 && !xml.includes("Envelope")) {
        throw new SponteError(null, `${metodo}: HTTP ${resp.status}`, true);
      }
      return interpretarResposta(metodo, xml);
    } catch (err) {
      const retentavel =
        err instanceof SponteError ? err.retentavel : true; // rede/timeout
      if (!retentavel || tentativa >= esperas.length) throw err;
      await espera(esperas[tentativa]);
    }
  }
}
