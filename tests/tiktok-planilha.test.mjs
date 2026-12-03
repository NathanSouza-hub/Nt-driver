// Planilha mensal de lançamentos do TikTok: dias nas linhas, vendedores agrupados nas colunas (dados sintéticos).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTikTokDailySheet, getTikTokEstimatedCommission } from "../nt/finance-areas.js";

const seller = (id, ativo = true) => ({ id, nome: `Vendedor ${id}`, cor: "#2563eb", ativo });
const reg = (id, vendedor_id, data, videos_postados, vendas, comissao_gerada) => ({ id, vendedor_id, data, videos_postados, vendas, comissao_gerada });

test("uma linha por dia do mês, inclusive dias sem lançamento (28, 29, 30 e 31 dias)", () => {
  for (const [month, days] of [["2026-02", 28], ["2028-02", 29], ["2026-11", 30], ["2026-12", 31], ["2027-01", 31]]) {
    const sheet = buildTikTokDailySheet([seller(1)], [], month);
    assert.equal(sheet.days.length, days, month);
    assert.equal(sheet.days[0].date, `${month}-01`);
    assert.equal(sheet.days.at(-1).date, `${month}-${days}`);
    assert.ok(sheet.days.every((day) => !day.hasActivity && day.total.videos === 0 && day.total.comissao === 0));
    assert.deepEqual(sheet.monthTotal, { videos: 0, vendas: 0, comissao: 0 });
  }
});

test("dia da semana correto (01/12/2026 é terça)", () => {
  const sheet = buildTikTokDailySheet([], [], "2026-12");
  assert.equal(sheet.days[0].weekday, 2);
  assert.equal(sheet.days[5].weekday, 0); // 06/12 = domingo
});

test("colunas dinâmicas: 0, 1, 2 e 5 vendedores ativos", () => {
  for (const count of [0, 1, 2, 5]) {
    const vendedores = Array.from({ length: count }, (_, index) => seller(index + 1));
    const sheet = buildTikTokDailySheet(vendedores, [], "2026-12");
    assert.deepEqual(sheet.columns.map((item) => item.id), vendedores.map((item) => item.id));
  }
});

test("inativo só aparece se tiver lançamento no mês; vendedor desconhecido não some", () => {
  const vendedores = [seller(1), seller(2, false), seller(3, false)];
  const registros = [reg(10, 2, "2026-12-05", 1, 1, 2), reg(11, 9, "2026-12-06", 2, 0, 0)];
  const sheet = buildTikTokDailySheet(vendedores, registros, "2026-12");
  assert.deepEqual(sheet.columns.map((item) => item.id), [1, 2, 9]);
  assert.equal(sheet.columns[2].nome, "Vendedor removido");
});

test("células, total do dia, total por vendedor e total do mês só com registros reais do mês", () => {
  const vendedores = [seller(1), seller(2)];
  const registros = [
    reg(1, 1, "2026-12-01", 4, 1, 3.1),
    reg(2, 2, "2026-12-01", 5, 9, 33.08),
    reg(3, 1, "2026-12-02", 4, 1, 3.1),
    reg(4, 2, "2026-12-03", 4, 5, 18.6),
    reg(5, 2, "2026-11-30", 9, 9, 99), // outro mês: ignorado
    reg(6, 1, "2027-01-01", 9, 9, 99), // outro mês: ignorado
  ];
  const sheet = buildTikTokDailySheet(vendedores, registros, "2026-12");

  assert.equal(sheet.days[0].records[1].id, 1);
  assert.equal(sheet.days[0].records[2].id, 2);
  assert.equal(sheet.days[1].records[2], undefined);
  assert.deepEqual(sheet.days[0].total, { videos: 9, vendas: 10, comissao: 36.18 });
  assert.deepEqual(sheet.days[1].total, { videos: 4, vendas: 1, comissao: 3.1 });
  assert.equal(sheet.days[3].hasActivity, false);
  assert.deepEqual(sheet.days.filter((day) => day.hasActivity).map((day) => day.day), [1, 2, 3]);

  assert.deepEqual(sheet.sellerTotals[1], { videos: 8, vendas: 2, comissao: 6.2 });
  assert.deepEqual(sheet.sellerTotals[2], { videos: 9, vendas: 14, comissao: 51.68 });
  assert.deepEqual(sheet.monthTotal, { videos: 17, vendas: 16, comissao: 57.88 });
  // Mesmo total de comissão que o Resumo usa.
  assert.equal(sheet.monthTotal.comissao, getTikTokEstimatedCommission(registros, "2026-12"));
});

test("registro zerado conta como dia com atividade lançada, mas não altera totais", () => {
  const sheet = buildTikTokDailySheet([seller(1)], [reg(1, 1, "2026-12-10", 0, 0, 0)], "2026-12");
  assert.equal(sheet.days[9].hasActivity, true);
  assert.deepEqual(sheet.monthTotal, { videos: 0, vendas: 0, comissao: 0 });
});
