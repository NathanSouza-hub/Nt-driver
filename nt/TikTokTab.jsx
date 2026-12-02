import React, { useEffect, useMemo, useRef, useState } from "react";
import { FaArrowTrendUp, FaBagShopping, FaCircleArrowUp, FaHourglassHalf, FaVideo } from "react-icons/fa6";
import { currency, formatDate, getMonthLabel } from "./driver-data";
import { apiFetch } from "./http";
import SummaryCards from "./SummaryCards";
import { AreaSubTabs, AreaToast, areaFieldStyle, useToast } from "./SalaryTab";
import { ConfirmDialog } from "./expenses-shared";
import {
  TIKTOK_SELLER_COLORS,
  buildTikTokDailyBars,
  buildTikTokHistory,
  buildTikTokSellerRows,
  formatMoneyInput,
  getTikTokMonthTotals,
  parseIntegerInput,
  parseMoneyInput,
  shiftMonth,
} from "./finance-areas";

// Aba TikTok (TikTok Shop).
//   Lançamentos = desempenho do dia (vídeos, vendas, comissão gerada, gasto). NÃO é dinheiro.
//   Pagamentos  = o que caiu na conta. É a única receita do TikTok no Dashboard.
//   A receber   = comissão gerada − pagamentos (calculado pelo servidor a partir do 1º dia com comissão lançada).
const TIKTOK_SUBTABS = [
  { key: "lancamentos", label: "Lançamentos" },
  { key: "pagamentos", label: "Pagamentos" },
  { key: "resumo", label: "Resumo" },
  { key: "vendedores", label: "Vendedores" },
];

const NO_ITEMS = [];
const EMPTY_DAY_ROW = { videos_postados: "", vendas: "", comissao_gerada: "", gasto: "", gasto_descricao: "", obs: "" };

function getTodayKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function getDefaultDate(month) {
  const today = getTodayKey();
  return today.startsWith(month) ? today : `${month}-01`;
}

const formatInt = (value) => Number(value || 0).toLocaleString("pt-BR");
const formatRatio = (value) => (value === null || value === undefined ? "—" : Number(value).toLocaleString("pt-BR", { maximumFractionDigits: 2 }));
const sellerInitials = (name) => String(name || "?").trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();

function SellerAvatar({ vendedor, size = 28 }) {
  return (
    <span className="tiktok-avatar" style={{ background: vendedor.cor, width: size, height: size }} aria-hidden="true">
      {sellerInitials(vendedor.nome)}
    </span>
  );
}

function SellerName({ vendedor }) {
  return (
    <span className="tiktok-seller-cell">
      <SellerAvatar vendedor={vendedor} size={24} />
      <span>{vendedor.nome}</span>
      {!vendedor.ativo ? <small className="tiktok-inactive-tag">inativo</small> : null}
    </span>
  );
}

function MonthNav({ month, onMonthChange }) {
  return (
    <div className="tiktok-month-nav" aria-label="Navegação entre meses">
      <button type="button" className="tiktok-month-btn" onClick={() => onMonthChange(shiftMonth(month, -1))} aria-label="Mês anterior">‹</button>
      <strong className="tiktok-month-label">{getMonthLabel(month)}</strong>
      <button type="button" className="tiktok-month-btn" onClick={() => onMonthChange(shiftMonth(month, 1))} aria-label="Próximo mês">›</button>
    </div>
  );
}

function RowActions({ label, onEdit, onDelete, disabled }) {
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <button type="button" className="password-btn icon-action-btn" onClick={onEdit} title="Editar" aria-label={`Editar ${label}`}>✏️</button>
      <button type="button" className="logout-btn icon-action-btn" onClick={onDelete} disabled={disabled} title="Excluir" aria-label={`Excluir ${label}`}>🗑️</button>
    </div>
  );
}

// Barras dia a dia empilhadas por vendedor (HTML/CSS, sem biblioteca). Cada segmento tem o nome do vendedor no tooltip;
// a legenda e a tabela por vendedor garantem que a identidade nunca depende só da cor.
function DailyBarsChart({ title, bars, vendedores, emptyText }) {
  const legend = vendedores.filter((vendedor) => bars.days.some((day) => day.parts.some((part) => part.vendedor.id === vendedor.id)));
  return (
    <div className="card tiktok-chart-card">
      <div className="tiktok-chart-head">
        <h2>{title}</h2>
        <strong>{currency(bars.total)}</strong>
      </div>
      {bars.max <= 0 ? (
        <p style={{ margin: 0, color: "var(--muted)" }}>{emptyText}</p>
      ) : (
        <>
          {legend.length > 1 ? (
            <div className="tiktok-chart-legend">
              {legend.map((vendedor) => (
                <span key={vendedor.id}><i style={{ background: vendedor.cor }} />{vendedor.nome}</span>
              ))}
            </div>
          ) : null}
          <div className="tiktok-bars-scroll">
            <div className="tiktok-bars" role="img" aria-label={`${title}: total ${currency(bars.total)}`}>
              {bars.days.map((day) => {
                const tooltip = day.parts.length
                  ? `${day.label}\n${day.parts.map((part) => `${part.vendedor.nome}: ${currency(part.value)}`).join("\n")}${day.parts.length > 1 ? `\nTotal: ${currency(day.total)}` : ""}`
                  : `${day.label}: sem valores`;
                return (
                  <div key={day.date} className="tiktok-bar-col" title={tooltip}>
                    <div className="tiktok-bar-stack" style={{ height: `${(day.total / bars.max) * 100}%` }}>
                      {day.parts.map((part) => (
                        <span key={part.vendedor.id} style={{ background: part.vendedor.cor, flexGrow: part.value }} />
                      ))}
                    </div>
                    <small>{day.label.slice(0, 2)}</small>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export default function TikTokTab({ month, onMonthChange, data, isLoading, loadError, onReload }) {
  const [subTab, setSubTab] = useState("lancamentos");
  const [toast, showToast] = useToast();
  const [isSaving, setIsSaving] = useState(false);
  const [confirm, setConfirm] = useState(null);

  const vendedores = data.vendedores || NO_ITEMS;
  const registros = data.registros || NO_ITEMS;
  const pagamentos = data.pagamentos || NO_ITEMS;
  const aReceber = data.aReceber || NO_ITEMS;
  const ativos = useMemo(() => vendedores.filter((vendedor) => vendedor.ativo), [vendedores]);
  const vendedorById = useMemo(() => new Map(vendedores.map((vendedor) => [vendedor.id, vendedor])), [vendedores]);
  const sellerRows = useMemo(() => buildTikTokSellerRows(vendedores, registros, pagamentos, aReceber, month), [vendedores, registros, pagamentos, aReceber, month]);
  const totals = useMemo(() => getTikTokMonthTotals(sellerRows), [sellerRows]);
  const findVendedor = (id) => vendedorById.get(Number(id)) || { id: Number(id), nome: "Vendedor removido", cor: "#64748b", ativo: false };

  // Executa uma alteração, recarrega o mês (o "a receber" é calculado pelo servidor) e mostra o resultado.
  const runMutation = async (action, successMessage) => {
    setIsSaving(true);
    try {
      await action();
      await onReload();
      if (successMessage) showToast(successMessage);
      return true;
    } catch (error) {
      showToast(error.message, "error");
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const askDelete = (title, message, onConfirm) => setConfirm({ title, message, onConfirm });

  // ---------------- Lançamentos (desempenho do dia) ----------------
  const [dayDate, setDayDate] = useState(() => getDefaultDate(month));
  const [dayRows, setDayRows] = useState({});
  const dayFormRef = useRef(null);

  useEffect(() => {
    setDayDate((current) => (current.startsWith(month) ? current : getDefaultDate(month)));
  }, [month]);

  // Linhas do dia: vendedores ativos + quem já tem registro nesse dia (mesmo que tenha sido desativado depois).
  const dayRegistros = useMemo(() => registros.filter((item) => item.data === dayDate), [registros, dayDate]);
  const dayVendedores = useMemo(() => {
    const withRecord = new Set(dayRegistros.map((item) => item.vendedor_id));
    return vendedores.filter((vendedor) => vendedor.ativo || withRecord.has(vendedor.id));
  }, [vendedores, dayRegistros]);

  useEffect(() => {
    const next = {};
    dayVendedores.forEach((vendedor) => {
      const saved = dayRegistros.find((item) => item.vendedor_id === vendedor.id);
      next[vendedor.id] = saved
        ? {
          videos_postados: String(saved.videos_postados || ""),
          vendas: String(saved.vendas || ""),
          comissao_gerada: saved.comissao_gerada ? formatMoneyInput(saved.comissao_gerada) : "",
          gasto: saved.gasto ? formatMoneyInput(saved.gasto) : "",
          gasto_descricao: saved.gasto_descricao || "",
          obs: saved.obs || "",
        }
        : { ...EMPTY_DAY_ROW };
    });
    setDayRows(next);
  }, [dayVendedores, dayRegistros]);

  const changeDayDate = (value) => {
    if (!value) return;
    setDayDate(value);
    if (!value.startsWith(month)) onMonthChange(value.slice(0, 7));
  };

  const updateDayField = (vendedorId, field, value) => {
    setDayRows((current) => ({ ...current, [vendedorId]: { ...(current[vendedorId] || EMPTY_DAY_ROW), [field]: value } }));
  };

  const saveDay = async (event) => {
    event.preventDefault();
    const itens = [];
    for (const vendedor of dayVendedores) {
      const row = dayRows[vendedor.id] || EMPTY_DAY_ROW;
      const videos = parseIntegerInput(row.videos_postados);
      const vendas = parseIntegerInput(row.vendas);
      const comissao = parseMoneyInput(row.comissao_gerada);
      const gasto = parseMoneyInput(row.gasto);
      if (Number.isNaN(videos) || Number.isNaN(vendas)) {
        showToast(`${vendedor.nome}: vídeos e vendas devem ser números inteiros (0 ou mais).`, "error");
        return;
      }
      if (Number.isNaN(comissao) || Number.isNaN(gasto)) {
        showToast(`${vendedor.nome}: informe valores válidos, ex.: 12,50 (sem valores negativos).`, "error");
        return;
      }
      itens.push({
        vendedor_id: vendedor.id,
        videos_postados: videos,
        vendas,
        comissao_gerada: comissao || 0,
        gasto: gasto || 0,
        gasto_descricao: row.gasto_descricao,
        obs: row.obs,
      });
    }
    if (!itens.length) {
      showToast("Cadastre um vendedor ativo na aba Vendedores.", "error");
      return;
    }
    await runMutation(
      () => apiFetch("/api/tiktok/registros/dia", { method: "PUT", body: JSON.stringify({ data: dayDate, itens }) }),
      `Desempenho de ${formatDate(dayDate)} salvo.`
    );
  };

  const editRegistro = (registro) => {
    setDayDate(registro.data);
    dayFormRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const deleteRegistro = (registro) => {
    const vendedor = findVendedor(registro.vendedor_id);
    askDelete("Excluir registro", `Excluir o desempenho de ${vendedor.nome} em ${formatDate(registro.data)}?`, () =>
      runMutation(() => apiFetch(`/api/tiktok/registros/${registro.id}`, { method: "DELETE" }), "Registro excluído.")
    );
  };

  // ---------------- Pagamentos ----------------
  const createEmptyPayment = () => ({ data_recebimento: getDefaultDate(month), vendedor_id: ativos.length === 1 ? String(ativos[0].id) : "", valor: "", obs: "" });
  const [paymentForm, setPaymentForm] = useState(createEmptyPayment);
  const [editingPaymentId, setEditingPaymentId] = useState(null);
  const paymentFormRef = useRef(null);

  useEffect(() => {
    if (!editingPaymentId) setPaymentForm((current) => ({ ...current, data_recebimento: getDefaultDate(month) }));
  }, [month, editingPaymentId]);

  const resetPaymentForm = () => {
    setEditingPaymentId(null);
    setPaymentForm(createEmptyPayment());
  };

  const savePayment = async (event) => {
    event.preventDefault();
    const valor = parseMoneyInput(paymentForm.valor);
    if (!paymentForm.vendedor_id) {
      showToast("Selecione o vendedor.", "error");
      return;
    }
    if (valor === null || Number.isNaN(valor) || valor <= 0) {
      showToast("Informe um valor maior que zero, ex.: 30,20.", "error");
      return;
    }
    const payload = JSON.stringify({ ...paymentForm, vendedor_id: Number(paymentForm.vendedor_id), valor });
    const ok = await runMutation(
      () => (editingPaymentId
        ? apiFetch(`/api/tiktok/pagamentos/${editingPaymentId}`, { method: "PUT", body: payload })
        : apiFetch("/api/tiktok/pagamentos", { method: "POST", body: payload })),
      editingPaymentId ? "Pagamento atualizado." : "Pagamento adicionado."
    );
    if (ok) resetPaymentForm();
  };

  const editPayment = (pagamento) => {
    setEditingPaymentId(pagamento.id);
    setPaymentForm({
      data_recebimento: pagamento.data_recebimento,
      vendedor_id: String(pagamento.vendedor_id),
      valor: formatMoneyInput(pagamento.valor),
      obs: pagamento.obs || "",
    });
    paymentFormRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const deletePayment = (pagamento) => {
    const vendedor = findVendedor(pagamento.vendedor_id);
    askDelete("Excluir pagamento", `Excluir o pagamento de ${currency(pagamento.valor)} de ${vendedor.nome} (${formatDate(pagamento.data_recebimento)})?`, async () => {
      const ok = await runMutation(() => apiFetch(`/api/tiktok/pagamentos/${pagamento.id}`, { method: "DELETE" }), "Pagamento excluído.");
      if (ok && editingPaymentId === pagamento.id) resetPaymentForm();
    });
  };

  // Vendedores que podem aparecer no seletor de pagamento: ativos + o do pagamento em edição.
  const paymentVendedores = vendedores.filter((vendedor) => vendedor.ativo || String(vendedor.id) === paymentForm.vendedor_id);

  // ---------------- Resumo: gráficos e histórico ----------------
  const commissionBars = useMemo(() => buildTikTokDailyBars(vendedores, registros, month, "data", "comissao_gerada"), [vendedores, registros, month]);
  const paymentBars = useMemo(() => buildTikTokDailyBars(vendedores, pagamentos, month, "data_recebimento", "valor"), [vendedores, pagamentos, month]);
  const [history, setHistory] = useState({ mes: "", meses: [], linhas: [], loading: false, error: "" });

  useEffect(() => {
    if (subTab !== "resumo") return undefined;
    let active = true;
    setHistory((current) => ({ ...current, loading: true, error: "" }));
    apiFetch(`/api/tiktok/historico/${encodeURIComponent(month)}`)
      .then((payload) => active && setHistory({ mes: month, meses: payload.meses || [], linhas: payload.linhas || [], loading: false, error: "" }))
      .catch((error) => active && setHistory((current) => ({ ...current, loading: false, error: error.message })));
    return () => {
      active = false;
    };
  }, [subTab, month, data]);

  const historyRows = useMemo(() => buildTikTokHistory(history.meses, history.linhas, vendedores), [history, vendedores]);

  // ---------------- Vendedores ----------------
  const nextColor = TIKTOK_SELLER_COLORS[vendedores.length % TIKTOK_SELLER_COLORS.length];
  const [newSeller, setNewSeller] = useState({ nome: "", cor: "" });
  const [sellerDrafts, setSellerDrafts] = useState({});

  const addSeller = async (event) => {
    event.preventDefault();
    const nome = newSeller.nome.trim();
    if (!nome) {
      showToast("Informe o nome do vendedor.", "error");
      return;
    }
    const ok = await runMutation(
      () => apiFetch("/api/tiktok/vendedores", { method: "POST", body: JSON.stringify({ nome, cor: newSeller.cor || nextColor }) }),
      `${nome} adicionado.`
    );
    if (ok) setNewSeller({ nome: "", cor: "" });
  };

  const sellerDraft = (vendedor) => sellerDrafts[vendedor.id] || { nome: vendedor.nome, cor: vendedor.cor };
  const updateSellerDraft = (vendedor, field, value) => {
    setSellerDrafts((current) => ({ ...current, [vendedor.id]: { ...sellerDraft(vendedor), [field]: value } }));
  };

  const saveSeller = async (vendedor) => {
    const draft = sellerDraft(vendedor);
    if (!draft.nome.trim()) {
      showToast("Informe o nome do vendedor.", "error");
      return;
    }
    const ok = await runMutation(
      () => apiFetch(`/api/tiktok/vendedores/${vendedor.id}`, { method: "PATCH", body: JSON.stringify({ nome: draft.nome.trim(), cor: draft.cor }) }),
      "Vendedor atualizado."
    );
    if (ok) setSellerDrafts((current) => {
      const next = { ...current };
      delete next[vendedor.id];
      return next;
    });
  };

  const toggleSeller = (vendedor) => runMutation(
    () => apiFetch(`/api/tiktok/vendedores/${vendedor.id}`, { method: "PATCH", body: JSON.stringify({ ativo: !vendedor.ativo }) }),
    vendedor.ativo ? `${vendedor.nome} desativado.` : `${vendedor.nome} reativado.`
  );

  const deleteSeller = (vendedor) => {
    askDelete("Excluir vendedor", `Excluir ${vendedor.nome}? Esta ação não pode ser desfeita.`, () =>
      runMutation(() => apiFetch(`/api/tiktok/vendedores/${vendedor.id}`, { method: "DELETE" }), `${vendedor.nome} excluído.`)
    );
  };

  const aReceberHint = aReceber.length ? "Comissão gerada − pagamentos" : "Lance a comissão para calcular";

  return (
    <>
      <AreaToast toast={toast} />

      {confirm ? (
        <ConfirmDialog
          title={confirm.title}
          message={confirm.message}
          busy={isSaving}
          onClose={() => setConfirm(null)}
          actions={[{
            label: "Excluir",
            tone: "danger",
            onClick: async () => {
              await confirm.onConfirm();
              setConfirm(null);
            },
          }]}
        />
      ) : null}

      <div className="tiktok-sheet-toolbar">
        <MonthNav month={month} onMonthChange={onMonthChange} />
      </div>

      <AreaSubTabs tabs={TIKTOK_SUBTABS} active={subTab} onChange={setSubTab} label="Seções do TikTok" />

      {loadError ? (
        <p className="dashboard-source-warning" role="alert">
          Não foi possível carregar o TikTok: {loadError}{" "}
          <button type="button" className="ghost-button" onClick={onReload}>Tentar de novo</button>
        </p>
      ) : null}

      {subTab === "lancamentos" ? (
        <>
          <div className="card area-form-card" ref={dayFormRef}>
            <div className="area-form-header">
              <strong>Desempenho do dia</strong>
              <p>Vídeos, vendas e comissão gerada não são dinheiro ainda: só os pagamentos entram nas receitas.</p>
            </div>
            <form onSubmit={saveDay} className="tiktok-day-form">
              <div className="area-field tiktok-day-date">
                <label htmlFor="tiktok-day-date">Data</label>
                <input id="tiktok-day-date" type="date" style={areaFieldStyle} value={dayDate} onChange={(event) => changeDayDate(event.target.value)} required />
              </div>

              {dayVendedores.length ? (
                <div className="area-table-wrap">
                  <table className="personal-table area-table tiktok-day-table">
                    <thead>
                      <tr>
                        <th>Vendedor</th>
                        <th>Vídeos</th>
                        <th>Vendas</th>
                        <th>Comissão gerada</th>
                        <th>Gasto</th>
                        <th>Descrição do gasto</th>
                        <th>Observação</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dayVendedores.map((vendedor) => {
                        const row = dayRows[vendedor.id] || EMPTY_DAY_ROW;
                        const field = (name, label, props) => (
                          <input
                            style={areaFieldStyle}
                            value={row[name]}
                            onChange={(event) => updateDayField(vendedor.id, name, event.target.value)}
                            aria-label={`${label} de ${vendedor.nome}`}
                            {...props}
                          />
                        );
                        return (
                          <tr key={vendedor.id}>
                            <td><SellerName vendedor={vendedor} /></td>
                            <td>{field("videos_postados", "Vídeos postados", { inputMode: "numeric", placeholder: "0", className: "tiktok-num-input" })}</td>
                            <td>{field("vendas", "Vendas", { inputMode: "numeric", placeholder: "0", className: "tiktok-num-input" })}</td>
                            <td>{field("comissao_gerada", "Comissão gerada", { inputMode: "decimal", placeholder: "0,00", className: "tiktok-money-input" })}</td>
                            <td>{field("gasto", "Gasto", { inputMode: "decimal", placeholder: "0,00", className: "tiktok-money-input" })}</td>
                            <td>{field("gasto_descricao", "Descrição do gasto", { maxLength: 120, placeholder: "Ex.: créditos Google Flow" })}</td>
                            <td>{field("obs", "Observação", { maxLength: 300, placeholder: "Opcional" })}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p style={{ margin: 0, color: "var(--muted)" }}>Nenhum vendedor ativo. Cadastre na aba Vendedores.</p>
              )}

              <div className="area-form-actions">
                <button type="submit" className="auth-submit" disabled={isSaving || !dayVendedores.length}>
                  {isSaving ? "Salvando..." : `Salvar ${formatDate(dayDate)}`}
                </button>
              </div>
              <p className="area-form-note">Salvar de novo o mesmo dia atualiza os valores. Linha toda em branco remove o registro do vendedor nesse dia.</p>
            </form>
          </div>

          <div className="card">
            <h2>Registros de {getMonthLabel(month)}</h2>
            <div className="area-table-wrap">
              <table className="personal-table area-table">
                <thead>
                  <tr>
                    <th>Data</th>
                    <th>Vendedor</th>
                    <th>Vídeos</th>
                    <th>Vendas</th>
                    <th>Comissão</th>
                    <th>Gasto</th>
                    <th>Observação</th>
                    <th>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {isLoading && !registros.length ? (
                    <tr><td colSpan="8" style={{ textAlign: "center" }}>Carregando registros...</td></tr>
                  ) : registros.length ? (
                    registros.map((registro) => {
                      const vendedor = findVendedor(registro.vendedor_id);
                      return (
                        <tr key={registro.id} className={registro.data === dayDate ? "is-current" : ""}>
                          <td>{formatDate(registro.data)}</td>
                          <td><SellerName vendedor={vendedor} /></td>
                          <td>{formatInt(registro.videos_postados)}</td>
                          <td>{formatInt(registro.vendas)}</td>
                          <td>{currency(registro.comissao_gerada)}</td>
                          <td>{registro.gasto ? `${currency(registro.gasto)}${registro.gasto_descricao ? ` · ${registro.gasto_descricao}` : ""}` : "-"}</td>
                          <td>{registro.obs || "-"}</td>
                          <td>
                            <RowActions
                              label={`registro de ${vendedor.nome} em ${formatDate(registro.data)}`}
                              onEdit={() => editRegistro(registro)}
                              onDelete={() => deleteRegistro(registro)}
                              disabled={isSaving}
                            />
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr><td colSpan="8" style={{ textAlign: "center" }}>Nenhum registro de desempenho neste mês.</td></tr>
                  )}
                </tbody>
                {registros.length ? (
                  <tfoot>
                    <tr>
                      <td colSpan="2">Total do mês</td>
                      <td>{formatInt(totals.videos)}</td>
                      <td>{formatInt(totals.vendas)}</td>
                      <td>{currency(totals.comissao)}</td>
                      <td>{currency(totals.gasto)}</td>
                      <td colSpan="2" />
                    </tr>
                  </tfoot>
                ) : null}
              </table>
            </div>
          </div>
        </>
      ) : null}

      {subTab === "pagamentos" ? (
        <>
          <SummaryCards className="tiktok-summary-cards"
            cards={[
              { label: "Recebido no mês", value: totals.recebido, tone: "card-green", icon: FaCircleArrowUp, hint: "Entra nas receitas do Dashboard" },
              { label: "A receber (acumulado)", value: totals.aReceber, tone: "card-blue", icon: FaHourglassHalf, hint: aReceberHint },
            ]}
          />

          {sellerRows.length ? (
            <div className="card">
              <h2>Por vendedor</h2>
              <div className="area-table-wrap">
                <table className="personal-table area-table area-table-compact">
                  <thead>
                    <tr>
                      <th>Vendedor</th>
                      <th>Recebido no mês</th>
                      <th>A receber</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sellerRows.map((row) => (
                      <tr key={row.vendedor.id}>
                        <td><SellerName vendedor={row.vendedor} /></td>
                        <td>{currency(row.recebido)}</td>
                        <td>
                          {currency(row.aReceber)}
                          {row.aReceberDesde ? <small className="tiktok-muted"> desde {formatDate(row.aReceberDesde)}</small> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td>Total</td>
                      <td>{currency(totals.recebido)}</td>
                      <td>{currency(totals.aReceber)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          ) : null}

          <div className="card area-form-card" ref={paymentFormRef}>
            <div className="area-form-header">
              <strong>{editingPaymentId ? "Editar pagamento" : "Novo pagamento"}</strong>
              <p>Dinheiro que caiu na conta (normalmente às quartas-feiras), separado por vendedor.</p>
            </div>
            <form className="area-form-grid" onSubmit={savePayment}>
              <div className="area-field">
                <label htmlFor="tiktok-payment-date">Data que caiu</label>
                <input
                  id="tiktok-payment-date"
                  type="date"
                  style={areaFieldStyle}
                  value={paymentForm.data_recebimento}
                  onChange={(event) => setPaymentForm((current) => ({ ...current, data_recebimento: event.target.value }))}
                  required
                />
              </div>
              <div className="area-field">
                <label htmlFor="tiktok-payment-seller">Vendedor</label>
                <select
                  id="tiktok-payment-seller"
                  style={areaFieldStyle}
                  value={paymentForm.vendedor_id}
                  onChange={(event) => setPaymentForm((current) => ({ ...current, vendedor_id: event.target.value }))}
                  required
                >
                  <option value="">Selecione</option>
                  {paymentVendedores.map((vendedor) => (
                    <option key={vendedor.id} value={vendedor.id}>{vendedor.nome}{vendedor.ativo ? "" : " (inativo)"}</option>
                  ))}
                </select>
              </div>
              <div className="area-field">
                <label htmlFor="tiktok-payment-value">Valor</label>
                <input
                  id="tiktok-payment-value"
                  inputMode="decimal"
                  placeholder="0,00"
                  style={areaFieldStyle}
                  value={paymentForm.valor}
                  onChange={(event) => setPaymentForm((current) => ({ ...current, valor: event.target.value }))}
                  required
                />
              </div>
              <div className="area-field area-field-wide">
                <label htmlFor="tiktok-payment-obs">Observação (opcional)</label>
                <input
                  id="tiktok-payment-obs"
                  style={areaFieldStyle}
                  maxLength={300}
                  value={paymentForm.obs}
                  onChange={(event) => setPaymentForm((current) => ({ ...current, obs: event.target.value }))}
                />
              </div>
              <div className="area-form-actions">
                <button type="submit" className="auth-submit" disabled={isSaving}>
                  {isSaving ? "Salvando..." : editingPaymentId ? "Salvar alterações" : "Adicionar pagamento"}
                </button>
                {editingPaymentId ? <button type="button" className="auth-outline-button" onClick={resetPaymentForm}>Cancelar</button> : null}
              </div>
            </form>
          </div>

          <div className="card">
            <h2>Pagamentos de {getMonthLabel(month)}</h2>
            <div className="area-table-wrap">
              <table className="personal-table area-table">
                <thead>
                  <tr>
                    <th>Data</th>
                    <th>Vendedor</th>
                    <th>Valor</th>
                    <th>Observação</th>
                    <th>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {isLoading && !pagamentos.length ? (
                    <tr><td colSpan="5" style={{ textAlign: "center" }}>Carregando pagamentos...</td></tr>
                  ) : pagamentos.length ? (
                    pagamentos.map((pagamento) => {
                      const vendedor = findVendedor(pagamento.vendedor_id);
                      return (
                        <tr key={pagamento.id} className={pagamento.id === editingPaymentId ? "is-current" : ""}>
                          <td>{formatDate(pagamento.data_recebimento)}</td>
                          <td><SellerName vendedor={vendedor} /></td>
                          <td>{currency(pagamento.valor)}</td>
                          <td>{pagamento.obs || "-"}</td>
                          <td>
                            <RowActions
                              label={`pagamento de ${vendedor.nome} em ${formatDate(pagamento.data_recebimento)}`}
                              onEdit={() => editPayment(pagamento)}
                              onDelete={() => deletePayment(pagamento)}
                              disabled={isSaving}
                            />
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr><td colSpan="5" style={{ textAlign: "center" }}>Nenhum pagamento neste mês.</td></tr>
                  )}
                </tbody>
                {pagamentos.length ? (
                  <tfoot>
                    <tr>
                      <td colSpan="2">Total do mês</td>
                      <td>{currency(totals.recebido)}</td>
                      <td colSpan="2" />
                    </tr>
                  </tfoot>
                ) : null}
              </table>
            </div>
          </div>
        </>
      ) : null}

      {subTab === "resumo" ? (
        <>
          <SummaryCards
            className="tiktok-summary-cards"
            cards={[
              { label: "Recebido no mês", value: totals.recebido, tone: "card-green", icon: FaCircleArrowUp, hint: "Só pagamentos · vai para o Dashboard" },
              { label: "Comissão gerada no mês", value: totals.comissao, tone: "card-blue", icon: FaArrowTrendUp, hint: "Ainda não é dinheiro" },
              { label: "A receber (acumulado)", value: totals.aReceber, tone: "card-blue", icon: FaHourglassHalf, hint: aReceberHint },
              { label: "Vídeos postados no mês", value: totals.videos, display: formatInt(totals.videos), tone: "card-blue", icon: FaVideo },
              { label: "Vendas no mês", value: totals.vendas, display: formatInt(totals.vendas), tone: "card-blue", icon: FaBagShopping, hint: `${formatRatio(totals.vendasPorVideo)} por vídeo` },
            ]}
          />

          <div className="card">
            <h2>Por vendedor · {getMonthLabel(month)}</h2>
            <div className="area-table-wrap">
              <table className="personal-table area-table tiktok-seller-table">
                <thead>
                  <tr>
                    <th>Vendedor</th>
                    <th>Vídeos</th>
                    <th>Vendas</th>
                    <th>Vendas/vídeo</th>
                    <th>Comissão gerada</th>
                    <th>Comissão/venda</th>
                    <th>Gasto</th>
                    <th>Recebido no mês</th>
                    <th>A receber</th>
                    <th>Lucro</th>
                  </tr>
                </thead>
                <tbody>
                  {sellerRows.length ? (
                    sellerRows.map((row) => (
                      <tr key={row.vendedor.id}>
                        <td><SellerName vendedor={row.vendedor} /></td>
                        <td>{formatInt(row.videos)}</td>
                        <td>{formatInt(row.vendas)}</td>
                        <td>{formatRatio(row.vendasPorVideo)}</td>
                        <td>{currency(row.comissao)}</td>
                        <td>{row.comissaoPorVenda === null ? "—" : currency(row.comissaoPorVenda)}</td>
                        <td>{currency(row.gasto)}</td>
                        <td>{currency(row.recebido)}</td>
                        <td>{currency(row.aReceber)}</td>
                        <td className={row.lucro < 0 ? "tiktok-negative" : ""}>{currency(row.lucro)}</td>
                      </tr>
                    ))
                  ) : (
                    <tr><td colSpan="10" style={{ textAlign: "center" }}>Nenhum vendedor cadastrado.</td></tr>
                  )}
                </tbody>
                {sellerRows.length ? (
                  <tfoot>
                    <tr>
                      <td>Total</td>
                      <td>{formatInt(totals.videos)}</td>
                      <td>{formatInt(totals.vendas)}</td>
                      <td>{formatRatio(totals.vendasPorVideo)}</td>
                      <td>{currency(totals.comissao)}</td>
                      <td>{totals.comissaoPorVenda === null ? "—" : currency(totals.comissaoPorVenda)}</td>
                      <td>{currency(totals.gasto)}</td>
                      <td>{currency(totals.recebido)}</td>
                      <td>{currency(totals.aReceber)}</td>
                      <td>{currency(totals.lucro)}</td>
                    </tr>
                  </tfoot>
                ) : null}
              </table>
            </div>
            <p className="area-form-note">Lucro = recebido no mês − gasto. O gasto do TikTok aparece só aqui, não nas despesas gerais.</p>
          </div>

          <div className="area-two-columns">
            <DailyBarsChart title="Comissão gerada por dia" bars={commissionBars} vendedores={vendedores} emptyText="Sem comissão lançada neste mês." />
            <DailyBarsChart title="Pagamentos recebidos por dia" bars={paymentBars} vendedores={vendedores} emptyText="Sem pagamentos neste mês." />
          </div>

          <div className="card">
            <h2>Histórico (últimos 12 meses)</h2>
            {history.error ? <p className="dashboard-source-warning" role="alert">Não foi possível carregar o histórico: {history.error}</p> : null}
            <div className="area-table-wrap">
              <table className="personal-table area-table tiktok-history-table">
                <thead>
                  <tr>
                    <th>Mês</th>
                    <th>Vendedor</th>
                    <th>Recebido</th>
                    <th>Comissão gerada</th>
                    <th>Vídeos</th>
                    <th>Vendas</th>
                  </tr>
                </thead>
                <tbody>
                  {history.loading && !historyRows.length ? (
                    <tr><td colSpan="6" style={{ textAlign: "center" }}>Carregando histórico...</td></tr>
                  ) : (
                    historyRows.map((item) => {
                      const isCurrent = item.mes === month;
                      if (!item.rows.length) {
                        return (
                          <tr key={item.mes} className={isCurrent ? "is-current" : ""}>
                            <td className="area-month-cell">{getMonthLabel(item.mes)}</td>
                            <td colSpan="5" style={{ color: "var(--muted)" }}>Sem lançamentos</td>
                          </tr>
                        );
                      }
                      return (
                        <React.Fragment key={item.mes}>
                          {item.rows.map((row, index) => (
                            <tr key={`${item.mes}-${row.vendedor.id}`} className={isCurrent ? "is-current" : ""}>
                              {index === 0 ? <td className="area-month-cell" rowSpan={item.rows.length + 1}>{getMonthLabel(item.mes)}</td> : null}
                              <td><SellerName vendedor={row.vendedor} /></td>
                              <td>{currency(row.recebido)}</td>
                              <td>{currency(row.comissao)}</td>
                              <td>{formatInt(row.videos)}</td>
                              <td>{formatInt(row.vendas)}</td>
                            </tr>
                          ))}
                          <tr className={`tiktok-history-total${isCurrent ? " is-current" : ""}`}>
                            <td>Total do mês</td>
                            <td>{currency(item.total.recebido)}</td>
                            <td>{currency(item.total.comissao)}</td>
                            <td>{formatInt(item.total.videos)}</td>
                            <td>{formatInt(item.total.vendas)}</td>
                          </tr>
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : null}

      {subTab === "vendedores" ? (
        <>
          <div className="card area-form-card">
            <div className="area-form-header">
              <strong>Novo vendedor</strong>
              <p>Vendedor com lançamentos não pode ser excluído, só desativado (o histórico é preservado).</p>
            </div>
            <form className="area-form-grid" onSubmit={addSeller}>
              <div className="area-field">
                <label htmlFor="tiktok-new-seller">Nome</label>
                <input
                  id="tiktok-new-seller"
                  style={areaFieldStyle}
                  maxLength={60}
                  placeholder="Ex.: Laura"
                  value={newSeller.nome}
                  onChange={(event) => setNewSeller((current) => ({ ...current, nome: event.target.value }))}
                />
              </div>
              <div className="area-field">
                <label htmlFor="tiktok-new-seller-color">Cor</label>
                <input
                  id="tiktok-new-seller-color"
                  type="color"
                  className="tiktok-color-input"
                  value={newSeller.cor || nextColor}
                  onChange={(event) => setNewSeller((current) => ({ ...current, cor: event.target.value }))}
                />
              </div>
              <div className="area-form-actions">
                <button type="submit" className="auth-submit" disabled={isSaving}>Adicionar vendedor</button>
              </div>
            </form>
          </div>

          <div className="card">
            <h2>Vendedores</h2>
            <div className="area-table-wrap">
              <table className="personal-table area-table tiktok-sellers-table">
                <thead>
                  <tr>
                    <th>Cor</th>
                    <th>Nome</th>
                    <th>Situação</th>
                    <th>Lançamentos</th>
                    <th>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {vendedores.length ? (
                    vendedores.map((vendedor) => {
                      const draft = sellerDraft(vendedor);
                      const changed = draft.nome.trim() !== vendedor.nome || draft.cor !== vendedor.cor;
                      return (
                        <tr key={vendedor.id}>
                          <td>
                            <input
                              type="color"
                              className="tiktok-color-input"
                              value={draft.cor}
                              onChange={(event) => updateSellerDraft(vendedor, "cor", event.target.value)}
                              aria-label={`Cor de ${vendedor.nome}`}
                            />
                          </td>
                          <td>
                            <input
                              style={areaFieldStyle}
                              maxLength={60}
                              value={draft.nome}
                              onChange={(event) => updateSellerDraft(vendedor, "nome", event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === "Enter" && changed) saveSeller(vendedor);
                              }}
                              aria-label={`Nome de ${vendedor.nome}`}
                            />
                          </td>
                          <td>
                            <span className={`status-pill ${vendedor.ativo ? "paid" : "pending"}`}>{vendedor.ativo ? "Ativo" : "Inativo"}</span>
                          </td>
                          <td>{formatInt(vendedor.lancamentos)}</td>
                          <td>
                            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                              <button type="button" className="auth-submit tiktok-small-btn" disabled={!changed || isSaving} onClick={() => saveSeller(vendedor)}>
                                Salvar
                              </button>
                              <button type="button" className="auth-outline-button tiktok-small-btn" disabled={isSaving} onClick={() => toggleSeller(vendedor)}>
                                {vendedor.ativo ? "Desativar" : "Ativar"}
                              </button>
                              <button
                                type="button"
                                className="logout-btn icon-action-btn"
                                disabled={isSaving || vendedor.lancamentos > 0}
                                onClick={() => deleteSeller(vendedor)}
                                title={vendedor.lancamentos > 0 ? "Tem lançamentos: só é possível desativar" : "Excluir"}
                                aria-label={`Excluir ${vendedor.nome}`}
                              >
                                🗑️
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr><td colSpan="5" style={{ textAlign: "center" }}>{isLoading ? "Carregando..." : "Nenhum vendedor cadastrado."}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : null}
    </>
  );
}
