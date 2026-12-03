// Regras de cálculo do módulo TikTok Shop (node:test, sem dependências externas).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildTikTokSellerRows,
  getTikTokEstimatedCommission,
  getTikTokMonthTotals,
  getTikTokReceivedTotal,
  parseIntegerInput,
  parseMoneyInput,
} from "../nt/finance-areas.js";

const vendedores = [
  { id: 1, nome: "Laura", cor: "#16a34a", ativo: true },
  { id: 2, nome: "Isabella", cor: "#ea580c", ativo: true },
  { id: 3, nome: "Antiga", cor: "#2563eb", ativo: false },
];

// Pagamentos com os totais da planilha migrada: nov/2026 = 93,19 e dez/2026 = 60,35.
const pagamentos = [
  { vendedor_id: 1, data_recebimento: "2026-11-04", valor: 40.1 },
  { vendedor_id: 2, data_recebimento: "2026-11-04", valor: 20.05 },
  { vendedor_id: 1, data_recebimento: "2026-11-18", valor: 33.04 },
  { vendedor_id: 1, data_recebimento: "2026-12-02", valor: 30.2 },
  { vendedor_id: 2, data_recebimento: "2026-12-02", valor: 30.15 },
];

const registros = [
  { vendedor_id: 1, data: "2026-12-01", videos_postados: 3, vendas: 4, comissao_gerada: 22.5 },
  { vendedor_id: 1, data: "2026-12-02", videos_postados: 2, vendas: 1, comissao_gerada: 7.5 },
  { vendedor_id: 2, data: "2026-12-02", videos_postados: 0, vendas: 0, comissao_gerada: 0 },
  { vendedor_id: 2, data: "2026-11-30", videos_postados: 9, vendas: 9, comissao_gerada: 99 },
];

test("receita do TikTok = somente pagamentos do mês (por data de recebimento)", () => {
  assert.equal(getTikTokReceivedTotal(pagamentos, "2026-11"), 93.19);
  assert.equal(getTikTokReceivedTotal(pagamentos, "2026-12"), 60.35);
  assert.equal(getTikTokReceivedTotal(pagamentos, "2026-10"), 0);
});

test("comissão estimada do mês = soma da comissão lançada, sem relação com pagamentos", () => {
  assert.equal(getTikTokEstimatedCommission(registros, "2026-12"), 30);
  assert.equal(getTikTokEstimatedCommission(registros, "2026-11"), 99);
});

test("comissão estimada não entra na receita", () => {
  const comMuitaComissao = [...registros, { vendedor_id: 1, data: "2026-12-03", videos_postados: 1, vendas: 1, comissao_gerada: 1000 }];
  const totals = getTikTokMonthTotals(buildTikTokSellerRows(vendedores, comMuitaComissao, pagamentos, "2026-12"));
  assert.equal(totals.recebido, 60.35);
  assert.equal(totals.comissao, 1030);
});

test("recebimentos NUNCA são subtraídos da comissão estimada e não existe saldo a receber", () => {
  const semPagamento = getTikTokMonthTotals(buildTikTokSellerRows(vendedores, registros, [], "2026-12"));
  // Recebido muito maior que a comissão: a comissão continua igual e nada fica negativo.
  const pagamentoGrande = [{ vendedor_id: 1, data_recebimento: "2026-12-09", valor: 500 }];
  const rows = buildTikTokSellerRows(vendedores, registros, pagamentoGrande, "2026-12");
  const totals = getTikTokMonthTotals(rows);

  assert.equal(totals.comissao, semPagamento.comissao);
  assert.equal(totals.comissao, 30);
  assert.equal(totals.recebido, 500);
  assert.deepEqual(Object.keys(totals).sort(), ["comissao", "recebido", "vendas", "videos"]);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ["comissao", "hasActivity", "recebido", "vendas", "vendedor", "videos"]);
    for (const key of ["comissao", "recebido", "vendas", "videos"]) assert.ok(row[key] >= 0, `${key} nunca negativo`);
  }
  assert.equal(rows.find((row) => row.vendedor.id === 1).comissao, 30);
});

test("tabela por vendedor: vídeos, vendas, comissão estimada e recebido + total do mês", () => {
  const rows = buildTikTokSellerRows(vendedores, registros, pagamentos, "2026-12");
  // Vendedor inativo sem nada no mês não aparece.
  assert.deepEqual(rows.map((row) => row.vendedor.nome), ["Laura", "Isabella"]);
  assert.deepEqual(
    rows.map((row) => [row.videos, row.vendas, row.comissao, row.recebido]),
    [[5, 5, 30, 30.2], [0, 0, 0, 30.15]]
  );
  assert.deepEqual(getTikTokMonthTotals(rows), { videos: 5, vendas: 5, comissao: 30, recebido: 60.35 });
});

test("vendedor inativo continua aparecendo no mês em que tem lançamentos", () => {
  const rows = buildTikTokSellerRows(vendedores, registros, [{ vendedor_id: 3, data_recebimento: "2026-12-09", valor: 1 }], "2026-12");
  assert.ok(rows.some((row) => row.vendedor.id === 3));
});

test("entradas: inteiros e valores não negativos", () => {
  assert.equal(parseIntegerInput(""), 0);
  assert.equal(parseIntegerInput("12"), 12);
  assert.ok(Number.isNaN(parseIntegerInput("1,5")));
  assert.ok(Number.isNaN(parseIntegerInput("-1")));
  assert.equal(parseMoneyInput("55,10"), 55.1);
  assert.equal(parseMoneyInput("1.234,56"), 1234.56);
  assert.ok(Number.isNaN(parseMoneyInput("-3")));
});
