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
  buildTikTokDailySheet,
  buildTikTokSellerRows,
  formatMoneyInput,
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

// Planilha de lançamentos: dia da semana abreviado e as três colunas de cada vendedor (e do total do dia).
const WEEKDAY_LABELS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const GRID_FIELDS = [
  { key: "videos", label: "Vídeos", title: "Vídeos publicados" },
  { key: "vendas", label: "Vendas", title: "Vendas realizadas" },
  { key: "comissao", label: "Comissão est.", title: "Comissão estimada (não é dinheiro recebido)" },
];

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

  // ---------------- Lançamentos (planilha: dias nas linhas, vendedores agrupados nas colunas) ----------------
  // Cada célula de vendedor × dia é um registro de tiktok_registros (um por vendedor por dia). Dia vazio = sem registro.
  // cell = grupo em edição: { date, vendedorId, registroId, videos, vendas, comissao, obs, focus, openedAt }
  const [cell, setCell] = useState(null);
  const gridRef = useRef(null);
  const sheet = useMemo(() => buildTikTokDailySheet(vendedores, registros, month), [vendedores, registros, month]);
  const todayKey = getTodayKey();
  const activeDays = sheet.days.filter((day) => day.hasActivity).length;
  const dayLabel = (day) => `${String(day.day).padStart(2, "0")}/${month.slice(5, 7)}`;

  useEffect(() => {
    setCell(null);
  }, [month]);

  // Ao abrir um grupo, o foco vai para o campo clicado (e a rolagem acompanha).
  useEffect(() => {
    if (!cell) return;
    const target = gridRef.current?.querySelector(`[data-edit-field="${cell.focus || "videos"}"]`);
    target?.focus();
    target?.select?.();
  }, [cell?.openedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const recordAt = (date, vendedorId) => sheet.days[Number(String(date).slice(8, 10)) - 1]?.records[vendedorId] || null;

  const cellFromRecord = (date, vendedorId, focus = "videos") => {
    const registro = recordAt(date, vendedorId);
    return {
      date,
      vendedorId,
      registroId: registro ? registro.id : null,
      focus,
      openedAt: Date.now(),
      videos: registro ? String(registro.videos_postados ?? "") : "",
      vendas: registro ? String(registro.vendas ?? "") : "",
      comissao: registro && registro.comissao_gerada ? formatMoneyInput(registro.comissao_gerada) : "",
      obs: registro?.obs || "",
    };
  };

  const isCellDirty = (current) => {
    if (!current) return false;
    const original = cellFromRecord(current.date, current.vendedorId);
    return ["videos", "vendas", "comissao", "obs"].some((field) => String(current[field]).trim() !== String(original[field]).trim());
  };

  const updateCell = (field, value) => setCell((current) => (current ? { ...current, [field]: value } : current));

  // Salva o grupo em edição (POST se o dia ainda não tem registro desse vendedor, PUT se já tem).
  const saveCell = async () => {
    if (!cell || isSaving) return false;
    if (!isCellDirty(cell)) {
      setCell(null);
      return true;
    }
    const videos = parseIntegerInput(cell.videos);
    const vendas = parseIntegerInput(cell.vendas);
    const comissao = parseMoneyInput(cell.comissao);
    if (Number.isNaN(videos) || Number.isNaN(vendas)) {
      showToast("Vídeos e vendas devem ser números inteiros (0 ou mais).", "error");
      return false;
    }
    if (Number.isNaN(comissao)) {
      showToast("Informe uma comissão válida, ex.: 12,50 (sem valores negativos).", "error");
      return false;
    }
    const isNew = !cell.registroId;
    // Célula nova deixada em branco: nada é criado (dia vazio continua sem registro).
    if (isNew && !videos && !vendas && !comissao && !cell.obs.trim()) {
      setCell(null);
      return true;
    }
    const vendedor = findVendedor(cell.vendedorId);
    const payload = JSON.stringify({
      data: cell.date,
      vendedor_id: cell.vendedorId,
      videos_postados: videos,
      vendas,
      comissao_gerada: comissao || 0,
      obs: cell.obs,
    });
    const ok = await runMutation(
      () => (isNew
        ? apiFetch("/api/tiktok/registros", { method: "POST", body: payload })
        : apiFetch(`/api/tiktok/registros/${cell.registroId}`, { method: "PUT", body: payload })),
      isNew ? `Lançamento de ${vendedor.nome} em ${formatDate(cell.date)} salvo.` : "Lançamento atualizado."
    );
    if (ok) setCell(null);
    return ok;
  };

  // Abre um grupo (vendedor × dia). Se havia outro grupo alterado, salva antes, como numa planilha.
  const openCell = async (date, vendedor, focus = "videos") => {
    if (isSaving) return;
    if (!recordAt(date, vendedor.id) && !vendedor.ativo) {
      showToast(`${vendedor.nome} está inativo. Reative na aba Vendedores para lançar.`, "error");
      return;
    }
    if (cell && isCellDirty(cell) && !(await saveCell())) return;
    setCell(cellFromRecord(date, vendedor.id, focus));
  };

  // Troca de dia/vendedor pela barra de edição. Linha nova sem registro leva junto o que já foi digitado.
  const retargetCell = async (date, vendedorId) => {
    if (!cell || isSaving) return;
    if (cell.registroId && isCellDirty(cell) && !(await saveCell())) return;
    const next = cellFromRecord(date, vendedorId);
    if (!cell.registroId && !next.registroId) {
      setCell({ ...next, videos: cell.videos, vendas: cell.vendas, comissao: cell.comissao, obs: cell.obs });
    } else {
      setCell(next);
    }
  };

  // + Adicionar: hoje (se for do mês) ou o primeiro dia sem lançamento; primeiro vendedor ativo livre nesse dia.
  const startAdd = () => {
    if (!ativos.length) {
      showToast("Cadastre um vendedor ativo na aba Vendedores.", "error");
      return;
    }
    const date = todayKey.startsWith(month) ? todayKey : (sheet.days.find((day) => !day.hasActivity) || sheet.days[0]).date;
    openCell(date, ativos.find((vendedor) => !recordAt(date, vendedor.id)) || ativos[0]);
  };

  const deleteCell = () => {
    const registro = cell && recordAt(cell.date, cell.vendedorId);
    if (!registro) return;
    const vendedor = findVendedor(registro.vendedor_id);
    askDelete("Excluir lançamento", `Excluir o lançamento de ${vendedor.nome} em ${formatDate(registro.data)}?`, async () => {
      const ok = await runMutation(() => apiFetch(`/api/tiktok/registros/${registro.id}`, { method: "DELETE" }), "Lançamento excluído.");
      if (ok) setCell(null);
    });
  };

  const onCellKeyDown = (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      saveCell();
    } else if (event.key === "Escape") {
      event.preventDefault();
      setCell(null);
    }
  };

  const dash = <i className="tiktok-grid-dash" aria-hidden="true">–</i>;

  // Três células (Vídeos | Vendas | Comissão estimada) de um vendedor em um dia.
  const renderSellerCells = (day, vendedor) => {
    const registro = day.records[vendedor.id];
    const label = `${vendedor.nome} em ${dayLabel(day)}`;
    const isEditing = cell && cell.date === day.date && cell.vendedorId === vendedor.id;

    if (isEditing) {
      const input = (field, mode, placeholder, ariaLabel) => (
        <input
          data-edit-field={field}
          className={`tiktok-grid-input${field === "comissao" ? " is-money" : ""}`}
          inputMode={mode}
          placeholder={placeholder}
          value={cell[field]}
          onChange={(event) => updateCell(field, event.target.value)}
          onKeyDown={onCellKeyDown}
          aria-label={`${ariaLabel} de ${label}`}
        />
      );
      return [
        <td key={`${vendedor.id}-videos`} className="tiktok-grid-cell is-group-start is-editing">{input("videos", "numeric", "0", "Vídeos")}</td>,
        <td key={`${vendedor.id}-vendas`} className="tiktok-grid-cell is-editing">{input("vendas", "numeric", "0", "Vendas")}</td>,
        <td key={`${vendedor.id}-comissao`} className="tiktok-grid-cell is-money is-editing">{input("comissao", "decimal", "0,00", "Comissão estimada")}</td>,
      ];
    }

    const canOpen = Boolean(registro) || vendedor.ativo;
    const base = `tiktok-grid-cell${registro ? "" : " is-empty"}${canOpen ? " is-clickable" : ""}`;
    const title = canOpen ? (registro ? `Editar ${label}` : `Lançar ${label}`) : `${vendedor.nome} está inativo`;
    const cellProps = (focus) => (canOpen ? { onClick: () => openCell(day.date, vendedor, focus), title } : { title });
    return [
      <td
        key={`${vendedor.id}-videos`}
        className={`${base} is-group-start`}
        {...cellProps("videos")}
        tabIndex={canOpen ? 0 : undefined}
        aria-label={canOpen ? title : undefined}
        onKeyDown={canOpen ? (event) => {
          if (event.key === "Enter" || event.key === "F2" || event.key === " ") {
            event.preventDefault();
            openCell(day.date, vendedor, "videos");
          }
        } : undefined}
      >
        {registro ? formatInt(registro.videos_postados) : dash}
      </td>,
      <td key={`${vendedor.id}-vendas`} className={base} {...cellProps("vendas")}>
        {registro ? formatInt(registro.vendas) : dash}
      </td>,
      <td key={`${vendedor.id}-comissao`} className={`${base} is-money`} {...cellProps("comissao")}>
        {registro ? currency(registro.comissao_gerada) : dash}
        {registro?.obs ? <i className="tiktok-grid-obs" title={registro.obs} aria-label={`Observação: ${registro.obs}`} /> : null}
      </td>,
    ];
  };

  const renderTotalCells = (total, show, keyPrefix) => [
    <td key={`${keyPrefix}-videos`} className="tiktok-grid-cell is-total is-group-start">{show ? formatInt(total.videos) : dash}</td>,
    <td key={`${keyPrefix}-vendas`} className="tiktok-grid-cell is-total">{show ? formatInt(total.vendas) : dash}</td>,
    <td key={`${keyPrefix}-comissao`} className="tiktok-grid-cell is-total is-money">{show ? currency(total.comissao) : dash}</td>,
  ];

  // Vendedores na barra de edição: ativos + o do grupo aberto (mesmo inativo, se já tem registro).
  const barSellers = cell ? sheet.columns.filter((vendedor) => vendedor.ativo || vendedor.id === cell.vendedorId) : NO_ITEMS;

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
        <div className="card tiktok-panel tiktok-grid-panel">
          <SectionHead
            icon={FaClipboardList}
            title={`Lançamentos de ${getMonthLabel(month)}`}
            subtitle={`${activeDays} de ${sheet.days.length} dias com lançamento · a comissão é uma estimativa e não entra nas receitas.`}
            action={(
              <button type="button" className="auth-submit tiktok-add-btn" onClick={startAdd} disabled={isSaving}>
                <FaPlus size={12} aria-hidden="true" /> Adicionar
              </button>
            )}
          />

          {/* Barra de edição (como a barra de fórmulas de uma planilha): dia, vendedor, observação e ações. */}
          <div className={`tiktok-grid-bar${cell ? " is-active" : ""}`} onKeyDown={cell ? onCellKeyDown : undefined}>
            {cell ? (
              <>
                <b className="tiktok-grid-bar-label">{cell.registroId ? "Editando" : "Novo lançamento"}</b>
                <select className="tiktok-grid-bar-field is-day" value={cell.date} onChange={(event) => retargetCell(event.target.value, cell.vendedorId)} aria-label="Dia" disabled={isSaving}>
                  {sheet.days.map((day) => (
                    <option key={day.date} value={day.date}>{dayLabel(day)} · {WEEKDAY_LABELS[day.weekday]}</option>
                  ))}
                </select>
                <select className="tiktok-grid-bar-field is-seller" value={cell.vendedorId} onChange={(event) => retargetCell(cell.date, Number(event.target.value))} aria-label="Vendedor" disabled={isSaving}>
                  {barSellers.map((vendedor) => (
                    <option key={vendedor.id} value={vendedor.id}>
                      {vendedor.nome}{recordAt(cell.date, vendedor.id) ? " · já lançado" : ""}{vendedor.ativo ? "" : " (inativo)"}
                    </option>
                  ))}
                </select>
                <input className="tiktok-grid-bar-field is-obs" maxLength={300} placeholder="Observação (opcional)" value={cell.obs} onChange={(event) => updateCell("obs", event.target.value)} aria-label="Observação" />
                <div className="tiktok-grid-bar-actions">
                  <button type="button" className="auth-submit tiktok-small-btn tiktok-grid-save" onClick={saveCell} disabled={isSaving}>
                    <FaCheck size={11} aria-hidden="true" /> Salvar
                  </button>
                  <IconButton icon={FaXmark} label="Cancelar (Esc)" onClick={() => setCell(null)} disabled={isSaving} />
                  {cell.registroId ? <IconButton icon={FaTrashCan} tone="danger" label="Excluir lançamento" onClick={deleteCell} disabled={isSaving} /> : null}
                </div>
              </>
            ) : (
              <p className="tiktok-grid-hint">
                <FaPen size={10} aria-hidden="true" /> Clique em uma célula para lançar ou editar · <kbd>Enter</kbd> salva · <kbd>Esc</kbd> cancela · <kbd>Tab</kbd> passa para o próximo campo
              </p>
            )}
          </div>

          {sheet.columns.length ? (
            <div className="tiktok-grid-scroll" ref={gridRef}>
              <table className="tiktok-grid" aria-label={`Lançamentos diários de ${getMonthLabel(month)}`}>
                <thead>
                  <tr className="tiktok-grid-groups">
                    <th rowSpan="2" scope="col" className="tiktok-grid-day tiktok-grid-corner">Dia</th>
                    {sheet.columns.map((vendedor) => (
                      <th key={vendedor.id} colSpan="3" scope="colgroup" className="tiktok-grid-seller is-group-start" style={{ "--seller-color": vendedor.cor }}>
                        <div className="tiktok-grid-seller-name">
                          <SellerAvatar vendedor={vendedor} size={22} />
                          <b>{vendedor.nome}</b>
                          {!vendedor.ativo ? <em className="tiktok-grid-tag">inativo</em> : null}
                        </div>
                      </th>
                    ))}
                    <th colSpan="3" scope="colgroup" className="tiktok-grid-total-head is-group-start">Total do dia</th>
                  </tr>
                  <tr className="tiktok-grid-fields">
                    {[...sheet.columns.map((vendedor) => vendedor.id), "total"].map((key) => GRID_FIELDS.map((field, index) => (
                      <th
                        key={`${key}-${field.key}`}
                        scope="col"
                        title={field.title}
                        className={`${index === 0 ? "is-group-start" : ""}${key === "total" ? " is-total" : ""}${field.key === "comissao" ? " is-money" : ""}`}
                      >
                        {field.label}
                      </th>
                    )))}
                  </tr>
                </thead>
                <tbody>
                  {sheet.days.map((day) => {
                    const rowClass = [
                      day.weekday === 0 || day.weekday === 6 ? "is-weekend" : "",
                      day.date === todayKey ? "is-today" : "",
                      day.hasActivity ? "has-activity" : "",
                      cell?.date === day.date ? "is-editing-row" : "",
                    ].filter(Boolean).join(" ");
                    return (
                      <tr key={day.date} className={rowClass}>
                        <th scope="row" className="tiktok-grid-day">
                          <b>{dayLabel(day)}</b>
                          <small>{WEEKDAY_LABELS[day.weekday]}</small>
                        </th>
                        {sheet.columns.map((vendedor) => renderSellerCells(day, vendedor))}
                        {renderTotalCells(day.total, day.hasActivity, "total")}
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row" className="tiktok-grid-day">Total do mês</th>
                    {sheet.columns.map((vendedor) => {
                      const total = sheet.sellerTotals[vendedor.id];
                      return [
                        <td key={`${vendedor.id}-videos`} className="tiktok-grid-cell is-group-start">{formatInt(total.videos)}</td>,
                        <td key={`${vendedor.id}-vendas`} className="tiktok-grid-cell">{formatInt(total.vendas)}</td>,
                        <td key={`${vendedor.id}-comissao`} className="tiktok-grid-cell is-money">{currency(total.comissao)}</td>,
                      ];
                    })}
                    {renderTotalCells(sheet.monthTotal, true, "month")}
                  </tr>
                </tfoot>
              </table>
            </div>
          ) : (
            <p className="tiktok-empty-cell">
              {isLoading ? "Carregando lançamentos..." : (
                <>
                  Nenhum vendedor ativo.{" "}
                  <button type="button" className="tiktok-link-btn" onClick={() => setSubTab("vendedores")}>Cadastre um vendedor</button>{" "}
                  para começar a planilha.
                </>
              )}
            </p>
          )}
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
