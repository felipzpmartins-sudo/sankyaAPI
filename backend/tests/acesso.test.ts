import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "acesso-")), "teste.db");
process.env.SANKHYA_BASE_URL ??= "https://exemplo.invalido";
process.env.SANKHYA_TOKEN ??= "token-de-teste";
process.env.SANKHYA_CLIENT_ID ??= "cliente";
process.env.SANKHYA_CLIENT_SECRET ??= "segredo";
process.env.APP_TOTP_SECRET ??= "JBSWY3DPEHPK3PXP";
process.env.APP_SESSION_SECRET ??= "segredo-de-sessao-para-teste-123456";
process.env.APP_LOGIN_EMAIL ??= "dono@exemplo.com";
process.env.APP_LOGIN_PASSWORD ??= "senha-do-dono-1234";
process.env.USUARIOS_INICIAIS = "Samantha@cip.com:senhaInicial1,financeiro@exemplo.com:senhaInicial2";

const { migrate } = await import("../src/db/migrate.js");
const { semearUsuariosIniciais } = await import("../src/usuarios.js");
const { authenticateLogin, createSessionToken, getSessionUser, requireApiToken } = await import(
  "../src/auth.js"
);
const { rotaPermitida } = await import("../src/acesso.js");

migrate();
semearUsuariosIniciais();

/** Roda o middleware e devolve o status (200 quando deixa passar). */
function statusDe(token: string, path: string): number {
  let status = 200;
  const req = {
    path,
    get: (nome: string) => (nome.toLowerCase() === "authorization" ? `Bearer ${token}` : undefined),
  };
  const res = {
    status(codigo: number) {
      status = codigo;
      return { json: () => undefined };
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  requireApiToken(req as any, res as any, () => undefined);
  return status;
}

test("a conta da Samantha entra com o perfil unidades", () => {
  const user = authenticateLogin("samantha@cip.com", "senhaInicial1");
  assert.equal(user?.role, "unidades");
  const outra = authenticateLogin("financeiro@exemplo.com", "senhaInicial2");
  assert.equal(outra?.role, "executive");
});

test("o perfil unidades so alcanca o Sponte e a propria sessao", () => {
  const user = authenticateLogin("samantha@cip.com", "senhaInicial1")!;
  const { accessToken } = createSessionToken(user);
  assert.equal(getSessionUser(accessToken)?.role, "unidades");

  assert.equal(statusDe(accessToken, "/sponte/resumo"), 200);
  assert.equal(statusDe(accessToken, "/sponte/unidades"), 200);
  assert.equal(statusDe(accessToken, "/auth/session"), 200);
  assert.equal(statusDe(accessToken, "/auth/trocar-senha"), 200);

  assert.equal(statusDe(accessToken, "/dashboard/executivo"), 403);
  assert.equal(statusDe(accessToken, "/dashboard/financeiro/contas"), 403);
  assert.equal(statusDe(accessToken, "/empresas"), 403);
  assert.equal(statusDe(accessToken, "/auth/setup"), 403);
  assert.equal(statusDe(accessToken, "/viacerta/alunos-ativos"), 403);
  assert.equal(statusDe(accessToken, "/sponte"), 403);
});

test("o perfil executive continua vendo tudo", () => {
  const { accessToken } = createSessionToken({ email: "dono@exemplo.com", role: "executive" });
  assert.equal(statusDe(accessToken, "/dashboard/executivo"), 200);
  assert.equal(statusDe(accessToken, "/sponte/resumo"), 200);
  assert.equal(statusDe("token-invalido", "/sponte/resumo"), 401);
  assert.equal(rotaPermitida("viacerta", "/dashboard/executivo"), true);
});
