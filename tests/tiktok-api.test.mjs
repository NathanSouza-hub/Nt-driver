// API do módulo TikTok Shop contra um SQLite temporário (login substituído por um usuário fixo por requisição).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const require = createRequire(import.meta.url);
const sqliteFile = path.join(os.tmpdir(), `nt-tiktok-api-${process.pid}-${Date.now()}.db`);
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

const authPath = require.resolve("../middleware/auth.js");
require.cache[authPath] = {
  id: authPath, filename: authPath, loaded: true,
  exports: { requireAuth: (req, res, next) => next(), requireActiveSubscription: (req, res, next) => next() },
};

const express = require("express");
const db = require("../models/db.js");

let server;
let users;

before(async () => {
  await db.initDb();
  const a = await db.get(`INSERT INTO users (name, email, password_hash) VALUES ('A', 'a${runId}@example.test', 'x') RETURNING id`);
  const b = await db.get(`INSERT INTO users (name, email, password_hash) VALUES ('B', 'b${runId}@example.test', 'x') RETURNING id`);
  users = { a: Number(a.id), b: Number(b.id) };
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.session = { userId: Number(req.headers["x-user"]) }; next(); });
  app.use("/api/tiktok", require("../routes/tiktok.js"));
  server = app.listen(0);
});

after(async () => {
  server?.close();
  await db.close();
  fs.rmSync(sqliteFile, { force: true });
});

const call = async (method, url, body, user = users.a) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/tiktok${url}`, {
    method,
    headers: { "Content-Type": "application/json", "x-user": String(user) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

test("fluxo completo: vendedores, lançamento por linha, pagamentos e mês", async () => {
  const laura = (await call("POST", "/vendedores", { nome: "Laura", cor: "#16a34a" })).body;
  const isa = (await call("POST", "/vendedores", { nome: "Isabella", cor: "#ea580c" })).body;
  assert.equal(laura.ativo, true);

  // + Adicionar: uma linha = um vendedor em um dia.
  const novo = await call("POST", "/registros", {
    data: "2026-11-10", vendedor_id: laura.id, videos_postados: "3", vendas: "2", comissao_gerada: "25,50", obs: "teste",
  });
  assert.equal(novo.status, 201);
  assert.deepEqual(
    { ...novo.body, id: 0 },
    { id: 0, vendedor_id: laura.id, data: "2026-11-10", videos_postados: 3, vendas: 2, comissao_gerada: 25.5, obs: "teste" }
  );
  assert.equal("gasto" in novo.body, false, "gasto não faz mais parte do lançamento");

  // Mesmo vendedor no mesmo dia não duplica.
  const repetido = await call("POST", "/registros", { data: "2026-11-10", vendedor_id: laura.id, vendas: 1 });
  assert.equal(repetido.status, 409);
  assert.equal(repetido.body.id, novo.body.id);

  const daIsa = (await call("POST", "/registros", { data: "2026-11-10", vendedor_id: isa.id, videos_postados: 1, vendas: 1, comissao_gerada: 10 })).body;
  await call("POST", "/pagamentos", { vendedor_id: laura.id, data_recebimento: "2026-11-05", valor: "40,10" });
  await call("POST", "/pagamentos", { vendedor_id: laura.id, data_recebimento: "2026-11-18", valor: 20, obs: "quarta" });

  const mes = (await call("GET", "/mes/2026-11")).body;
  assert.deepEqual(Object.keys(mes).sort(), ["mes", "pagamentos", "registros", "vendedores"], "sem a receber / saldo");
  assert.equal(mes.registros.length, 2);
  assert.deepEqual(mes.pagamentos.map((p) => p.data_recebimento), ["2026-11-18", "2026-11-05"]);
  // Recebido (60,10) maior que a comissão (25,50): a comissão continua 25,50.
  assert.equal(mes.registros.find((r) => r.vendedor_id === laura.id).comissao_gerada, 25.5);
  assert.equal(mes.vendedores.find((v) => v.id === laura.id).lancamentos, 3);
  assert.equal((await call("GET", "/historico/2026-11")).status, 404);

  // Editar e excluir lançamento e pagamento.
  const editado = await call("PUT", `/registros/${daIsa.id}`, { ...daIsa, vendas: 5, obs: "corrigido" });
  assert.deepEqual([editado.body.vendas, editado.body.obs], [5, "corrigido"]);
  assert.equal((await call("PUT", `/registros/${daIsa.id}`, { ...daIsa, vendedor_id: laura.id })).status, 409);
  assert.equal((await call("DELETE", `/registros/${daIsa.id}`)).body.deleted, 1);
  const pagamento = mes.pagamentos[0];
  assert.equal((await call("PUT", `/pagamentos/${pagamento.id}`, { ...pagamento, valor: "21,00" })).body.valor, 21);
  assert.equal((await call("DELETE", `/pagamentos/${pagamento.id}`)).body.deleted, 1);
});

test("gasto antigo gravado no banco é preservado ao editar o lançamento", async () => {
  const v = (await call("POST", "/vendedores", { nome: "Com gasto antigo" })).body;
  const antigo = await db.get(
    `INSERT INTO tiktok_registros (user_id, vendedor_id, data, videos_postados, vendas, comissao_gerada, gasto, gasto_descricao)
     VALUES ($1, $2, '2026-10-01', 1, 1, 5, 3.5, 'Google Flow') RETURNING id`,
    [users.a, v.id]
  );
  const editado = await call("PUT", `/registros/${antigo.id}`, { data: "2026-10-01", vendedor_id: v.id, videos_postados: 2, vendas: 2, comissao_gerada: 6 });
  assert.equal(editado.status, 200);
  const row = await db.get("SELECT gasto, gasto_descricao, comissao_gerada FROM tiktok_registros WHERE id = $1", [antigo.id]);
  assert.deepEqual([Number(row.gasto), row.gasto_descricao, Number(row.comissao_gerada)], [3.5, "Google Flow", 6]);
});

test("validações: negativos, inteiros, datas inexistentes e valor zero", async () => {
  const v = (await call("POST", "/vendedores", { nome: "Validação" })).body;
  const linha = (item) => call("POST", "/registros", { data: "2026-11-11", vendedor_id: v.id, ...item });
  assert.equal((await linha({ videos_postados: "-1" })).status, 400);
  assert.equal((await linha({ vendas: "1.5" })).status, 400);
  assert.equal((await linha({ comissao_gerada: "-3" })).status, 400);
  assert.equal((await linha({ data: "2026-02-31", vendas: 1 })).status, 400);
  assert.equal((await linha({ vendedor_id: null })).status, 400);
  assert.equal((await call("POST", "/pagamentos", { vendedor_id: v.id, data_recebimento: "2026-11-11", valor: 0 })).status, 400);
  assert.equal((await call("POST", "/pagamentos", { vendedor_id: v.id, data_recebimento: "2026-11-11", valor: "-5" })).status, 400);
  assert.equal((await call("POST", "/vendedores", { nome: "X", cor: "red" })).status, 400);
});

test("vendedor com lançamentos não pode ser excluído, só desativado", async () => {
  const v = (await call("POST", "/vendedores", { nome: "Temp" })).body;
  await call("POST", "/pagamentos", { vendedor_id: v.id, data_recebimento: "2026-12-01", valor: 5 });
  assert.equal((await call("DELETE", `/vendedores/${v.id}`)).status, 409);
  const desativado = (await call("PATCH", `/vendedores/${v.id}`, { ativo: false, nome: "Temp 2", cor: "#7c3aed" })).body;
  assert.deepEqual([desativado.ativo, desativado.nome, desativado.cor], [false, "Temp 2", "#7c3aed"]);

  const vazio = (await call("POST", "/vendedores", { nome: "Sem lançamentos" })).body;
  assert.equal((await call("DELETE", `/vendedores/${vazio.id}`)).status, 200);
});

test("cada usuário só vê e altera os próprios dados", async () => {
  const mesA = (await call("GET", "/mes/2026-11")).body;
  const mesB = (await call("GET", "/mes/2026-11", null, users.b)).body;
  assert.ok(mesA.vendedores.length > 0);
  assert.equal(mesB.vendedores.length, 0);
  assert.equal(mesB.pagamentos.length, 0);

  const alheio = mesA.vendedores[0];
  assert.equal((await call("POST", "/pagamentos", { vendedor_id: alheio.id, data_recebimento: "2026-11-11", valor: 1 }, users.b)).status, 404);
  assert.equal((await call("PATCH", `/vendedores/${alheio.id}`, { nome: "Hack" }, users.b)).status, 404);
  const pagamentoA = mesA.pagamentos[0];
  assert.equal((await call("DELETE", `/pagamentos/${pagamentoA.id}`, null, users.b)).body.deleted, 0);
});
