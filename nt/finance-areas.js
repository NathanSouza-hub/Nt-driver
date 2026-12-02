// Regras financeiras das abas Dashboard | Uber | Salário | TikTok.
//
// Integração com o Dashboard (obrigatória):
//   Receitas gerais = saldo da Uber (receitas − gastos dos registros diários) + Salário + TikTok (somente pagamentos recebidos)
//   Despesas gerais = somente a página geral de Despesas (personal_expenses do tipo "saida")
// Despesas do Uber e gastos do TikTok ficam apenas nas respectivas abas (o gasto do TikTok entra no lucro do Resumo).
// Comissão gerada no TikTok NÃO é receita: só vira dinheiro quando o pagamento cai na conta.

export const SALARY_RECEIPT_TYPES = [
  { value: "salario", label: "Salário" },
  { value: "vr", label: "VR (Vale-refeição)" },
  { value: "va", label: "VA (Vale-alimentação)" },
  { value: "vt", label: "VT (Vale-transporte)" },
  { value: "bonus", label: "Bônus" },
  { value: "comissao", label: "Comissão" },
  { value: "horas_extras", label: "Horas extras" },
  { value: "outros", label: "Outros" },
];

export const SALARY_RECURRENCES = [
  { value: "unica", label: "Única" },
  { value: "mensal", label: "Mensal" },
];

export function getSalaryTypeLabel(value) {
  return SALARY_RECEIPT_TYPES.find((item) => item.value === value)?.label || "Outros";
}

export function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export function getDaysInMonth(monthKey) {
  const [year, month] = String(monthKey || "").split("-").map(Number);
  if (!year || !month) return 31;
  return new Date(year, month, 0).getDate();
}

export function shiftMonth(monthKey, delta) {
  const [year, month] = String(monthKey || "").split("-").map(Number);
  const date = new Date(year, month - 1 + delta, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function normalizeSalaryReceipt(item = {}) {
  const date = String(item.date || "").slice(0, 10);
  return {
    id: Number(item.id),
    receipt_type: String(item.receipt_type || "outros"),
    amount: Number(item.amount) || 0,
    date,
    recurrence: item.recurrence === "mensal" ? "mensal" : "unica",
    recurrence_end_month: item.recurrence_end_month ? String(item.recurrence_end_month).slice(0, 7) : "",
    notes: String(item.notes || ""),
  };
}

// Recebimentos que valem para o mês: lançamentos únicos do mês + recorrências mensais ativas.
// Recorrências são projetadas (não duplicadas no banco), então cada valor conta uma única vez por mês.
export function getSalaryReceiptsForMonth(receipts = [], monthKey) {
  return receipts
    .map(normalizeSalaryReceipt)
    .filter((item) => {
      const startMonth = item.date.slice(0, 7);
      if (item.recurrence !== "mensal") return startMonth === monthKey;
      if (startMonth > monthKey) return false;
      return !item.recurrence_end_month || monthKey <= item.recurrence_end_month;
    })
    .map((item) => {
      const day = Math.min(Number(item.date.slice(8, 10)) || 1, getDaysInMonth(monthKey));
      return { ...item, month_date: `${monthKey}-${String(day).padStart(2, "0")}` };
    })
    .sort((left, right) => left.month_date.localeCompare(right.month_date) || left.id - right.id);
}

export function sumAmounts(items = [], key = "amount") {
  return roundMoney(items.reduce((sum, item) => sum + (Number(item[key]) || 0), 0));
}

// Total do mês por tipo de recebimento (na ordem oficial dos tipos). A soma dos tipos é igual ao total do mês.
export function getSalaryTotalsByType(receipts, monthKey) {
  const grouped = getSalaryReceiptsForMonth(receipts, monthKey).reduce((accumulator, item) => {
    accumulator[item.receipt_type] = roundMoney((accumulator[item.receipt_type] || 0) + item.amount);
    return accumulator;
  }, {});
  return SALARY_RECEIPT_TYPES.filter((type) => grouped[type.value]).map((type) => ({ ...type, total: grouped[type.value] }));
}

export function getSalaryTotalForMonth(receipts, monthKey) {
  return sumAmounts(getSalaryReceiptsForMonth(receipts, monthKey));
}

// ---- TikTok Shop ----
// Desempenho (vídeos, vendas, comissão gerada) NÃO é dinheiro. Só os pagamentos (o que caiu na conta) são receita.
// Paleta dos vendedores (validada para daltonismo/contraste; Laura = verde, Isabella = laranja).
export const TIKTOK_SELLER_COLORS = ["#16a34a", "#ea580c", "#2563eb", "#db2777", "#0891b2", "#7c3aed"];

const inMonth = (value, monthKey) => String(value || "").startsWith(monthKey);

// Receita do TikTok no mês = soma dos pagamentos pela data em que caíram. É o número do Dashboard.
export function getTikTokReceivedTotal(pagamentos = [], monthKey) {
  return sumAmounts(pagamentos.filter((item) => inMonth(item.data_recebimento, monthKey)), "valor");
}

// Divisão segura para as métricas por vídeo/por venda (sem vídeos ou sem vendas = sem métrica).
export function safeRatio(numerator, denominator, digits = 2) {
  if (!denominator) return null;
  const factor = 10 ** digits;
  return Math.round((Number(numerator) / Number(denominator)) * factor) / factor;
}

// Uma linha por vendedor (ativos + quem tem algo no mês): vídeos, vendas, comissão, gasto, recebido, a receber e lucro.
export function buildTikTokSellerRows(vendedores = [], registros = [], pagamentos = [], aReceber = [], monthKey) {
  const monthRegistros = registros.filter((item) => inMonth(item.data, monthKey));
  const monthPagamentos = pagamentos.filter((item) => inMonth(item.data_recebimento, monthKey));
  const aReceberById = new Map(aReceber.map((item) => [Number(item.vendedor_id), item]));

  return vendedores
    .map((vendedor) => {
      const own = monthRegistros.filter((item) => Number(item.vendedor_id) === vendedor.id);
      const ownPagamentos = monthPagamentos.filter((item) => Number(item.vendedor_id) === vendedor.id);
      const videos = own.reduce((sum, item) => sum + (Number(item.videos_postados) || 0), 0);
      const vendas = own.reduce((sum, item) => sum + (Number(item.vendas) || 0), 0);
      const comissao = sumAmounts(own, "comissao_gerada");
      const gasto = sumAmounts(own, "gasto");
      const recebido = sumAmounts(ownPagamentos, "valor");
      const receber = aReceberById.get(vendedor.id);
      return {
        vendedor,
        videos,
        vendas,
        vendasPorVideo: safeRatio(vendas, videos),
        comissao,
        comissaoPorVenda: safeRatio(comissao, vendas),
        gasto,
        recebido,
        aReceber: receber ? roundMoney(receber.a_receber) : 0,
        aReceberDesde: receber ? receber.desde : "",
        lucro: roundMoney(recebido - gasto),
        hasActivity: own.length > 0 || ownPagamentos.length > 0 || Boolean(receber),
      };
    })
    .filter((row) => row.vendedor.ativo || row.hasActivity);
}

// Totais do mês a partir das linhas por vendedor.
export function getTikTokMonthTotals(rows = []) {
  const videos = rows.reduce((sum, row) => sum + row.videos, 0);
  const vendas = rows.reduce((sum, row) => sum + row.vendas, 0);
  const comissao = sumAmounts(rows, "comissao");
  const gasto = sumAmounts(rows, "gasto");
  const recebido = sumAmounts(rows, "recebido");
  return {
    videos,
    vendas,
    vendasPorVideo: safeRatio(vendas, videos),
    comissao,
    comissaoPorVenda: safeRatio(comissao, vendas),
    gasto,
    recebido,
    aReceber: sumAmounts(rows, "aReceber"),
    lucro: roundMoney(recebido - gasto),
  };
}

// Barras dia a dia empilhadas por vendedor. dateKey/valueKey escolhem a série (comissão ou pagamentos).
export function buildTikTokDailyBars(vendedores = [], items = [], monthKey, dateKey, valueKey) {
  const byDay = new Map();
  items
    .filter((item) => inMonth(item[dateKey], monthKey))
    .forEach((item) => {
      const key = `${item[dateKey]}|${Number(item.vendedor_id)}`;
      byDay.set(key, roundMoney((byDay.get(key) || 0) + (Number(item[valueKey]) || 0)));
    });

  const days = Array.from({ length: getDaysInMonth(monthKey) }, (_, index) => {
    const day = String(index + 1).padStart(2, "0");
    const date = `${monthKey}-${day}`;
    const parts = vendedores
      .map((vendedor) => ({ vendedor, value: byDay.get(`${date}|${vendedor.id}`) || 0 }))
      .filter((part) => part.value > 0);
    return { date, label: `${day}/${monthKey.slice(5, 7)}`, parts, total: sumAmounts(parts, "value") };
  });
  const max = days.reduce((value, day) => Math.max(value, day.total), 0);
  return { days, max, total: sumAmounts(days, "total") };
}

// Histórico mês a mês: para cada mês (mais recente primeiro), linhas por vendedor + total do mês.
export function buildTikTokHistory(meses = [], linhas = [], vendedores = []) {
  const vendedorById = new Map(vendedores.map((vendedor) => [vendedor.id, vendedor]));
  return meses.map((mes) => {
    const rows = linhas
      .filter((linha) => linha.mes === mes)
      .map((linha) => ({
        ...linha,
        vendedor: vendedorById.get(Number(linha.vendedor_id)) || { id: Number(linha.vendedor_id), nome: "Vendedor removido", cor: "#64748b" },
      }))
      .sort((left, right) => left.vendedor.id - right.vendedor.id);
    const total = {
      recebido: sumAmounts(rows, "recebido"),
      comissao: sumAmounts(rows, "comissao"),
      videos: rows.reduce((sum, row) => sum + (Number(row.videos) || 0), 0),
      vendas: rows.reduce((sum, row) => sum + (Number(row.vendas) || 0), 0),
    };
    return { mes, rows, total };
  });
}

// Vídeos/vendas digitados: vazio = 0; só inteiros >= 0 (qualquer outra coisa = NaN).
export function parseIntegerInput(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return 0;
  return /^\d+$/.test(text) ? Number(text) : NaN;
}

// Converte o valor digitado para número. Aceita "55,10", "1.234,56" e "55.10".
export function parseMoneyInput(raw) {
  const text = String(raw ?? "").trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
  if (!text) return null;
  let normalized = text;
  if (text.includes(",")) normalized = text.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(text)) normalized = text.replace(/\./g, ""); // "1.234" = mil duzentos e trinta e quatro
  const value = Number(normalized);
  return Number.isFinite(value) && value >= 0 ? roundMoney(value) : NaN;
}

export function formatMoneyInput(value) {
  if (value === null || value === undefined || value === "") return "";
  return Number(value).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
