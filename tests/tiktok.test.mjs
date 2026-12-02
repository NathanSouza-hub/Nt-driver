// Regras de cálculo do módulo TikTok Shop (node:test, sem dependências externas).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildTikTokDailyBars,
  buildTikTokHistory,
  buildTikTokSellerRows,
  getTikTokMonthTotals,
  getTikTokReceivedTotal,
  parseIntegerInput,
  parseMoneyInput,
  safeRatio,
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
  { vendedor_id: 1, data: "2026-12-01", videos_postados: 3, vendas: 4, comissao_gerada: 22.5, gasto: 0 },
  { vendedor_id: 1, data: "2026-12-02", videos_postados: 2, vendas: 1, comissao_gerada: 7.5, gasto: 5 },
  { vendedor_id: 2, data: "2026-12-02", videos_postados: 0, vendas: 0, comissao_gerada: 0, gasto: 0 },
  { vendedor_id: 2, data: "2026-11-30", videos_postados: 9, vendas: 9, comissao_gerada: 99, gasto: 9 },
];

test("receita do TikTok = somente pagamentos do mês (por data de recebimento)", () => {
  assert.equal(getTikTokReceivedTotal(pagamentos, "2026-11"), 93.19);
  assert.equal(getTikTokReceivedTotal(pagamentos, "2026-12"), 60.35);
  assert.equal(getTikTokReceivedTotal(pagamentos, "2026-10"), 0);
});

test("comissão gerada não entra na receita", () => {
  const comMuitaComissao = [...registros, { vendedor_id: 1, data: "2026-12-03", videos_postados: 1, vendas: 1, comissao_gerada: 1000, gasto: 0 }];
  const rows = buildTikTokSellerRows(vendedores, comMuitaComissao, pagamentos, [], "2026-12");
  assert.equal(getTikTokMonthTotals(rows).recebido, 60.35);
  assert.equal(getTikTokMonthTotals(rows).comissao, 1030);
});

test("tabela por vendedor: métricas, lucro e a receber", () => {
  const aReceber = [{ vendedor_id: 1, desde: "2026-12-01", comissao: 30, pago: 30.2, a_receber: -0.2 }];
  const rows = buildTikTokSellerRows(vendedores, registros, pagamentos, aReceber, "2026-12");
  // Vendedor inativo sem nada no mês não aparece.
  assert.deepEqual(rows.map((row) => row.vendedor.nome), ["Laura", "Isabella"]);
  const laura = rows[0];
  assert.equal(laura.videos, 5);
  assert.equal(laura.vendas, 5);
  assert.equal(laura.vendasPorVideo, 1);
  assert.equal(laura.comissao, 30);
  assert.equal(laura.comissaoPorVenda, 6);
  assert.equal(laura.gasto, 5);
  assert.equal(laura.recebido, 30.2);
  assert.equal(laura.lucro, 25.2);
  assert.equal(laura.aReceber, -0.2);
  assert.equal(rows[1].vendasPorVideo, null, "sem vídeos não há vendas por vídeo");

  const totals = getTikTokMonthTotals(rows);
  assert.deepEqual(
    [totals.videos, totals.vendas, totals.comissao, totals.gasto, totals.recebido, totals.lucro, totals.aReceber],
    [5, 5, 30, 5, 60.35, 55.35, -0.2]
  );
});

test("vendedor inativo continua aparecendo no mês em que tem lançamentos", () => {
  const rows = buildTikTokSellerRows(vendedores, registros, [{ vendedor_id: 3, data_recebimento: "2026-12-09", valor: 1 }], [], "2026-12");
  assert.ok(rows.some((row) => row.vendedor.id === 3));
});

test("barras dia a dia empilhadas por vendedor", () => {
  const bars = buildTikTokDailyBars(vendedores, pagamentos, "2026-11", "data_recebimento", "valor");
  assert.equal(bars.days.length, 30);
  const dia4 = bars.days[3];
  assert.equal(dia4.label, "04/11");
  assert.equal(dia4.total, 60.15);
  assert.deepEqual(dia4.parts.map((part) => [part.vendedor.nome, part.value]), [["Laura", 40.1], ["Isabella", 20.05]]);
  assert.equal(bars.max, 60.15);
  assert.equal(bars.total, 93.19);
});

test("histórico mês a mês com total por mês", () => {
  const history = buildTikTokHistory(
    ["2026-12", "2026-11"],
    [
      { mes: "2026-11", vendedor_id: 2, recebido: 20.05, comissao: 0, videos: 0, vendas: 0 },
      { mes: "2026-11", vendedor_id: 1, recebido: 73.14, comissao: 0, videos: 0, vendas: 0 },
      { mes: "2026-12", vendedor_id: 1, recebido: 30.2, comissao: 30, videos: 5, vendas: 5 },
      { mes: "2026-12", vendedor_id: 9, recebido: 30.15, comissao: 0, videos: 0, vendas: 0 },
    ],
    vendedores
  );
  assert.deepEqual(history.map((item) => [item.mes, item.total.recebido]), [["2026-12", 60.35], ["2026-11", 93.19]]);
  assert.deepEqual(history[1].rows.map((row) => row.vendedor.nome), ["Laura", "Isabella"]);
  assert.equal(history[0].rows[1].vendedor.nome, "Vendedor removido");
});

test("entradas: inteiros e valores não negativos", () => {
  assert.equal(parseIntegerInput(""), 0);
  assert.equal(parseIntegerInput("12"), 12);
  assert.ok(Number.isNaN(parseIntegerInput("1,5")));
  assert.ok(Number.isNaN(parseIntegerInput("-1")));
  assert.equal(parseMoneyInput("55,10"), 55.1);
  assert.equal(parseMoneyInput("1.234,56"), 1234.56);
  assert.ok(Number.isNaN(parseMoneyInput("-3")));
  assert.equal(safeRatio(1, 0), null);
  assert.equal(safeRatio(10, 3), 3.33);
});
