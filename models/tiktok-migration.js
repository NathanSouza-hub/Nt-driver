// Migração única da planilha antiga do TikTok para o módulo TikTok Shop.
//   tiktok_sellers  -> tiktok_vendedores (Laura = verde, Isabella = laranja)
//   tiktok_sales    -> tiktok_pagamentos (cada célula com valor = dinheiro que caiu naquele dia)
// As tabelas antigas NÃO são apagadas. A migração roda uma única vez (registrada em app_migrations),
// assim um pagamento migrado que você excluir depois não volta no próximo deploy.

const MIGRATION_NAME = 'tiktok_planilha_para_pagamentos';

// Mesma ordem de TIKTOK_SELLER_COLORS (nt/finance-areas.js), depois de verde e laranja.
const SELLER_COLORS = ['#2563eb', '#db2777', '#0891b2', '#7c3aed'];
const NAMED_COLORS = { laura: '#16a34a', isabella: '#ea580c', isabela: '#ea580c' };

const roundMoney = (value) => Math.round((Number(value) || 0) * 100) / 100;

const pickColor = (name, index) => {
  const key = String(name || '').trim().toLowerCase();
  return NAMED_COLORS[key] || SELLER_COLORS[index % SELLER_COLORS.length];
};

// client: qualquer objeto com query(sql, params) -> { rows } (pool do pg ou cliente de transação).
const rowsOf = async (client, sql, params = []) => (await client.query(sql, params)).rows || [];

// Totais por usuário e mês: planilha antiga × pagamentos migrados × pagamentos atuais.
const compareLegacyTotals = async (client, userId = null) => {
  const params = userId ? [userId] : [];
  const andUser = userId ? 'AND user_id = $1' : '';
  const monthOf = 'SUBSTR(CAST(data_recebimento AS TEXT), 1, 7)';
  const legacyRows = await rowsOf(client, `
    SELECT user_id, SUBSTR(date, 1, 7) AS mes, SUM(amount) AS total FROM tiktok_sales
    WHERE amount > 0 ${andUser} GROUP BY user_id, SUBSTR(date, 1, 7)`, params);
  const migratedRows = await rowsOf(client, `
    SELECT user_id, ${monthOf} AS mes, SUM(valor) AS total FROM tiktok_pagamentos
    WHERE legado_sale_id IS NOT NULL ${andUser} GROUP BY user_id, ${monthOf}`, params);
  const currentRows = await rowsOf(client, `
    SELECT user_id, ${monthOf} AS mes, SUM(valor) AS total FROM tiktok_pagamentos
    WHERE 1 = 1 ${andUser} GROUP BY user_id, ${monthOf}`, params);

  const byKey = new Map();
  const ensure = (row) => {
    const key = `${row.user_id}|${row.mes}`;
    if (!byKey.has(key)) byKey.set(key, { user_id: Number(row.user_id), mes: row.mes, planilha: 0, migrado: 0, pagamentos: 0 });
    return byKey.get(key);
  };
  legacyRows.forEach((row) => { ensure(row).planilha = roundMoney(row.total); });
  migratedRows.forEach((row) => { ensure(row).migrado = roundMoney(row.total); });
  currentRows.forEach((row) => { ensure(row).pagamentos = roundMoney(row.total); });

  return [...byKey.values()]
    .map((item) => ({ ...item, confere: item.planilha === item.migrado }))
    .sort((left, right) => left.user_id - right.user_id || left.mes.localeCompare(right.mes));
};

const migrateTikTokLegacy = async ({ query, withTransaction }) => {
  await query('CREATE TABLE IF NOT EXISTS app_migrations (name TEXT PRIMARY KEY, executed_at TEXT NOT NULL)');
  const done = await rowsOf({ query }, 'SELECT name FROM app_migrations WHERE name = $1', [MIGRATION_NAME]);
  if (done.length) return { skipped: true };

  return withTransaction(async (client) => {
    const sellers = await rowsOf(client, 'SELECT id, user_id, name, archived_at FROM tiktok_sellers ORDER BY user_id, sort_order, id');
    let lastUser = null;
    let colorIndex = 0;
    for (const seller of sellers) {
      if (String(seller.user_id) !== String(lastUser)) { lastUser = seller.user_id; colorIndex = 0; }
      await client.query(
        `INSERT INTO tiktok_vendedores (user_id, nome, cor, ativo, legado_seller_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (user_id, legado_seller_id) DO NOTHING`,
        [seller.user_id, seller.name, pickColor(seller.name, colorIndex), !seller.archived_at, seller.id]
      );
      colorIndex += 1;
    }

    await client.query(`
      INSERT INTO tiktok_pagamentos (user_id, vendedor_id, data_recebimento, valor, legado_sale_id)
      SELECT s.user_id, v.id, s.date::date, ROUND(s.amount::numeric, 2), s.id
      FROM tiktok_sales s
      JOIN tiktok_vendedores v ON v.user_id = s.user_id AND v.legado_seller_id = s.seller_id
      WHERE s.amount > 0
        AND NOT EXISTS (SELECT 1 FROM tiktok_pagamentos p WHERE p.legado_sale_id = s.id)
    `);

    const totals = await compareLegacyTotals(client);
    const mismatches = totals.filter((item) => !item.confere);
    if (mismatches.length) {
      // Se algum mês não bater, a transação é desfeita e nada é gravado (a planilha antiga segue intacta).
      const error = new Error(`Totais do TikTok não conferem após a migração: ${JSON.stringify(mismatches)}`);
      error.mismatches = mismatches;
      throw error;
    }

    await client.query('INSERT INTO app_migrations (name, executed_at) VALUES ($1, $2)', [MIGRATION_NAME, new Date().toISOString()]);
    return { sellers: sellers.length, totals };
  });
};

module.exports = { migrateTikTokLegacy, compareLegacyTotals, pickColor, MIGRATION_NAME };
