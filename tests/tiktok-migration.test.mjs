// Migração da planilha antiga do TikTok para pagamentos, em um SQLite temporário (node:test).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const require = createRequire(import.meta.url);
const sqliteFile = path.join(os.tmpdir(), `nt-tiktok-migration-${process.pid}-${Date.now()}.db`);
// Padrão: SQLite temporário. Para testar no Postgres, use TEST_DATABASE_URL apontando para um banco VAZIO e descartável.
const pgUrl = process.env.TEST_DATABASE_URL;
if (pgUrl) {
  process.env.DB_CLIENT = "postgres";
  process.env.DATABASE_URL = pgUrl;
} else {
  delete process.env.DATABASE_URL;
  process.env.DB_CLIENT = "sqlite";
  process.env.SQLITE_FILE = sqliteFile;
}
const runId = `${process.pid}${Date.now()}`;
const db = require("../models/db.js");
const { migrateTikTokLegacy, compareLegacyTotals } = require("../models/tiktok-migration.js");

after(async () => {
  await db.close();
  fs.rmSync(sqliteFile, { force: true });
});

test("planilha vira pagamentos, totais por mês batem e roda uma única vez", async () => {
  await db.initDb();
  await db.query("DELETE FROM app_migrations");
  const user = await db.get(`INSERT INTO users (name, email, password_hash) VALUES ('Teste', 't${runId}@example.test', 'x') RETURNING id`);
  const laura = await db.get("INSERT INTO tiktok_sellers (user_id, name, sort_order) VALUES ($1, 'laura', 1) RETURNING id", [user.id]);
  const isabella = await db.get("INSERT INTO tiktok_sellers (user_id, name, sort_order) VALUES ($1, 'isabella', 2) RETURNING id", [user.id]);
  const cells = [
    [laura.id, "2026-11-04", 40.1], [isabella.id, "2026-11-04", 20.05], [laura.id, "2026-11-18", 33.04],
    [laura.id, "2026-12-02", 30.2], [isabella.id, "2026-12-02", 30.15], [isabella.id, "2026-12-01", 0],
  ];
  for (const [sellerId, date, amount] of cells) {
    await db.query("INSERT INTO tiktok_sales (user_id, seller_id, date, amount) VALUES ($1, $2, $3, $4)", [user.id, sellerId, date, amount]);
  }

  const result = await migrateTikTokLegacy(db);
  assert.equal(result.sellers, 2);

  const vendedores = await db.all("SELECT nome, cor, ativo FROM tiktok_vendedores WHERE user_id = $1 ORDER BY id", [user.id]);
  assert.deepEqual(vendedores.map((v) => [v.nome, v.cor, Boolean(v.ativo)]), [["laura", "#16a34a", true], ["isabella", "#ea580c", true]]);

  const totals = await compareLegacyTotals(db, user.id);
  assert.deepEqual(totals.map((t) => [t.mes, t.planilha, t.pagamentos, t.confere]), [
    ["2026-11", 93.19, 93.19, true],
    ["2026-12", 60.35, 60.35, true],
  ]);
  // Célula com zero não vira pagamento.
  assert.equal(Number((await db.get("SELECT COUNT(*) AS n FROM tiktok_pagamentos WHERE user_id = $1", [user.id])).n), 5);

  // Segunda execução não duplica nem recria pagamentos excluídos.
  await db.query("DELETE FROM tiktok_pagamentos WHERE data_recebimento = '2026-11-18'");
  assert.deepEqual(await migrateTikTokLegacy(db), { skipped: true });
  assert.equal(Number((await db.get("SELECT COUNT(*) AS n FROM tiktok_pagamentos WHERE user_id = $1", [user.id])).n), 4);
  // As tabelas antigas continuam intactas.
  assert.equal(Number((await db.get("SELECT COUNT(*) AS n FROM tiktok_sales WHERE user_id = $1", [user.id])).n), 6);
});
