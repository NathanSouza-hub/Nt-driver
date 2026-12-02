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
  return { status: res.status, body: await res.json() };
};

test("fluxo completo: vendedores, desempenho (upsert), pagamentos, a receber e histórico", async () => {
  const laura = (await call("POST", "/vendedores", { nome: "Laura", cor: "#16a34a" })).body;
  const isa = (await call("POST", "/vendedores", { nome: "Isabella", cor: "#ea580c" })).body;
  assert.equal(laura.ativo, true);

  // Pagamento antigo (antes de existir comissão registrada) não entra no "a receber" (regra 3-a).
  assert.equal((await call("POST", "/pagamentos", { vendedor_id: laura.id, data_recebimento: "2026-11-05", valor: "40,10" })).status, 201);

  // Dia 10/11: Laura com dados, Isabella vazia (não cria registro).
  let dia = await call("PUT", "/registros/dia", {
    data: "2026-11-10",
    itens: [
      { vendedor_id: laura.id, videos_postados: "3", vendas: "2", comissao_gerada: "25,50", gasto: "", obs: "teste" },
      { vendedor_id: isa.id, videos_postados: "", vendas: "", comissao_gerada: "", gasto: "" },
    ],
  });
  assert.equal(dia.status, 200);
  assert.equal(dia.body.registros.length, 1);

  // Mesmo dia de novo = atualiza (upsert), não duplica.
  dia = await call("PUT", "/registros/dia", {
    data: "2026-11-10",
    itens: [
      { vendedor_id: laura.id, videos_postados: 4, vendas: 3, comissao_gerada: 30, gasto: "1,50", gasto_descricao: "Google Flow" },
      { vendedor_id: isa.id, videos_postados: 1, vendas: 1, comissao_gerada: 10 },
    ],
  });
  assert.equal(dia.body.registros.length, 2);
  assert.equal(dia.body.registros.find((r) => r.vendedor_id === laura.id).comissao_gerada, 30);

  await call("POST", "/pagamentos", { vendedor_id: laura.id, data_recebimento: "2026-11-18", valor: 20, obs: "quarta" });

  const mes = (await call("GET", "/mes/2026-11")).body;
  assert.equal(mes.registros.length, 2);
  assert.equal(mes.pagamentos.length, 2);
  assert.deepEqual(mes.pagamentos.map((p) => p.data_recebimento), ["2026-11-18", "2026-11-05"]);
  const aReceberLaura = mes.aReceber.find((item) => item.vendedor_id === laura.id);
  assert.deepEqual(aReceberLaura, { vendedor_id: laura.id, desde: "2026-11-10", comissao: 30, pago: 20, a_receber: 10 });
  assert.equal(mes.vendedores.find((v) => v.id === laura.id).lancamentos, 3);

  const historico = (await call("GET", "/historico/2026-12")).body;
  assert.equal(historico.meses.length, 12);
  assert.equal(historico.meses[0], "2026-12");
  const novLaura = historico.linhas.find((l) => l.mes === "2026-11" && l.vendedor_id === laura.id);
  assert.deepEqual(novLaura, { mes: "2026-11", vendedor_id: laura.id, recebido: 60.1, comissao: 30, gasto: 1.5, videos: 4, vendas: 3 });

  // Editar e excluir registro e pagamento.
  const registro = mes.registros.find((r) => r.vendedor_id === isa.id);
  const editado = await call("PUT", `/registros/${registro.id}`, { ...registro, vendas: 5 });
  assert.equal(editado.body.vendas, 5);
  assert.equal((await call("PUT", `/registros/${registro.id}`, { ...registro, vendedor_id: laura.id })).status, 409);
  assert.equal((await call("DELETE", `/registros/${registro.id}`)).body.deleted, 1);
  const pagamento = mes.pagamentos[0];
  assert.equal((await call("PUT", `/pagamentos/${pagamento.id}`, { ...pagamento, valor: "21,00" })).body.valor, 21);
  assert.equal((await call("DELETE", `/pagamentos/${pagamento.id}`)).body.deleted, 1);
});

test("validações: negativos, inteiros, datas inexistentes e valor zero", async () => {
  const v = (await call("POST", "/vendedores", { nome: "Validação" })).body;
  const dia = (item) => call("PUT", "/registros/dia", { data: "2026-11-11", itens: [{ vendedor_id: v.id, ...item }] });
  assert.equal((await dia({ videos_postados: "-1" })).status, 400);
  assert.equal((await dia({ vendas: "1.5" })).status, 400);
  assert.equal((await dia({ comissao_gerada: "-3" })).status, 400);
  assert.equal((await dia({ gasto: -1 })).status, 400);
  assert.equal((await call("PUT", "/registros/dia", { data: "2026-02-31", itens: [{ vendedor_id: v.id, vendas: 1 }] })).status, 400);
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
