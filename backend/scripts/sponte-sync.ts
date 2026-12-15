/**
 * Roda o sync do Sponte uma vez, fora do servidor.
 *
 *   npm run sponte:sync                       -> todas as unidades
 *   npm run sponte:sync -- --unidades=416722  -> so as unidades informadas
 *   npm run sponte:sync -- --listar           -> so lista as unidades (sem token)
 *   npm run sponte:sync -- --gerar-json       -> gera o valor de SPONTE_UNIDADES_JSON
 *
 * As unidades vem de SPONTE_UNIDADES_JSON, do CSV em SPONTE_UNIDADES_ARQUIVO
 * (padrao data/sponte-unidades.csv) ou de MYROBOT_MYSQL_URL, nessa ordem.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { migrate } from "../src/db/migrate.js";
import { fonteDeUnidades, lerUnidades } from "../src/sponte/unidades.js";
import { syncSponte } from "../src/sponte/sync.js";

const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? "true"] as const;
  }),
);

migrate();

if (args.has("gerar-json")) {
  // Valor de SPONTE_UNIDADES_JSON para colar no Railway. Vai para um arquivo
  // (data/ esta no .gitignore) e nao para a tela, porque leva os tokens.
  const unidades = await lerUnidades();
  const json = JSON.stringify(
    unidades.map((u) => ({
      idunits: u.idunits,
      description: u.nome,
      sEmpresa: u.empresa,
      cnpj: u.cnpj,
      idcountry: u.idcountry,
      nCodigoClienteSponte: u.codigoCliente,
      sTokenSponte: u.token,
    })),
  );
  mkdirSync("data", { recursive: true });
  writeFileSync("data/sponte-unidades-railway.txt", json);
  console.log(`${unidades.length} unidades gravadas em data/sponte-unidades-railway.txt`);
  console.log("Cole o conteudo desse arquivo na variavel SPONTE_UNIDADES_JSON do Railway.");
  process.exit(0);
}

if (args.has("listar")) {
  const unidades = await lerUnidades();
  console.log(`Fonte: ${fonteDeUnidades()}`);
  console.table(
    unidades.map((u) => ({
      codigo: u.codigoCliente,
      nome: u.nome,
      empresa: u.empresa,
      cnpj: u.cnpj,
      moeda: u.moeda ?? "fora do BRL",
    })),
  );
  process.exit(0);
}

const codigos = (args.get("unidades") ?? "")
  .split(",")
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isInteger(n) && n > 0);

const inicio = Date.now();
const resultados = await syncSponte({ codigos });
console.table(
  resultados.map((r) => ({
    unidade: r.nome,
    codigo: r.codigoCliente,
    ok: r.ok,
    receber: r.receber,
    pagar: r.pagar,
    matriculas: r.matriculas,
    ativos: r.alunosAtivos,
    erros: r.erros.length,
  })),
);
for (const r of resultados.filter((x) => !x.ok)) {
  console.log(`\n[${r.nome}]`);
  for (const e of r.erros.slice(0, 5)) console.log(`  - ${e}`);
}
console.log(`\nsponte-sync terminou em ${Math.round((Date.now() - inicio) / 1000)}s`);
process.exit(resultados.every((r) => r.ok) ? 0 : 1);
