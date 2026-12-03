const express = require('express');
const db = require('../models/db');
const { requireAuth, requireActiveSubscription } = require('../middleware/auth');
const { compareLegacyTotals } = require('../models/tiktok-migration');

// Módulo TikTok Shop.
//   Desempenho (tiktok_registros): vídeos, vendas e comissão ESTIMADA. NÃO é dinheiro, não entra no financeiro.
//   Pagamentos (tiktok_pagamentos): o que caiu na conta. É a ÚNICA receita do TikTok no Dashboard.
// Os dois controles são independentes: pagamentos nunca são subtraídos da comissão estimada (não existe "a receber").
// As colunas gasto/gasto_descricao continuam no banco (dados antigos preservados), mas não são mais lidas nem gravadas.
const router = express.Router();

router.use(requireAuth);
router.use(requireActiveSubscription);

const MAX_MONEY = 99999999.99;
const MAX_COUNT = 1000000;

const parseMonthKey = (value) => {
  const monthKey = String(value || '').trim();
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey) ? monthKey : '';
};

// Data no formato AAAA-MM-DD que existe de verdade (rejeita 31/02 etc.). Sem conversão de fuso.
const isValidDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

const parseId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const roundMoney = (value) => Math.round(Number(value) * 100) / 100;
const isBlank = (value) => value === null || value === undefined || String(value).trim() === '';

// Valor em reais: vazio = 0; aceita número ou texto "12,50" / "1.234,56". Negativo é inválido (NaN).
const parseMoney = (value) => {
  if (isBlank(value)) return 0;
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 && value <= MAX_MONEY ? roundMoney(value) : NaN;
  const text = String(value).trim().replace(/^R\$\s*/i, '').replace(/\s/g, '');
  const normalized = text.includes(',') ? text.replace(/\./g, '').replace(',', '.') : text;
  if (!/^\d+(\.\d+)?$/.test(normalized)) return NaN;
  const amount = Number(normalized);
  return amount <= MAX_MONEY ? roundMoney(amount) : NaN;
};

// Vídeos e vendas: inteiros >= 0. Vazio = 0.
const parseCount = (value) => {
  if (isBlank(value)) return 0;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return NaN;
  const count = Number(text);
  return count <= MAX_COUNT ? count : NaN;
};

const cleanText = (value, max) => {
  const text = String(value || '').trim().slice(0, max);
  return text || null;
};

const normalizeName = (value) => String(value || '').trim().replace(/\s+/g, ' ').slice(0, 60);
const isValidColor = (value) => /^#[0-9a-fA-F]{6}$/.test(String(value || ''));

const getMonthRange = (monthKey) => {
  const [year, month] = monthKey.split('-').map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  return { start: `${monthKey}-01`, end: `${monthKey}-${String(lastDay).padStart(2, '0')}` };
};

const dateText = (value) => String(value || '').slice(0, 10);

const toVendedor = (row) => ({
  id: Number(row.id),
  nome: row.nome,
  cor: row.cor,
  ativo: row.ativo === true || Number(row.ativo) === 1,
  lancamentos: Number(row.lancamentos || 0)
});

const REGISTRO_COLUMNS = 'id, vendedor_id, data, videos_postados, vendas, comissao_gerada, obs';
const toRegistro = (row) => ({
  id: Number(row.id),
  vendedor_id: Number(row.vendedor_id),
  data: dateText(row.data),
  videos_postados: Number(row.videos_postados) || 0,
  vendas: Number(row.vendas) || 0,
  comissao_gerada: Number(row.comissao_gerada) || 0,
  obs: row.obs || ''
});

const PAGAMENTO_COLUMNS = 'id, vendedor_id, data_recebimento, valor, obs';
const toPagamento = (row) => ({
  id: Number(row.id),
  vendedor_id: Number(row.vendedor_id),
  data_recebimento: dateText(row.data_recebimento),
  valor: Number(row.valor) || 0,
  obs: row.obs || ''
});

const VENDEDOR_SELECT = `
  SELECT v.id, v.nome, v.cor, v.ativo,
    (SELECT COUNT(*) FROM tiktok_registros r WHERE r.vendedor_id = v.id)
    + (SELECT COUNT(*) FROM tiktok_pagamentos p WHERE p.vendedor_id = v.id) AS lancamentos
  FROM tiktok_vendedores v`;

const findVendedor = (userId, vendedorId) => db.get(`${VENDEDOR_SELECT} WHERE v.id = $1 AND v.user_id = $2`, [vendedorId, userId]);

// Desempenho de um vendedor em um dia. Retorna { value } ou { error }.
const parseRegistro = (body = {}) => {
  const vendedorId = parseId(body.vendedor_id);
  const data = dateText(body.data);
  const value = {
    vendedorId,
    data,
    videos: parseCount(body.videos_postados),
    vendas: parseCount(body.vendas),
    comissao: parseMoney(body.comissao_gerada),
    obs: cleanText(body.obs, 300)
  };

  if (!vendedorId) return { error: 'Selecione o vendedor.' };
  if (!isValidDate(data)) return { error: 'Informe uma data válida.' };
  if (Number.isNaN(value.videos)) return { error: 'Vídeos publicados deve ser um número inteiro (0 ou mais).' };
  if (Number.isNaN(value.vendas)) return { error: 'Vendas deve ser um número inteiro (0 ou mais).' };
  if (Number.isNaN(value.comissao)) return { error: 'Informe uma comissão estimada válida (0 ou mais).' };
  return { value };
};

const DUPLICATE_REGISTRO = 'Já existe um lançamento deste vendedor nesse dia. Edite a linha existente.';

const parsePagamento = (body = {}) => {
  const vendedorId = parseId(body.vendedor_id);
  const data = dateText(body.data_recebimento);
  const valor = isBlank(body.valor) ? NaN : parseMoney(body.valor);

  if (!vendedorId) return { error: 'Selecione o vendedor.' };
  if (!isValidDate(data)) return { error: 'Informe a data em que o pagamento caiu.' };
  if (!Number.isFinite(valor) || valor <= 0) return { error: 'Informe um valor maior que zero.' };
  return { value: { vendedorId, data, valor, obs: cleanText(body.obs, 300) } };
};

// Tudo de um mês: vendedores, registros de desempenho e pagamentos (sem nenhum saldo calculado entre eles).
router.get('/mes/:mes', async (req, res) => {
  const mes = parseMonthKey(req.params.mes);
  if (!mes) return res.status(400).json({ error: 'Mês inválido.' });
  const { start, end } = getMonthRange(mes);
  const userId = req.session.userId;

  try {
    const [vendedorRows, registroRows, pagamentoRows] = await Promise.all([
      db.all(`${VENDEDOR_SELECT} WHERE v.user_id = $1 ORDER BY v.id ASC`, [userId]),
      db.all(
        `SELECT ${REGISTRO_COLUMNS} FROM tiktok_registros
         WHERE user_id = $1 AND data >= $2 AND data <= $3
         ORDER BY data DESC, vendedor_id ASC`,
        [userId, start, end]
      ),
      db.all(
        `SELECT ${PAGAMENTO_COLUMNS} FROM tiktok_pagamentos
         WHERE user_id = $1 AND data_recebimento >= $2 AND data_recebimento <= $3
         ORDER BY data_recebimento DESC, id DESC`,
        [userId, start, end]
      )
    ]);

    return res.json({
      mes,
      vendedores: (vendedorRows || []).map(toVendedor),
      registros: (registroRows || []).map(toRegistro),
      pagamentos: (pagamentoRows || []).map(toPagamento)
    });
  } catch (error) {
    return res.status(500).json({ error: 'Falha ao carregar o TikTok.' });
  }
});

// Conferência da migração: planilha antiga × pagamentos, por mês.
router.get('/conferencia', async (req, res) => {
  try {
    const meses = await compareLegacyTotals(db, req.session.userId);
    return res.json({ meses: meses.map(({ user_id: _userId, ...item }) => item) });
  } catch (error) {
    return res.status(500).json({ error: 'Falha ao conferir os totais do TikTok.' });
  }
});

// ---- Vendedores ----
router.post('/vendedores', async (req, res) => {
  const nome = normalizeName(req.body?.nome);
  const cor = String(req.body?.cor || '#2563eb');
  if (!nome) return res.status(400).json({ error: 'Informe o nome do vendedor.' });
  if (!isValidColor(cor)) return res.status(400).json({ error: 'Cor inválida.' });

  try {
    const row = await db.get(
      'INSERT INTO tiktok_vendedores (user_id, nome, cor) VALUES ($1, $2, $3) RETURNING id',
      [req.session.userId, nome, cor]
    );
    return res.status(201).json(toVendedor(await findVendedor(req.session.userId, Number(row.id))));
  } catch (error) {
    return res.status(500).json({ error: 'Falha ao adicionar vendedor.' });
  }
});

// Renomear, trocar cor e ativar/desativar (campos opcionais).
router.patch('/vendedores/:id', async (req, res) => {
  const vendedorId = parseId(req.params.id);
  if (!vendedorId) return res.status(400).json({ error: 'Vendedor inválido.' });
  const body = req.body || {};
  const updates = [];
  const params = [];

  if (body.nome !== undefined) {
    const nome = normalizeName(body.nome);
    if (!nome) return res.status(400).json({ error: 'Informe o nome do vendedor.' });
    params.push(nome);
    updates.push(`nome = $${params.length}`);
  }
  if (body.cor !== undefined) {
    if (!isValidColor(body.cor)) return res.status(400).json({ error: 'Cor inválida.' });
    params.push(body.cor);
    updates.push(`cor = $${params.length}`);
  }
  if (body.ativo !== undefined) {
    params.push(Boolean(body.ativo));
    updates.push(`ativo = $${params.length}`);
  }
  if (!updates.length) return res.status(400).json({ error: 'Nada para atualizar.' });

  try {
    params.push(vendedorId, req.session.userId);
    const result = await db.query(
      `UPDATE tiktok_vendedores SET ${updates.join(', ')} WHERE id = $${params.length - 1} AND user_id = $${params.length}`,
      params
    );
    if (!result.rowCount) return res.status(404).json({ error: 'Vendedor não encontrado.' });
    return res.json(toVendedor(await findVendedor(req.session.userId, vendedorId)));
  } catch (error) {
    return res.status(500).json({ error: 'Falha ao atualizar vendedor.' });
  }
});

// Excluir só vendedor sem nenhum lançamento; com lançamentos, apenas desativar.
router.delete('/vendedores/:id', async (req, res) => {
  const vendedorId = parseId(req.params.id);
  if (!vendedorId) return res.status(400).json({ error: 'Vendedor inválido.' });

  try {
    const vendedor = await findVendedor(req.session.userId, vendedorId);
    if (!vendedor) return res.status(404).json({ error: 'Vendedor não encontrado.' });
    if (Number(vendedor.lancamentos) > 0) {
      return res.status(409).json({ error: 'Este vendedor tem lançamentos. Desative em vez de excluir.' });
    }
    await db.query('DELETE FROM tiktok_vendedores WHERE id = $1 AND user_id = $2', [vendedorId, req.session.userId]);
    return res.json({ deleted: 1 });
  } catch (error) {
    if (error.code === '23503') return res.status(409).json({ error: 'Este vendedor tem lançamentos. Desative em vez de excluir.' });
    return res.status(500).json({ error: 'Falha ao excluir vendedor.' });
  }
});

// ---- Desempenho (registros) ----
// Uma linha = um vendedor em um dia (UNIQUE user_id, vendedor_id, data). Linha repetida não é duplicada: retorna 409.
router.post('/registros', async (req, res) => {
  const parsed = parseRegistro(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const item = parsed.value;
  const userId = req.session.userId;

  try {
    if (!(await findVendedor(userId, item.vendedorId))) return res.status(404).json({ error: 'Vendedor não encontrado.' });
    const existing = await db.get(
      'SELECT id FROM tiktok_registros WHERE user_id = $1 AND vendedor_id = $2 AND data = $3',
      [userId, item.vendedorId, item.data]
    );
    if (existing) return res.status(409).json({ error: DUPLICATE_REGISTRO, id: Number(existing.id) });
    const row = await db.get(
      `INSERT INTO tiktok_registros (user_id, vendedor_id, data, videos_postados, vendas, comissao_gerada, obs)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${REGISTRO_COLUMNS}`,
      [userId, item.vendedorId, item.data, item.videos, item.vendas, item.comissao, item.obs]
    );
    return res.status(201).json(toRegistro(row));
  } catch (error) {
    if (error.code === '23505' || /UNIQUE/i.test(error.message || '')) return res.status(409).json({ error: DUPLICATE_REGISTRO });
    return res.status(500).json({ error: 'Falha ao salvar o lançamento.' });
  }
});

// Edição não toca em gasto/gasto_descricao: valores antigos ficam preservados no banco.
router.put('/registros/:id', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Registro inválido.' });
  const parsed = parseRegistro(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const item = parsed.value;
  const userId = req.session.userId;

  try {
    if (!(await findVendedor(userId, item.vendedorId))) return res.status(404).json({ error: 'Vendedor não encontrado.' });
    const row = await db.get(
      `UPDATE tiktok_registros SET vendedor_id = $1, data = $2, videos_postados = $3, vendas = $4, comissao_gerada = $5,
         obs = $6, atualizado_em = NOW()
       WHERE id = $7 AND user_id = $8
       RETURNING ${REGISTRO_COLUMNS}`,
      [item.vendedorId, item.data, item.videos, item.vendas, item.comissao, item.obs, id, userId]
    );
    if (!row) return res.status(404).json({ error: 'Registro não encontrado.' });
    return res.json(toRegistro(row));
  } catch (error) {
    if (error.code === '23505' || /UNIQUE/i.test(error.message || '')) return res.status(409).json({ error: DUPLICATE_REGISTRO });
    return res.status(500).json({ error: 'Falha ao atualizar o registro.' });
  }
});

router.delete('/registros/:id', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Registro inválido.' });

  try {
    const result = await db.query('DELETE FROM tiktok_registros WHERE id = $1 AND user_id = $2', [id, req.session.userId]);
    return res.json({ deleted: result.rowCount || 0 });
  } catch (error) {
    return res.status(500).json({ error: 'Falha ao excluir o registro.' });
  }
});

// ---- Pagamentos (o que caiu na conta) ----
router.post('/pagamentos', async (req, res) => {
  const parsed = parsePagamento(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const item = parsed.value;
  const userId = req.session.userId;

  try {
    if (!(await findVendedor(userId, item.vendedorId))) return res.status(404).json({ error: 'Vendedor não encontrado.' });
    const row = await db.get(
      `INSERT INTO tiktok_pagamentos (user_id, vendedor_id, data_recebimento, valor, obs)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${PAGAMENTO_COLUMNS}`,
      [userId, item.vendedorId, item.data, item.valor, item.obs]
    );
    return res.status(201).json(toPagamento(row));
  } catch (error) {
    return res.status(500).json({ error: 'Falha ao salvar o pagamento.' });
  }
});

router.put('/pagamentos/:id', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Pagamento inválido.' });
  const parsed = parsePagamento(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const item = parsed.value;
  const userId = req.session.userId;

  try {
    if (!(await findVendedor(userId, item.vendedorId))) return res.status(404).json({ error: 'Vendedor não encontrado.' });
    const row = await db.get(
      `UPDATE tiktok_pagamentos SET vendedor_id = $1, data_recebimento = $2, valor = $3, obs = $4
       WHERE id = $5 AND user_id = $6
       RETURNING ${PAGAMENTO_COLUMNS}`,
      [item.vendedorId, item.data, item.valor, item.obs, id, userId]
    );
    if (!row) return res.status(404).json({ error: 'Pagamento não encontrado.' });
    return res.json(toPagamento(row));
  } catch (error) {
    return res.status(500).json({ error: 'Falha ao atualizar o pagamento.' });
  }
});

router.delete('/pagamentos/:id', async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Pagamento inválido.' });

  try {
    const result = await db.query('DELETE FROM tiktok_pagamentos WHERE id = $1 AND user_id = $2', [id, req.session.userId]);
    return res.json({ deleted: result.rowCount || 0 });
  } catch (error) {
    return res.status(500).json({ error: 'Falha ao excluir o pagamento.' });
  }
});

module.exports = router;
