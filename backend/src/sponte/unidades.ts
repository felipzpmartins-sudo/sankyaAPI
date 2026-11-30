import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import mysql from "mysql2/promise";
import { config } from "../config.js";
import { getDb } from "../db/connection.js";
import type { CredencialSponte } from "./client.js";

/**
 * Unidades do Sponte, lidas da tabela `units` do MySQL do MyRobot (direto,
 * ou de uma exportacao dela: CSV local ou JSON numa variavel de ambiente).
 *
 * Cada linha com nCodigoClienteSponte e sTokenSponte preenchidos e uma
 * unidade que o BI le. O token so vive em memoria durante o ciclo: o SQLite
 * guarda nome, CNPJ e moeda, nunca a credencial.
 */

export type UnidadeSponte = CredencialSponte & {
  idunits: number | null;
  nome: string;
  empresa: string | null;
  cnpj: string | null;
  idcountry: number | null;
  moeda: string | null;
};

export type LinhaUnits = {
  idunits: number | null;
  description: string | null;
  unityname: string | null;
  sEmpresa: string | null;
  cnpj: string | null;
  idcountry: number | null;
  nCodigoClienteSponte: string | number | null;
  sTokenSponte: string | null;
};

/** idcountry 1 = Brasil. Outro pais fica fora do consolidado em reais. */
export function moedaDoPais(idcountry: number | null): string | null {
  return idcountry === 1 ? "BRL" : null;
}

function limpo(v: string | null | undefined): string | null {
  const s = (v ?? "").trim();
  return s === "" || s.toUpperCase() === "NULL" ? null : s;
}

/** Converte as linhas do MySQL, descartando as sem credencial e duplicadas. */
export function montarUnidades(linhas: LinhaUnits[]): UnidadeSponte[] {
  const porCodigo = new Map<number, UnidadeSponte>();
  for (const l of linhas) {
    const codigo = Number(limpo(String(l.nCodigoClienteSponte ?? "")));
    const token = limpo(l.sTokenSponte);
    if (!Number.isInteger(codigo) || codigo <= 0 || !token) continue;
    if (porCodigo.has(codigo)) continue;
    const nome =
      limpo(l.description) ?? limpo(l.unityname) ?? limpo(l.sEmpresa) ?? `Unidade ${codigo}`;
    porCodigo.set(codigo, {
      codigoCliente: codigo,
      token,
      idunits: l.idunits ?? null,
      nome,
      empresa: limpo(l.sEmpresa),
      cnpj: limpo(l.cnpj)?.replace(/\D/g, "") || null,
      idcountry: l.idcountry ?? null,
      moeda: moedaDoPais(l.idcountry ?? null),
    });
  }
  return [...porCodigo.values()].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
}

/**
 * CSV exportado do MySQL Workbench (separador `,` ou `;`, texto entre aspas
 * opcional, aspas dobradas dentro do texto). A primeira linha traz os nomes
 * das colunas da tabela `units`.
 */
export function lerCsvUnidades(conteudo: string): LinhaUnits[] {
  const texto = conteudo.replace(/^﻿/, "");
  const primeiraLinha = texto.split(/\r?\n/, 1)[0] ?? "";
  const sep = (primeiraLinha.match(/;/g)?.length ?? 0) > (primeiraLinha.match(/,/g)?.length ?? 0) ? ";" : ",";

  const linhas: string[][] = [];
  let campo = "";
  let linha: string[] = [];
  let aspas = false;
  for (let i = 0; i < texto.length; i++) {
    const ch = texto[i];
    if (aspas) {
      if (ch === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
      else if (ch === '"') aspas = false;
      else campo += ch;
    } else if (ch === '"') aspas = true;
    else if (ch === sep) { linha.push(campo); campo = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && texto[i + 1] === "\n") i++;
      linha.push(campo); campo = "";
      if (linha.some((c) => c.trim() !== "")) linhas.push(linha);
      linha = [];
    } else campo += ch;
  }
  linha.push(campo);
  if (linha.some((c) => c.trim() !== "")) linhas.push(linha);

  const [cabecalho, ...dados] = linhas;
  if (!cabecalho) return [];
  const idx = (nome: string) => cabecalho.findIndex((c) => c.trim().toLowerCase() === nome.toLowerCase());
  const col = {
    idunits: idx("idunits"),
    description: idx("description"),
    unityname: idx("unityname"),
    sEmpresa: idx("sEmpresa"),
    cnpj: idx("cnpj"),
    idcountry: idx("idcountry"),
    codigo: idx("nCodigoClienteSponte"),
    token: idx("sTokenSponte"),
  };
  if (col.codigo < 0 || col.token < 0) {
    throw new Error("CSV de unidades sem as colunas nCodigoClienteSponte e sTokenSponte");
  }
  const pega = (l: string[], i: number) => (i >= 0 ? l[i] ?? null : null);
  const num = (s: string | null) => {
    const n = Number(limpo(s));
    return limpo(s) !== null && Number.isFinite(n) ? n : null;
  };
  return dados.map((l) => ({
    idunits: num(pega(l, col.idunits)),
    description: pega(l, col.description),
    unityname: pega(l, col.unityname),
    sEmpresa: pega(l, col.sEmpresa),
    cnpj: pega(l, col.cnpj),
    idcountry: num(pega(l, col.idcountry)),
    nCodigoClienteSponte: pega(l, col.codigo),
    sTokenSponte: pega(l, col.token),
  }));
}

export type FonteUnidades = "json" | "arquivo" | "mysql";

/** Qual fonte de unidades esta configurada, ou null se nenhuma. */
export function fonteDeUnidades(): FonteUnidades | null {
  if (config.SPONTE_UNIDADES_JSON?.trim()) return "json";
  if (existsSync(resolve(process.cwd(), config.SPONTE_UNIDADES_ARQUIVO))) return "arquivo";
  if (config.MYROBOT_MYSQL_URL) return "mysql";
  return null;
}

export async function lerUnidades(): Promise<UnidadeSponte[]> {
  const fonte = fonteDeUnidades();
  if (fonte === "json") {
    const lista = JSON.parse(config.SPONTE_UNIDADES_JSON!) as LinhaUnits[];
    if (!Array.isArray(lista)) throw new Error("SPONTE_UNIDADES_JSON precisa ser uma lista");
    return montarUnidades(lista);
  }
  if (fonte === "arquivo") {
    return montarUnidades(lerCsvUnidades(readFileSync(resolve(process.cwd(), config.SPONTE_UNIDADES_ARQUIVO), "utf8")));
  }
  if (fonte === "mysql") return lerUnidadesDoMySQL();
  throw new Error(
    "Nenhuma fonte de unidades do Sponte: configure SPONTE_UNIDADES_JSON, o arquivo SPONTE_UNIDADES_ARQUIVO ou MYROBOT_MYSQL_URL",
  );
}

export async function lerUnidadesDoMySQL(): Promise<UnidadeSponte[]> {
  if (!config.MYROBOT_MYSQL_URL) {
    throw new Error("MYROBOT_MYSQL_URL nao configurada");
  }
  const conn = await mysql.createConnection({
    uri: config.MYROBOT_MYSQL_URL,
    connectTimeout: 15_000,
  });
  try {
    const [rows] = await conn.query(
      `SELECT idunits, description, unityname, sEmpresa, cnpj, idcountry,
              nCodigoClienteSponte, sTokenSponte
         FROM units
        WHERE nCodigoClienteSponte IS NOT NULL
          AND sTokenSponte IS NOT NULL
        ORDER BY idunits`,
    );
    return montarUnidades(rows as LinhaUnits[]);
  } finally {
    await conn.end().catch(() => undefined);
  }
}

/**
 * Grava a lista no SQLite (sem token). Unidade que sumiu do MySQL fica com
 * ativa = 0: o historico dela continua no BI, mas o sync para de chama-la.
 */
export function gravarUnidades(unidades: UnidadeSponte[], agora = new Date().toISOString()): void {
  const db = getDb();
  const upsert = db.prepare(
    `INSERT INTO sponte_unidades
       (codigo_cliente, idunits, nome, empresa, cnpj, idcountry, moeda, ativa, atualizado_em)
     VALUES (@codigoCliente, @idunits, @nome, @empresa, @cnpj, @idcountry, @moeda, 1, @agora)
     ON CONFLICT(codigo_cliente) DO UPDATE SET
       idunits = excluded.idunits, nome = excluded.nome, empresa = excluded.empresa,
       cnpj = excluded.cnpj, idcountry = excluded.idcountry, moeda = excluded.moeda,
       ativa = 1, atualizado_em = excluded.atualizado_em`,
  );
  db.transaction(() => {
    db.prepare(`UPDATE sponte_unidades SET ativa = 0`).run();
    for (const u of unidades) {
      upsert.run({
        codigoCliente: u.codigoCliente,
        idunits: u.idunits,
        nome: u.nome,
        empresa: u.empresa,
        cnpj: u.cnpj,
        idcountry: u.idcountry,
        moeda: u.moeda,
        agora,
      });
    }
  })();
}
