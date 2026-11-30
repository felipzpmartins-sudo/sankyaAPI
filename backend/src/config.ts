import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { config as loadEnv } from "dotenv";
import { z } from "zod";

for (const envPath of [resolve(process.cwd(), "../.env"), resolve(process.cwd(), ".env")]) {
  if (existsSync(envPath)) {
    loadEnv({ path: envPath, override: true });
  }
}

const schema = z.object({
  SANKHYA_BASE_URL: z.string().url(),
  SANKHYA_CLIENT_ID: z.string().min(1),
  SANKHYA_CLIENT_SECRET: z.string().min(1),
  SANKHYA_TOKEN: z.string().min(1),
  APP_TOTP_SECRET: z
    .string()
    .min(16)
    .regex(/^[A-Z2-7=\s-]+$/i, "Use um segredo Base32 compativel com Google Authenticator."),
  APP_SESSION_SECRET: z.string().min(24),
  APP_LOGIN_EMAIL: z.string().email(),
  APP_LOGIN_PASSWORD: z.string().min(12),
  JULIANA_LOGIN_EMAIL: z.string().email().optional(),
  JULIANA_LOGIN_PASSWORD: z.string().min(12).optional(),
  // Contas criadas na tabela `usuarios` no boot, no formato
  // `email:senha` separado por virgula. So cria o que ainda nao existe, e a
  // conta nasce com troca de senha obrigatoria no primeiro acesso.
  USUARIOS_INICIAIS: z.string().optional(),
  // E-mails que podem gravar meta de vendedor, separados por virgula. Vazio,
  // qualquer conta logada grava.
  METAS_EDITORES: z.string().optional(),
  PORT: z.coerce.number().default(3000),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  CORS_ORIGINS: z
    .string()
    .default("http://localhost:8080,http://localhost:5173")
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean)),
  DATABASE_PATH: z.string().default("./data/snapshot.db"),
  VIACERTA_ACTIVE_USERS_URL: z
    .string()
    .url()
    .default("http://18.228.91.135:1337/api/viacerta/usersActivedReport"),
  // Sponte (BI das unidades My Robot). As credenciais de cada unidade
  // (nCodigoClienteSponte / sTokenSponte) moram na tabela `units` do MySQL do
  // MyRobot; o backend le essa tabela a cada ciclo e nunca grava o token no
  // SQLite. Sem MYROBOT_MYSQL_URL o sync do Sponte fica desligado e o resto do
  // painel segue normal. Formato: mysql://usuario:senha@host:3306/myrobot
  MYROBOT_MYSQL_URL: z.string().url().optional(),
  // Alternativas ao MySQL, na ordem em que sao usadas:
  //  - SPONTE_UNIDADES_JSON: a lista em JSON numa linha so (para o Railway),
  //    gerada por `npm run sponte:sync -- --gerar-json`.
  //  - SPONTE_UNIDADES_ARQUIVO: CSV exportado do Workbench com as colunas da
  //    tabela `units` (usado se o arquivo existir).
  SPONTE_UNIDADES_JSON: z.string().optional(),
  SPONTE_UNIDADES_ARQUIVO: z.string().default("./data/sponte-unidades.csv"),
  SPONTE_API_URL: z
    .string()
    .url()
    .default("https://api.sponteeducacional.net.br/WSAPIEdu.asmx"),
  SPONTE_SYNC_INTERVAL_MS: z.coerce.number().int().positive().default(21_600_000),
  // Primeiro dia que o sync le do Sponte (vencimento, matricula, encerramento).
  SPONTE_HISTORICO_DESDE: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use AAAA-MM-DD.")
    .default("2025-01-01"),
  // Pausa entre chamadas ao Sponte, para nao bater no limite (retorno 57).
  SPONTE_PAUSA_MS: z.coerce.number().int().min(0).default(300),
  SYNC_INTERVAL_MS: z.coerce.number().int().positive().default(300_000),
  SYNC_INTERVAL_SLOW_MS: z.coerce.number().int().positive().default(1_800_000),
  SYNC_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  console.error("Configuração inválida:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = parsed.data;
