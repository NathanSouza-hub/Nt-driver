// Correção da recorrência de uma despesa (node:test, sem banco).
import { test } from "node:test";
import assert from "node:assert/strict";
import schedule from "../utils/expense-schedule.js";

const { parseRecurrenceChange, planRecurrenceChange, isScheduledInMonth } = schedule;

// Parcelada em 6x começando em janeiro (jan = 1/6 ... jun = 6/6).
const parcelada6 = {
  entry_key: "s1",
  date: "2026-01-10",
  recurrence: "parcelada",
  installments: "1/6",
  installments_start_month: "2026-01",
  is_fixed: null,
};

const mensal = { entry_key: "s2", date: "2026-01-10", recurrence: "mensal", installments: "", is_fixed: true };

const occ = (id, origin_month, status = "pendente") => ({ id, origin_month, status });

test("validação: mês, recorrência e parcelas", () => {
  assert.equal(parseRecurrenceChange({ month: "2026-13", recurrence: "mensal" }).error, "Mês inválido.");
  assert.equal(parseRecurrenceChange({ month: "2026-03", recurrence: "semanal" }).error, "Recorrência inválida.");
  assert.equal(parseRecurrenceChange({ month: "2026-03", recurrence: "parcelada" }).error, "Informe o total de parcelas (mínimo 2).");
  assert.equal(parseRecurrenceChange({ month: "2026-03", recurrence: "parcelada", installments_total: 1 }).error, "Informe o total de parcelas (mínimo 2).");
  assert.equal(parseRecurrenceChange({ month: "2026-03", recurrence: "parcelada", installments_total: 361 }).error, "Informe o total de parcelas (mínimo 2).");
  assert.equal(parseRecurrenceChange({ month: "2026-03", recurrence: "parcelada", installments_total: 5, installment_current: 6 }).error, "Parcela atual inválida.");
  assert.equal(parseRecurrenceChange({ month: "2026-03", recurrence: "parcelada", installments_total: 5, installment_current: 0.5 }).error, "Parcela atual inválida.");
});

test("validação: campos legados coerentes com a recorrência", () => {
  assert.deepEqual(
    parseRecurrenceChange({ month: "2026-03", recurrence: "Parcelada", installments_total: "5", installment_current: "3" }),
    { month: "2026-03", recurrence: "parcelada", installments: "3/5", isFixed: null }
  );
  assert.deepEqual(parseRecurrenceChange({ month: "2026-03", recurrence: "mensal" }), { month: "2026-03", recurrence: "mensal", installments: "", isFixed: true });
  assert.equal(parseRecurrenceChange({ month: "2026-03", recurrence: "anual" }).isFixed, false);
  // Parcela atual omitida = 1.
  assert.equal(parseRecurrenceChange({ month: "2026-03", recurrence: "parcelada", installments_total: 4 }).installments, "1/4");
});

test("1/6 corrigida para 5x: some só a parcela futura NÃO paga que deixou de existir", () => {
  // Editando março, que passa a ser a 3/5 -> a programação vai de jan (1/5) a mai (5/5).
  const change = parseRecurrenceChange({ month: "2026-03", recurrence: "parcelada", installments_total: 5, installment_current: 3 });
  const plan = planRecurrenceChange(parcelada6, [
    occ(1, "2026-02", "pago"),
    occ(2, "2026-03"),
    occ(3, "2026-05"),
    occ(4, "2026-06"),
  ], change);

  assert.deepEqual(plan.deletes, [4]);
  assert.deepEqual(plan.relabels, [
    { id: 1, installment_label: "2/5" },
    { id: 2, installment_label: "3/5" },
    { id: 3, installment_label: "5/5" },
  ]);
  assert.deepEqual(plan.seriesPatch, { recurrence: "parcelada", installments: "3/5", is_fixed: null, installments_start_month: "2026-03" });
  assert.equal(isScheduledInMonth(plan.updated, "2026-05"), true);
  assert.equal(isScheduledInMonth(plan.updated, "2026-06"), false);
});

test("parcela futura já PAGA nunca é apagada, mesmo fora da nova programação", () => {
  const change = parseRecurrenceChange({ month: "2026-03", recurrence: "parcelada", installments_total: 5, installment_current: 3 });
  const plan = planRecurrenceChange(parcelada6, [occ(9, "2026-06", "pago")], change);
  assert.deepEqual(plan.deletes, []);
  // Fora da programação: fica sem rótulo de parcela, mas continua existindo.
  assert.deepEqual(plan.relabels, [{ id: 9, installment_label: null }]);
});

test("meses anteriores ao editado nunca são apagados", () => {
  // Mensal desde janeiro vira parcelada a partir de abril (1/3): jan-mar ficam como estavam.
  const change = parseRecurrenceChange({ month: "2026-04", recurrence: "parcelada", installments_total: 3, installment_current: 1 });
  const plan = planRecurrenceChange(mensal, [occ(1, "2026-01"), occ(2, "2026-03"), occ(3, "2026-04"), occ(4, "2026-07")], change);

  assert.deepEqual(plan.deletes, [4]);
  assert.deepEqual(plan.relabels, [
    { id: 1, installment_label: null },
    { id: 2, installment_label: null },
    { id: 3, installment_label: "1/3" },
  ]);
  assert.equal(plan.seriesPatch.installments_start_month, "2026-04");
});

test("parcelada corrigida para mensal: nada é apagado e os rótulos de parcela somem", () => {
  const change = parseRecurrenceChange({ month: "2026-03", recurrence: "mensal" });
  const plan = planRecurrenceChange(parcelada6, [occ(1, "2026-02", "pago"), occ(2, "2026-05")], change);
  assert.deepEqual(plan.deletes, []);
  assert.deepEqual(plan.relabels.map((item) => item.installment_label), [null, null]);
  assert.deepEqual(plan.seriesPatch, { recurrence: "mensal", installments: "", is_fixed: true, installments_start_month: "2026-01" });
  assert.equal(isScheduledInMonth(plan.updated, "2026-12"), true);
});

test("mensal corrigida para anual: meses futuros fora do aniversário são removidos", () => {
  const change = parseRecurrenceChange({ month: "2026-03", recurrence: "anual" });
  const plan = planRecurrenceChange(mensal, [occ(1, "2026-04"), occ(2, "2027-01"), occ(3, "2026-05", "pago")], change);
  assert.deepEqual(plan.deletes, [1]);
  assert.deepEqual(plan.relabels.map((item) => item.id), [2, 3]);
});

test("não altera a série recebida", () => {
  const original = { ...parcelada6 };
  planRecurrenceChange(parcelada6, [], parseRecurrenceChange({ month: "2026-03", recurrence: "mensal" }));
  assert.deepEqual(parcelada6, original);
});

test("rótulo da parcela fica vazio fora do intervalo 1..total", () => {
  const series = { ...parcelada6, installments: "3/5", installments_start_month: "2026-03" };
  assert.equal(schedule.getInstallmentLabel(series, "2026-01"), "1/5");
  assert.equal(schedule.getInstallmentLabel(series, "2025-12"), "");
  assert.equal(schedule.getInstallmentLabel(series, "2026-06"), "");
});
