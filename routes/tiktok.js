const express = require('express');
const db = require('../models/db');
const { requireAuth, requireActiveSubscription } = require('../middleware/auth');
const { compareLegacyTotals } = require('../models/tiktok-migration');

// Módulo TikTok Shop.
//   Desempenho (tiktok_registros): vídeos, vendas e comissão gerada. NÃO é dinheiro, não entra no financeiro.
//   Pagamentos (tiktok_pagamentos): o que caiu na conta. É a ÚNICA receita do TikTok no Dashboard.
//   A receber = comissão gerada − pagamentos, calculado na hora (contando a partir do 1º dia com comissão lançada).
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

const shiftMonth = (monthKey, delta) => {
  const [year, month] = monthKey.split('-').map(Number);
  const date = new Date(year, month - 1 + delta, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
};

const dateText = (value) => String(value || '').slice(0, 10);

const toVendedor = (row) => ({
  id: Number(row.id),
  nome: row.nome,
  cor: row.cor,
  ativo: row.ativo === true || Number(row.ativo) === 1,
  lancamentos: Number(row.lancamentos || 0)
});

const REGISTRO_COLUMNS = 'id, vendedor_id, data, videos_postados, vendas, comissao_gerada, gasto, gasto_descricao, obs';
const toRegistro = (row) => ({
  id: Number(row.id),
  vendedor_id: Number(row.vendedor_id),
  data: dateText(row.data),
  videos_postados: Number(row.videos_postados) || 0,
  vendas: Number(row.vendas) || 0,
  comissao_gerada: Number(row.comissao_gerada) || 0,
  gasto: Number(row.gasto) || 0,
  gasto_descricao: row.gasto_descricao || '',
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
    gasto: parseMoney(body.gasto),
    gastoDescricao: cleanText(body.gasto_descricao, 120),
    obs: cleanText(body.obs, 300)
  };

  if (!vendedorId) return { error: 'Selecione o vendedor.' };
  if (!isValidDate(data)) return { error: 'Informe uma data válida.' };
  if (Number.isNaN(value.videos)) return { error: 'Vídeos postados deve ser um número inteiro (0 ou mais).' };
  if (Number.isNaN(value.vendas)) return { error: 'Vendas deve ser um número inteiro (0 ou mais).' };
  if (Number.isNaN(value.comissao)) return { error: 'Informe uma comissão válida (0 ou mais).' };
  if (Number.isNaN(value.gasto)) return { error: 'Informe um gasto válido (0 ou mais).' };
  return { value };
};

const isEmptyRegistro = (item) => !item.videos && !item.vendas && !item.comissao && !item.gasto && !item.gastoDescricao && !item.obs;

const parsePagamento = (body = {}) => {
  const vendedorId = parseId(body.vendedor_id);
  const data = dateText(body.data_recebimento);
  const valor = isBlank(body.valor) ? NaN : parseMoney(body.valor);

  if (!vendedorId) return { error: 'Selecione o vendedor.' };
  if (!isValidDate(data)) return { error: 'Informe a data em que o pagamento caiu.' };
  if (!Number.isFinite(valor) || valor <= 0) return { error: 'Informe um valor maior que zero.' };
  return { value: { vendedorId, data, valor, obs: cleanText(body.obs, 300) } };
};

// "A receber" por vendedor até a data final: comissão gerada − pagamentos recebidos,
// contando só a partir do 1º dia com comissão lançada daquele vendedor
// (pagamentos anteriores pertencem à época da planilha, quando a comissão não era registrada).
const loadAReceber = async (userId, ate) => {
  const rows = await db.all(
    `WITH inicio AS (
       SELECT vendedor_id, MIN(data) AS inicio, SUM(comissao_gerada) AS comissao
       FROM tiktok_registros
       WHERE user_id = $1 AND data <= $2 AND comissao_gerada > 0
       GROUP BY vendedor_id
     )
     SELECT i.vendedor_id, i.inicio, i.comissao,
       COALESCE((
         SELECT SUM(p.valor) FROM tiktok_pagamentos p
         WHERE p.user_id = $1 AND p.vendedor_id = i.vendedor_id AND p.data_recebimento >= i.inicio AND p.data_recebimento <= $2
       ), 0) AS pago
     FROM inicio i`,
    [userId, ate]
  );
  return (rows || []).map((row) => {
    const comissao = roundMoney(row.comissao || 0);
    const pago = roundMoney(row.pago || 0);
    return { vendedor_id: Number(row.vendedor_id), desde: dateText(row.inicio), comissao, pago, a_receber: roundMoney(comissao - pago) };
  });
};

// Tudo de um mês: vendedores, registros de desempenho, pagamentos e "a receber" acumulado até o fim do mês.
router.get('/mes/:mes', async (req, res) => {
  const mes = parseMonthKey(req.params.mes);
  if (!mes) return res.status(400).json({ error: 'Mês inválido.' });
  const { start, end } = getMonthRange(mes);
  const userId = req.session.userId;

  try {
    const [vendedorRows, registroRows, pagamentoRows, aReceber] = await Promise.all([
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
      ),
      loadAReceber(userId, end)
    ]);

    return res.json({
      mes,
      vendedores: (vendedorRows || []).map(toVendedor),
      registros: (registroRows || []).map(toRegistro),
      pagamentos: (pagamentoRows || []).map(toPagamento),
      aReceber
    });
  } catch (error) {
    return res.status(500).json({ error: 'Falha ao carregar o TikTok.' });
  }
});

// Histórico mês a mês (12 meses terminando no mês informado), por vendedor.
router.get('/historico/:mes', async (req, res) => {
  const mes = parseMonthKey(req.params.mes);
  if (!mes) return res.status(400).json({ error: 'Mês inválido.' });
  const start = `${shiftMonth(mes, -11)}-01`;
  const { end } = getMonthRange(mes);
  const userId = req.session.userId;

  try {
    const [registroRows, pagamentoRows] = await Promise.all([
      db.all(
        `SELECT vendedor_id, SUBSTR(CAST(data AS TEXT), 1, 7) AS mes,
           SUM(videos_postados) AS videos, SUM(vendas) AS vendas, SUM(comissao_gerada) AS comissao, SUM(gasto) AS gasto
         FROM tiktok_registros
         WHERE user_id = $1 AND data >= $2 AND data <= $3
         GROUP BY vendedor_id, SUBSTR(CAST(data AS TEXT), 1, 7)`,
        [userId, start, end]
      ),
      db.all(
        `SELECT vendedor_id, SUBSTR(CAST(data_recebimento AS TEXT), 1, 7) AS mes, SUM(valor) AS recebido
         FROM tiktok_pagamentos
         WHERE user_id = $1 AND data_recebimento >= $2 AND data_recebimento <= $3
         GROUP BY vendedor_id, SUBSTR(CAST(data_recebimento AS TEXT), 1, 7)`,
        [userId, start, end]
      )
    ]);

    const linhas = new Map();
    const ensure = (row) => {
      const key = `${row.mes}|${row.vendedor_id}`;
      if (!linhas.has(key)) {
        linhas.set(key, { mes: row.mes, vendedor_id: Number(row.vendedor_id), recebido: 0, comissao: 0, gasto: 0, videos: 0, vendas: 0 });
      }
      return linhas.get(key);
    };
    (registroRows || []).forEach((row) => {
      const item = ensure(row);
      item.videos = Number(row.videos) || 0;
      item.vendas = Number(row.vendas) || 0;
      item.comissao = roundMoney(row.comissao || 0);
      item.gasto = roundMoney(row.gasto || 0);
    });
    (pagamentoRows || []).forEach((row) => { ensure(row).recebido = roundMoney(row.recebido || 0); });

    const meses = Array.from({ length: 12 }, (_, index) => shiftMonth(mes, -index));
    return res.json({ meses, linhas: [...linhas.values()] });
  } catch (error) {
    return res.status(500).json({ error: 'Falha ao carregar o histórico do TikTok.' });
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
const upsertRegistro = (executor, userId, item) => executor.query(
  `INSERT INTO tiktok_registros (user_id, vendedor_id, data, videos_postados, vendas, comissao_gerada, gasto, gasto_descricao, obs)
   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
   ON CONFLICT (user_id, vendedor_id, data) DO UPDATE SET
     videos_postados = EXCLUDED.videos_postados, vendas = EXCLUDED.vendas, comissao_gerada = EXCLUDED.comissao_gerada,
     gasto = EXCLUDED.gasto, gasto_descricao = EXCLUDED.gasto_descricao, obs = EXCLUDED.obs, atualizado_em = NOW()`,
  [userId, item.vendedorId, item.data, item.videos, item.vendas, item.comissao, item.gasto, item.gastoDescricao, item.obs]
);

// Salva o dia inteiro (uma linha por vendedor). Linha toda vazia remove o registro daquele vendedor no dia.
router.put('/registros/dia', async (req, res) => {
  const data = dateText(req.body?.data);
  const itens = Array.isArray(req.body?.itens) ? req.body.itens : [];
  if (!isValidDate(data)) return res.status(400).json({ error: 'Informe uma data válida.' });
  if (!itens.length || itens.length > 50) return res.status(400).json({ error: 'Nenhum vendedor para salvar.' });

  const parsed = [];
  for (const raw of itens) {
    const result = parseRegistro({ ...raw, data });
    if (result.error) return res.status(400).json({ error: result.error });
    parsed.push(result.value);
  }
  const userId = req.session.userId;

  try {
    const owned = await db.all('SELECT id FROM tiktok_vendedores WHERE user_id = $1', [userId]);
    const ownedIds = new Set((owned || []).map((row) => Number(row.id)));
    if (parsed.some((item) => !ownedIds.has(item.vendedorId))) return res.status(404).json({ error: 'Vendedor não encontrado.' });

    await db.withTransaction(async (client) => {
      for (const item of parsed) {
        if (isEmptyRegistro(item)) {
          await client.query('DELETE FROM tiktok_registros WHERE user_id = $1 AND vendedor_id = $2 AND data = $3', [userId, item.vendedorId, data]);
        } else {
          await upsertRegistro(client, userId, item);
        }
      }
    });

    const rows = await db.all(
      `SELECT ${REGISTRO_COLUMNS} FROM tiktok_registros WHERE user_id = $1 AND data = $2 ORDER BY vendedor_id`,
      [userId, data]
    );
    return res.json({ data, registros: (rows || []).map(toRegistro) });
  } catch (error) {
    return res.status(500).json({ error: 'Falha ao salvar o desempenho do dia.' });
  }
});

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
         gasto = $6, gasto_descricao = $7, obs = $8, atualizado_em = NOW()
       WHERE id = $9 AND user_id = $10
       RETURNING ${REGISTRO_COLUMNS}`,
      [item.vendedorId, item.data, item.videos, item.vendas, item.comissao, item.gasto, item.gastoDescricao, item.obs, id, userId]
    );
    if (!row) return res.status(404).json({ error: 'Registro não encontrado.' });
    return res.json(toRegistro(row));
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Já existe um registro deste vendedor nesse dia.' });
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
