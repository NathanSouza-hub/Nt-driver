// Regras financeiras das abas Dashboard | Uber | Salário | TikTok.
//
// Integração com o Dashboard (obrigatória):
//   Receitas gerais = saldo da Uber (receitas − gastos dos registros diários) + Salário + TikTok (somente pagamentos recebidos)
//   Despesas gerais = somente a página geral de Despesas (personal_expenses do tipo "saida")
// Despesas do Uber ficam apenas na aba Uber.
// Comissão estimada do TikTok NÃO é receita: só o pagamento que caiu na conta entra no Dashboard.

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
// Dois controles independentes:
//   Comissão estimada (registros): acompanha o desempenho. NÃO é dinheiro.
//   Recebido (pagamentos): o que caiu na conta. É a receita do TikTok no Dashboard.
// Os recebimentos NUNCA são subtraídos da comissão estimada (não existe saldo "a receber").
// Paleta dos vendedores (validada para daltonismo/contraste; Laura = verde, Isabella = laranja).
export const TIKTOK_SELLER_COLORS = ["#16a34a", "#ea580c", "#2563eb", "#db2777", "#0891b2", "#7c3aed"];

const inMonth = (value, monthKey) => String(value || "").startsWith(monthKey);

// Receita do TikTok no mês = soma dos pagamentos pela data em que caíram. É o número do Dashboard.
export function getTikTokReceivedTotal(pagamentos = [], monthKey) {
  return sumAmounts(pagamentos.filter((item) => inMonth(item.data_recebimento, monthKey)), "valor");
}

// Comissão estimada do mês = soma da comissão lançada nos registros de desempenho.
export function getTikTokEstimatedCommission(registros = [], monthKey) {
  return sumAmounts(registros.filter((item) => inMonth(item.data, monthKey)), "comissao_gerada");
}

// Uma linha por vendedor (ativos + quem tem algo no mês): vídeos, vendas, comissão estimada e recebido.
// Comissão e recebido são somados separadamente; um nunca altera o outro.
export function buildTikTokSellerRows(vendedores = [], registros = [], pagamentos = [], monthKey) {
  const monthRegistros = registros.filter((item) => inMonth(item.data, monthKey));
  const monthPagamentos = pagamentos.filter((item) => inMonth(item.data_recebimento, monthKey));

  return vendedores
    .map((vendedor) => {
      const own = monthRegistros.filter((item) => Number(item.vendedor_id) === vendedor.id);
      const ownPagamentos = monthPagamentos.filter((item) => Number(item.vendedor_id) === vendedor.id);
      return {
        vendedor,
        videos: own.reduce((sum, item) => sum + (Number(item.videos_postados) || 0), 0),
        vendas: own.reduce((sum, item) => sum + (Number(item.vendas) || 0), 0),
        comissao: sumAmounts(own, "comissao_gerada"),
        recebido: sumAmounts(ownPagamentos, "valor"),
        hasActivity: own.length > 0 || ownPagamentos.length > 0,
      };
    })
    .filter((row) => row.vendedor.ativo || row.hasActivity);
}

// Totais do mês a partir das linhas por vendedor.
export function getTikTokMonthTotals(rows = []) {
  return {
    videos: rows.reduce((sum, row) => sum + row.videos, 0),
    vendas: rows.reduce((sum, row) => sum + row.vendas, 0),
    comissao: sumAmounts(rows, "comissao"),
    recebido: sumAmounts(rows, "recebido"),
  };
}

// Planilha mensal de lançamentos: uma linha por dia do mês (inclusive dias vazios) e um grupo de colunas por vendedor.
// Colunas = vendedores ativos + inativos/desconhecidos que têm lançamento no mês. Só soma registros reais do mês:
// dias vazios ficam sem registro (nada é criado para preenchê-los).
export function buildTikTokDailySheet(vendedores = [], registros = [], monthKey) {
  const monthRegistros = registros.filter((item) => inMonth(item.data, monthKey));
  const withRecords = new Set(monthRegistros.map((item) => Number(item.vendedor_id)));
  const columns = vendedores.filter((vendedor) => vendedor.ativo || withRecords.has(vendedor.id));
  const known = new Set(vendedores.map((vendedor) => vendedor.id));
  withRecords.forEach((id) => {
    if (!known.has(id)) columns.push({ id, nome: "Vendedor removido", cor: "#64748b", ativo: false });
  });

  const emptyTotal = () => ({ videos: 0, vendas: 0, comissao: 0 });
  const addTo = (total, item) => {
    total.videos += Number(item.videos_postados) || 0;
    total.vendas += Number(item.vendas) || 0;
    total.comissao = roundMoney(total.comissao + (Number(item.comissao_gerada) || 0));
  };

  const [year, month] = String(monthKey).split("-").map(Number);
  const days = Array.from({ length: getDaysInMonth(monthKey) }, (_, index) => ({
    day: index + 1,
    date: `${monthKey}-${String(index + 1).padStart(2, "0")}`,
    weekday: new Date(year, month - 1, index + 1).getDay(),
    records: {},
    total: emptyTotal(),
    hasActivity: false,
  }));
  const sellerTotals = Object.fromEntries(columns.map((vendedor) => [vendedor.id, emptyTotal()]));
  const monthTotal = emptyTotal();

  monthRegistros.forEach((item) => {
    const day = days[Number(String(item.data).slice(8, 10)) - 1];
    if (!day) return;
    const sellerId = Number(item.vendedor_id);
    if (!day.records[sellerId]) day.records[sellerId] = item;
    day.hasActivity = true;
    addTo(day.total, item);
    addTo(sellerTotals[sellerId], item);
    addTo(monthTotal, item);
  });

  return { columns, days, sellerTotals, monthTotal };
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
