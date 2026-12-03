import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  FaArrowTrendUp,
  FaCheck,
  FaChartSimple,
  FaCircleArrowUp,
  FaClipboardList,
  FaPen,
  FaPlus,
  FaTrashCan,
  FaUserPlus,
  FaUsers,
  FaWallet,
  FaXmark,
} from "react-icons/fa6";
import { currency, formatDate, getMonthLabel } from "./driver-data";
import { apiFetch } from "./http";
import SummaryCards from "./SummaryCards";
import { AreaSubTabs, AreaToast, areaFieldStyle, useToast } from "./SalaryTab";
import { ConfirmDialog } from "./expenses-shared";
import {
  TIKTOK_SELLER_COLORS,
  buildTikTokSellerRows,
  formatMoneyInput,
  getDaysInMonth,
  getTikTokMonthTotals,
  parseIntegerInput,
  parseMoneyInput,
  shiftMonth,
} from "./finance-areas";

// Aba TikTok (TikTok Shop): controle administrativo de vendas e recebimentos.
//   Lançamentos = desempenho do dia (vídeos, vendas, comissão ESTIMADA). Não é dinheiro.
//   Pagamentos  = o que caiu na conta. É a única receita do TikTok no Dashboard.
// Comissão estimada e recebido são independentes: um nunca é descontado do outro.
const TIKTOK_SUBTABS = [
  { key: "lancamentos", label: "Lançamentos" },
  { key: "pagamentos", label: "Pagamentos" },
  { key: "resumo", label: "Resumo" },
  { key: "vendedores", label: "Vendedores" },
];

const NO_ITEMS = [];

function getTodayKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function getDefaultDate(month) {
  const today = getTodayKey();
  return today.startsWith(month) ? today : `${month}-01`;
}

function getMonthBounds(month) {
  return { min: `${month}-01`, max: `${month}-${String(getDaysInMonth(month)).padStart(2, "0")}` };
}

const formatInt = (value) => Number(value || 0).toLocaleString("pt-BR");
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

// Cabeçalho de seção: ícone, título, subtítulo e ação à direita (ex.: + Adicionar).
function SectionHead({ icon: Icon, title, subtitle, action }) {
  return (
    <div className="tiktok-section-head">
      <span className="tiktok-section-icon" aria-hidden="true"><Icon size={16} /></span>
      <div className="tiktok-section-text">
        <h2>{title}</h2>
        {subtitle ? <p>{subtitle}</p> : null}
      </div>
      {action ? <div className="tiktok-section-action">{action}</div> : null}
    </div>
  );
}

// Botão de ação discreto (só ícone), com rótulo acessível.
function IconButton({ icon: Icon, label, onClick, tone = "", disabled = false, type = "button" }) {
  return (
    <button type={type} className={`tiktok-icon-btn${tone ? ` is-${tone}` : ""}`} onClick={onClick} disabled={disabled} title={label} aria-label={label}>
      <Icon size={14} />
    </button>
  );
}

function RowActions({ label, onEdit, onDelete, disabled }) {
  return (
    <div className="tiktok-row-actions">
      <IconButton icon={FaPen} label={`Editar ${label}`} onClick={onEdit} disabled={disabled} />
      <IconButton icon={FaTrashCan} label={`Excluir ${label}`} onClick={onDelete} disabled={disabled} tone="danger" />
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
  const ativos = useMemo(() => vendedores.filter((vendedor) => vendedor.ativo), [vendedores]);
  const vendedorById = useMemo(() => new Map(vendedores.map((vendedor) => [vendedor.id, vendedor])), [vendedores]);
  const sellerRows = useMemo(() => buildTikTokSellerRows(vendedores, registros, pagamentos, month), [vendedores, registros, pagamentos, month]);
  const totals = useMemo(() => getTikTokMonthTotals(sellerRows), [sellerRows]);
  const findVendedor = (id) => vendedorById.get(Number(id)) || { id: Number(id), nome: "Vendedor removido", cor: "#64748b", ativo: false };
  const monthBounds = getMonthBounds(month);

  // Executa uma alteração, recarrega o mês e mostra o resultado.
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

  // ---------------- Lançamentos (desempenho diário, edição direto na tabela) ----------------
  // draft = linha em edição: { id: "new" | id do registro, openedAt, data, vendedor_id, videos_postados, vendas, comissao_gerada, obs }
  const [draft, setDraft] = useState(null);
  const lastDateRef = useRef("");
  const draftRowRef = useRef(null);

  useEffect(() => {
    setDraft(null);
  }, [month]);

  // Cada linha aberta ganha um openedAt: o foco vai para Vídeos quando data e vendedor já vêm preenchidos.
  useEffect(() => {
    if (!draft) return;
    const row = draftRowRef.current;
    const target = draft.vendedor_id && draft.id === "new" ? row?.querySelector(".tiktok-num-input") : row?.querySelector("input, select");
    target?.focus();
  }, [draft?.openedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // Vendedores que já têm lançamento numa data (um vendedor por dia).
  const sellersWithRecordOn = (date, ignoreId = null) => new Set(
    registros.filter((item) => item.data === date && item.id !== ignoreId).map((item) => item.vendedor_id)
  );

  const firstFreeSeller = (date, exclude = []) => {
    const taken = sellersWithRecordOn(date);
    exclude.forEach((id) => taken.add(id));
    return ativos.find((vendedor) => !taken.has(vendedor.id));
  };

  const startAdd = () => {
    if (!ativos.length) {
      showToast("Cadastre um vendedor ativo na aba Vendedores.", "error");
      return;
    }
    const last = lastDateRef.current;
    const date = last && last.startsWith(month) ? last : getDefaultDate(month);
    const seller = firstFreeSeller(date);
    setDraft({ id: "new", openedAt: Date.now(), data: date, vendedor_id: seller ? String(seller.id) : "", videos_postados: "", vendas: "", comissao_gerada: "", obs: "" });
  };

  const startEdit = (registro) => {
    setDraft({
      id: registro.id,
      openedAt: Date.now(),
      data: registro.data,
      vendedor_id: String(registro.vendedor_id),
      videos_postados: String(registro.videos_postados ?? ""),
      vendas: String(registro.vendas ?? ""),
      comissao_gerada: registro.comissao_gerada ? formatMoneyInput(registro.comissao_gerada) : "",
      obs: registro.obs || "",
    });
  };

  const updateDraft = (field, value) => setDraft((current) => {
    if (!current) return current;
    const next = { ...current, [field]: value };
    // Ao trocar a data de uma linha nova, se o vendedor escolhido já tem lançamento nesse dia, sugere o primeiro livre.
    if (field === "data" && current.id === "new" && (!next.vendedor_id || sellersWithRecordOn(value).has(Number(next.vendedor_id)))) {
      const free = firstFreeSeller(value);
      next.vendedor_id = free ? String(free.id) : "";
    }
    return next;
  });

  const saveDraft = async () => {
    if (!draft || isSaving) return;
    const videos = parseIntegerInput(draft.videos_postados);
    const vendas = parseIntegerInput(draft.vendas);
    const comissao = parseMoneyInput(draft.comissao_gerada);
    if (!draft.vendedor_id) {
      showToast("Selecione o vendedor.", "error");
      return;
    }
    if (!draft.data || !draft.data.startsWith(month)) {
      showToast(`Escolha uma data de ${getMonthLabel(month)}.`, "error");
      return;
    }
    if (Number.isNaN(videos) || Number.isNaN(vendas)) {
      showToast("Vídeos e vendas devem ser números inteiros (0 ou mais).", "error");
      return;
    }
    if (Number.isNaN(comissao)) {
      showToast("Informe uma comissão válida, ex.: 12,50 (sem valores negativos).", "error");
      return;
    }

    const isNew = draft.id === "new";
    const vendedorId = Number(draft.vendedor_id);
    const payload = JSON.stringify({
      data: draft.data,
      vendedor_id: vendedorId,
      videos_postados: videos,
      vendas,
      comissao_gerada: comissao || 0,
      obs: draft.obs,
    });
    const vendedor = findVendedor(vendedorId);
    const ok = await runMutation(
      () => (isNew
        ? apiFetch("/api/tiktok/registros", { method: "POST", body: payload })
        : apiFetch(`/api/tiktok/registros/${draft.id}`, { method: "PUT", body: payload })),
      isNew ? `Lançamento de ${vendedor.nome} em ${formatDate(draft.data)} salvo.` : "Lançamento atualizado."
    );
    if (!ok) return;

    lastDateRef.current = draft.data;
    // Fluxo de planilha: depois de lançar um vendedor, já abre a linha do próximo vendedor sem lançamento nesse dia.
    const next = isNew ? firstFreeSeller(draft.data, [vendedorId]) : null;
    setDraft(next
      ? { id: "new", openedAt: Date.now(), data: draft.data, vendedor_id: String(next.id), videos_postados: "", vendas: "", comissao_gerada: "", obs: "" }
      : null);
  };

  const onDraftKeyDown = (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      saveDraft();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setDraft(null);
    }
  };

  const deleteRegistro = (registro) => {
    const vendedor = findVendedor(registro.vendedor_id);
    askDelete("Excluir lançamento", `Excluir o lançamento de ${vendedor.nome} em ${formatDate(registro.data)}?`, async () => {
      const ok = await runMutation(() => apiFetch(`/api/tiktok/registros/${registro.id}`, { method: "DELETE" }), "Lançamento excluído.");
      if (ok && draft?.id === registro.id) setDraft(null);
    });
  };

  const renderDraftRow = () => {
    const editingId = draft.id === "new" ? null : draft.id;
    const taken = sellersWithRecordOn(draft.data, editingId);
    const options = vendedores.filter((vendedor) => vendedor.ativo || String(vendedor.id) === draft.vendedor_id);
    return (
      <tr key={`draft-${draft.id}`} className="tiktok-draft-row" ref={draftRowRef} onKeyDown={onDraftKeyDown}>
        <td>
          <input
            type="date"
            className="tiktok-cell-input tiktok-date-input"
            value={draft.data}
            min={monthBounds.min}
            max={monthBounds.max}
            onChange={(event) => updateDraft("data", event.target.value)}
            aria-label="Data"
          />
        </td>
        <td>
          <select
            className="tiktok-cell-input tiktok-seller-select"
            value={draft.vendedor_id}
            onChange={(event) => updateDraft("vendedor_id", event.target.value)}
            aria-label="Vendedor"
          >
            <option value="">Vendedor</option>
            {options.map((vendedor) => (
              <option key={vendedor.id} value={vendedor.id} disabled={taken.has(vendedor.id)}>
                {vendedor.nome}{taken.has(vendedor.id) ? " (já lançado)" : ""}{vendedor.ativo ? "" : " (inativo)"}
              </option>
            ))}
          </select>
        </td>
        <td className="tiktok-num">
          <input className="tiktok-cell-input tiktok-num-input" inputMode="numeric" placeholder="0" value={draft.videos_postados} onChange={(event) => updateDraft("videos_postados", event.target.value)} aria-label="Vídeos publicados" />
        </td>
        <td className="tiktok-num">
          <input className="tiktok-cell-input tiktok-num-input" inputMode="numeric" placeholder="0" value={draft.vendas} onChange={(event) => updateDraft("vendas", event.target.value)} aria-label="Vendas realizadas" />
        </td>
        <td className="tiktok-num">
          <input className="tiktok-cell-input tiktok-money-input" inputMode="decimal" placeholder="0,00" value={draft.comissao_gerada} onChange={(event) => updateDraft("comissao_gerada", event.target.value)} aria-label="Comissão estimada" />
        </td>
        <td>
          <input className="tiktok-cell-input tiktok-obs-input" maxLength={300} placeholder="Opcional" value={draft.obs} onChange={(event) => updateDraft("obs", event.target.value)} aria-label="Observação" />
        </td>
        <td>
          <div className="tiktok-row-actions">
            <IconButton icon={FaCheck} label="Salvar linha" onClick={saveDraft} disabled={isSaving} tone="primary" />
            <IconButton icon={FaXmark} label="Cancelar" onClick={() => setDraft(null)} disabled={isSaving} />
          </div>
        </td>
      </tr>
    );
  };

  // ---------------- Pagamentos (dinheiro que caiu na conta) ----------------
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

  // Vendedores no seletor de pagamento: ativos + o do pagamento em edição.
  const paymentVendedores = vendedores.filter((vendedor) => vendedor.ativo || String(vendedor.id) === paymentForm.vendedor_id);
  const receivedRows = sellerRows.filter((row) => row.vendedor.ativo || row.recebido > 0);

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
    const sellerEdit = sellerDraft(vendedor);
    if (!sellerEdit.nome.trim()) {
      showToast("Informe o nome do vendedor.", "error");
      return;
    }
    const ok = await runMutation(
      () => apiFetch(`/api/tiktok/vendedores/${vendedor.id}`, { method: "PATCH", body: JSON.stringify({ nome: sellerEdit.nome.trim(), cor: sellerEdit.cor }) }),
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

  const hasRegistros = registros.length > 0;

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
        <div className="card tiktok-panel">
          <SectionHead
            icon={FaClipboardList}
            title={`Lançamentos de ${getMonthLabel(month)}`}
            subtitle="Desempenho diário por vendedor. A comissão é uma estimativa e não entra nas receitas."
            action={(
              <button type="button" className="auth-submit tiktok-add-btn" onClick={startAdd} disabled={Boolean(draft) || isSaving}>
                <FaPlus size={12} aria-hidden="true" /> Adicionar
              </button>
            )}
          />
          <div className="area-table-wrap">
            <table className="personal-table area-table tiktok-table tiktok-entries-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Vendedor</th>
                  <th className="tiktok-num">Vídeos</th>
                  <th className="tiktok-num">Vendas</th>
                  <th className="tiktok-num">Comissão estimada</th>
                  <th>Observação</th>
                  <th className="tiktok-actions-col">Ações</th>
                </tr>
              </thead>
              <tbody>
                {draft?.id === "new" ? renderDraftRow() : null}
                {isLoading && !hasRegistros ? (
                  <tr><td colSpan="7" className="tiktok-empty-cell">Carregando lançamentos...</td></tr>
                ) : hasRegistros ? (
                  registros.map((registro, index) => {
                    if (draft && draft.id === registro.id) return renderDraftRow();
                    const vendedor = findVendedor(registro.vendedor_id);
                    const isDayStart = index > 0 && registros[index - 1].data !== registro.data;
                    return (
                      <tr key={registro.id} className={isDayStart ? "tiktok-day-start" : ""}>
                        <td className="tiktok-date-cell">{formatDate(registro.data)}</td>
                        <td><SellerName vendedor={vendedor} /></td>
                        <td className="tiktok-num">{formatInt(registro.videos_postados)}</td>
                        <td className="tiktok-num">{formatInt(registro.vendas)}</td>
                        <td className="tiktok-num">{currency(registro.comissao_gerada)}</td>
                        <td className="tiktok-obs-cell">{registro.obs || <span className="tiktok-muted">—</span>}</td>
                        <td>
                          <RowActions
                            label={`lançamento de ${vendedor.nome} em ${formatDate(registro.data)}`}
                            onEdit={() => startEdit(registro)}
                            onDelete={() => deleteRegistro(registro)}
                            disabled={isSaving || Boolean(draft)}
                          />
                        </td>
                      </tr>
                    );
                  })
                ) : draft ? null : (
                  <tr>
                    <td colSpan="7" className="tiktok-empty-cell">
                      Nenhum lançamento neste mês.{" "}
                      <button type="button" className="tiktok-link-btn" onClick={startAdd}>Adicionar o primeiro</button>
                    </td>
                  </tr>
                )}
              </tbody>
              {hasRegistros ? (
                <tfoot>
                  <tr className="tiktok-total-row">
                    <td colSpan="2">Total do mês</td>
                    <td className="tiktok-num">{formatInt(totals.videos)}</td>
                    <td className="tiktok-num">{formatInt(totals.vendas)}</td>
                    <td className="tiktok-num">{currency(totals.comissao)}</td>
                    <td colSpan="2" />
                  </tr>
                </tfoot>
              ) : null}
            </table>
          </div>
          {draft ? <p className="tiktok-table-hint">Enter salva · Esc cancela · um lançamento por vendedor em cada dia.</p> : null}
        </div>
      ) : null}

      {subTab === "pagamentos" ? (
        <>
          <SummaryCards
            className="tiktok-summary-cards tiktok-summary-single"
            cards={[
              { label: "Recebido no mês", value: totals.recebido, tone: "card-green", icon: FaCircleArrowUp, hint: "Dinheiro que caiu na conta · entra no Dashboard" },
            ]}
          />

          <div className="area-two-columns tiktok-payments-grid">
            <div className="card tiktok-panel" ref={paymentFormRef}>
              <SectionHead
                icon={FaWallet}
                title={editingPaymentId ? "Editar pagamento" : "Novo pagamento"}
                subtitle="Registre só o que efetivamente caiu na conta."
              />
              <form className="area-form-grid tiktok-payment-form" onSubmit={savePayment}>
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
                  <label htmlFor="tiktok-payment-value">Valor recebido</label>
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

            <div className="card tiktok-panel">
              <SectionHead icon={FaUsers} title="Recebido por vendedor" subtitle={getMonthLabel(month)} />
              <div className="area-table-wrap">
                <table className="personal-table area-table area-table-compact tiktok-table">
                  <thead>
                    <tr>
                      <th>Vendedor</th>
                      <th className="tiktok-num">Total recebido</th>
                    </tr>
                  </thead>
                  <tbody>
                    {receivedRows.length ? (
                      receivedRows.map((row) => (
                        <tr key={row.vendedor.id}>
                          <td><SellerName vendedor={row.vendedor} /></td>
                          <td className="tiktok-num">{currency(row.recebido)}</td>
                        </tr>
                      ))
                    ) : (
                      <tr><td colSpan="2" className="tiktok-empty-cell">Nenhum vendedor cadastrado.</td></tr>
                    )}
                  </tbody>
                  {receivedRows.length ? (
                    <tfoot>
                      <tr className="tiktok-total-row">
                        <td>Total geral</td>
                        <td className="tiktok-num">{currency(totals.recebido)}</td>
                      </tr>
                    </tfoot>
                  ) : null}
                </table>
              </div>
            </div>
          </div>

          <div className="card tiktok-panel">
            <SectionHead icon={FaCircleArrowUp} title="Histórico de pagamentos" subtitle={getMonthLabel(month)} />
            <div className="area-table-wrap">
              <table className="personal-table area-table tiktok-table">
                <thead>
                  <tr>
                    <th>Data</th>
                    <th>Vendedor</th>
                    <th className="tiktok-num">Valor</th>
                    <th>Observação</th>
                    <th className="tiktok-actions-col">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {isLoading && !pagamentos.length ? (
                    <tr><td colSpan="5" className="tiktok-empty-cell">Carregando pagamentos...</td></tr>
                  ) : pagamentos.length ? (
                    pagamentos.map((pagamento) => {
                      const vendedor = findVendedor(pagamento.vendedor_id);
                      return (
                        <tr key={pagamento.id} className={pagamento.id === editingPaymentId ? "is-current" : ""}>
                          <td className="tiktok-date-cell">{formatDate(pagamento.data_recebimento)}</td>
                          <td><SellerName vendedor={vendedor} /></td>
                          <td className="tiktok-num">{currency(pagamento.valor)}</td>
                          <td className="tiktok-obs-cell">{pagamento.obs || <span className="tiktok-muted">—</span>}</td>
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
                    <tr><td colSpan="5" className="tiktok-empty-cell">Nenhum pagamento neste mês.</td></tr>
                  )}
                </tbody>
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
              { label: "Comissão estimada no mês", value: totals.comissao, tone: "card-blue", icon: FaArrowTrendUp, hint: "Estimativa de desempenho · não é dinheiro" },
              { label: "Total recebido no mês", value: totals.recebido, tone: "card-green", icon: FaCircleArrowUp, hint: "Dinheiro que caiu na conta" },
            ]}
          />

          <div className="card tiktok-panel">
            <SectionHead
              icon={FaChartSimple}
              title="Desempenho por vendedor"
              subtitle={`${getMonthLabel(month)} · comissão estimada e recebido são valores independentes`}
            />
            <div className="area-table-wrap">
              <table className="personal-table area-table tiktok-table">
                <thead>
                  <tr>
                    <th>Vendedor</th>
                    <th className="tiktok-num">Vídeos publicados</th>
                    <th className="tiktok-num">Vendas realizadas</th>
                    <th className="tiktok-num">Comissão estimada</th>
                    <th className="tiktok-num">Total recebido</th>
                  </tr>
                </thead>
                <tbody>
                  {sellerRows.length ? (
                    sellerRows.map((row) => (
                      <tr key={row.vendedor.id}>
                        <td><SellerName vendedor={row.vendedor} /></td>
                        <td className="tiktok-num">{formatInt(row.videos)}</td>
                        <td className="tiktok-num">{formatInt(row.vendas)}</td>
                        <td className="tiktok-num">{currency(row.comissao)}</td>
                        <td className="tiktok-num">{currency(row.recebido)}</td>
                      </tr>
                    ))
                  ) : (
                    <tr><td colSpan="5" className="tiktok-empty-cell">{isLoading ? "Carregando..." : "Nenhum vendedor cadastrado."}</td></tr>
                  )}
                </tbody>
                {sellerRows.length ? (
                  <tfoot>
                    <tr className="tiktok-total-row">
                      <td>Total do mês</td>
                      <td className="tiktok-num">{formatInt(totals.videos)}</td>
                      <td className="tiktok-num">{formatInt(totals.vendas)}</td>
                      <td className="tiktok-num">{currency(totals.comissao)}</td>
                      <td className="tiktok-num">{currency(totals.recebido)}</td>
                    </tr>
                  </tfoot>
                ) : null}
              </table>
            </div>
          </div>
        </>
      ) : null}

      {subTab === "vendedores" ? (
        <>
          <div className="card tiktok-panel">
            <SectionHead icon={FaUserPlus} title="Novo vendedor" subtitle="Vendedor com lançamentos não pode ser excluído, só desativado (o histórico é preservado)." />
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

          <div className="card tiktok-panel">
            <SectionHead icon={FaUsers} title="Vendedores" />
            <div className="area-table-wrap">
              <table className="personal-table area-table tiktok-table tiktok-sellers-table">
                <thead>
                  <tr>
                    <th>Cor</th>
                    <th>Nome</th>
                    <th>Situação</th>
                    <th className="tiktok-num">Lançamentos</th>
                    <th>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {vendedores.length ? (
                    vendedores.map((vendedor) => {
                      const sellerEdit = sellerDraft(vendedor);
                      const changed = sellerEdit.nome.trim() !== vendedor.nome || sellerEdit.cor !== vendedor.cor;
                      return (
                        <tr key={vendedor.id}>
                          <td>
                            <input
                              type="color"
                              className="tiktok-color-input"
                              value={sellerEdit.cor}
                              onChange={(event) => updateSellerDraft(vendedor, "cor", event.target.value)}
                              aria-label={`Cor de ${vendedor.nome}`}
                            />
                          </td>
                          <td>
                            <input
                              style={areaFieldStyle}
                              maxLength={60}
                              value={sellerEdit.nome}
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
                          <td className="tiktok-num">{formatInt(vendedor.lancamentos)}</td>
                          <td>
                            <div className="tiktok-row-actions">
                              <button type="button" className="auth-submit tiktok-small-btn" disabled={!changed || isSaving} onClick={() => saveSeller(vendedor)}>
                                Salvar
                              </button>
                              <button type="button" className="auth-outline-button tiktok-small-btn" disabled={isSaving} onClick={() => toggleSeller(vendedor)}>
                                {vendedor.ativo ? "Desativar" : "Ativar"}
                              </button>
                              <IconButton
                                icon={FaTrashCan}
                                tone="danger"
                                disabled={isSaving || vendedor.lancamentos > 0}
                                onClick={() => deleteSeller(vendedor)}
                                label={vendedor.lancamentos > 0 ? `${vendedor.nome} tem lançamentos: só é possível desativar` : `Excluir ${vendedor.nome}`}
                              />
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr><td colSpan="5" className="tiktok-empty-cell">{isLoading ? "Carregando..." : "Nenhum vendedor cadastrado."}</td></tr>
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
