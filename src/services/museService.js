const crypto = require('crypto');
const form = require('../utils/form');
const { stockValueKRW } = require('../utils/assetMath');

const MAX_TRANSACTIONS = 500;

function isAuthorized(headerValue) {
  const expected = process.env.MUSE_API_KEY || '';
  if (!expected || typeof headerValue !== 'string' || !headerValue) return false;
  const a = Buffer.from(headerValue, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

function monthRange(year, month) {
  const ym = `${year}-${String(month).padStart(2, '0')}`;
  const lastDay = String(daysInMonth(year, month)).padStart(2, '0');
  return { start: `${ym}-01`, end: `${ym}-${lastDay}` };
}

function resolvePeriod(query, today) {
  const hasStart = query.start !== undefined && String(query.start).trim() !== '';
  const hasEnd = query.end !== undefined && String(query.end).trim() !== '';

  if (hasStart || hasEnd) {
    if (!hasStart || !hasEnd) return null;
    const start = form.isoDate(query.start);
    const end = form.isoDate(query.end);
    if (!start || !end || start > end) return null;
    return { start, end };
  }

  if (query.month !== undefined && String(query.month).trim() !== '') {
    const raw = String(query.month).trim();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) return null;
    const [year, month] = raw.split('-').map(Number);
    return monthRange(year, month);
  }

  const [year, month] = today.slice(0, 7).split('-').map(Number);
  return monthRange(year, month);
}

function previousMonthPeriod(startIso) {
  const [year, month] = startIso.split('-').map(Number);
  const date = new Date(year, month - 2, 1);
  return monthRange(date.getFullYear(), date.getMonth() + 1);
}

function txType(tx) {
  if (tx.type === 'transfer' && tx.toAssetType === 'savings') return 'savings';
  return tx.type;
}

function accountName(tx, accountMap, cardMap) {
  if (tx.toAssetType === 'card') {
    const card = cardMap.get(tx.toAssetId);
    const account = accountMap.get(tx.accountId);
    const from = account ? `${account.bankName} ${account.name}` : '';
    const to = card ? `${card.issuer} ${card.name} 카드값` : '카드값';
    return from ? `${from} → ${to}` : to;
  }
  if (tx.paymentMethod === 'card') {
    const card = cardMap.get(tx.cardId);
    return card ? `${card.issuer} ${card.name}` : '카드';
  }
  const account = accountMap.get(tx.accountId);
  return account ? `${account.bankName} ${account.name}` : '';
}

function buildSummary(state, period, asOfDate) {
  const usdRate = (state.fxRate && state.fxRate.USD) || 0;
  const accounts = state.accounts || [];
  const deposits = state.deposits || [];
  const savings = state.savings || [];
  const stocks = state.stocks || [];
  const cards = state.cards || [];
  const categories = state.categories || [];
  const transactions = state.transactions || [];
  const savingsGoals = state.savingsGoals || [];
  const profile = state.profile || {};

  const categoryMap = new Map(categories.map((c) => [c.id, c.name]));
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const cardMap = new Map(cards.map((c) => [c.id, c]));

  const assets = [
    ...accounts.map((a) => ({
      name: `${a.bankName} ${a.name}`,
      type: a.kind || 'checking',
      balance: Math.round(Number(a.balance) || 0),
    })),
    ...deposits.map((d) => ({
      name: `${d.bankName} ${d.productName}`,
      type: 'deposit',
      balance: Math.round(Number(d.principal) || 0),
    })),
    ...savings.map((s) => ({
      name: `${s.bankName} ${s.productName}`,
      type: s.productKind || 'installment',
      balance: Math.round(Number(s.accumulated) || 0),
    })),
    ...stocks.map((st) => ({
      name: st.name,
      type: 'stock',
      balance: Math.round(stockValueKRW(st, usdRate)),
    })),
  ];

  const totalAssets = assets.reduce((sum, item) => sum + item.balance, 0);

  const periodTxs = transactions
    .filter((tx) => tx.date >= period.start && tx.date <= period.end)
    .sort((a, b) => b.date.localeCompare(a.date) || String(b.id).localeCompare(String(a.id)));

  let totalIncome = 0;
  let totalExpense = 0;
  let totalSavings = 0;
  const categoryAgg = new Map();

  periodTxs.forEach((tx) => {
    const kind = txType(tx);
    const amount = Math.round(Number(tx.amount) || 0);
    if (kind === 'income') totalIncome += amount;
    else if (kind === 'expense') {
      totalExpense += amount;
      const key = tx.categoryId || 'other';
      const row = categoryAgg.get(key) || { total: 0, count: 0 };
      row.total += amount;
      row.count += 1;
      categoryAgg.set(key, row);
    } else if (kind === 'savings') {
      totalSavings += amount;
    }
  });

  const prevPeriod = previousMonthPeriod(period.start);
  let prevMonthExpense = 0;
  let prevMonthSavings = 0;
  transactions.forEach((tx) => {
    if (tx.date < prevPeriod.start || tx.date > prevPeriod.end) return;
    const kind = txType(tx);
    const amount = Math.round(Number(tx.amount) || 0);
    if (kind === 'expense') prevMonthExpense += amount;
    else if (kind === 'savings') prevMonthSavings += amount;
  });

  const savingsRate = totalIncome > 0
    ? Math.round((totalSavings / totalIncome) * 10000) / 10000
    : 0;

  const cutCategoryId = profile.cutCategoryId || '';
  const cutAmount = Math.round(Number(profile.cutAmount) || 0);

  const categoryTotals = [...categoryAgg.entries()]
    .map(([categoryId, row]) => ({
      category: categoryMap.get(categoryId) || categoryId,
      total: row.total,
      count: row.count,
      budget: cutCategoryId && cutCategoryId === categoryId && cutAmount > 0 ? cutAmount : 0,
    }))
    .sort((a, b) => b.total - a.total || a.category.localeCompare(b.category, 'ko'));

  const mappedTransactions = periodTxs.slice(0, MAX_TRANSACTIONS).map((tx) => ({
    date: tx.date,
    type: txType(tx),
    category: categoryMap.get(tx.categoryId) || tx.categoryId || '',
    amount: Math.round(Number(tx.amount) || 0),
    memo: tx.memo || '',
    account: accountName(tx, accountMap, cardMap),
  }));

  const savingsProductGoal = savings.reduce((sum, s) => sum + Math.round(Number(s.monthlyAmount) || 0), 0);
  const monthlyGoalTargets = savingsGoals
    .filter((g) => !g.archived && g.goalType === 'monthly')
    .reduce((sum, g) => sum + Math.round(Number(g.targetAmount) || 0), 0);

  return {
    as_of_date: asOfDate,
    period: { start: period.start, end: period.end },
    summary: {
      total_assets: totalAssets,
      total_income: totalIncome,
      total_expense: totalExpense,
      total_savings: totalSavings,
      savings_rate: savingsRate,
      prev_month_expense: prevMonthExpense,
      prev_month_savings: prevMonthSavings,
    },
    transactions: mappedTransactions,
    category_totals: categoryTotals,
    assets,
    savings: {
      monthly_goal: savingsProductGoal + monthlyGoalTargets,
      actual: totalSavings,
    },
    budget: {
      monthly_total: Math.round(Number(profile.monthlyCardLimit) || 0),
    },
  };
}

function addDays(iso, days) {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

// 날짜를 비우면 서울 기준 어제. 형식이 틀리면 null.
function resolveDailyDate(query, today) {
  const raw = query.date;
  if (raw === undefined || String(raw).trim() === '') return addDays(today, -1);
  if (typeof raw !== 'string') return null;
  return form.isoDate(raw.trim());
}

function buildDaily(state, date) {
  const categories = state.categories || [];
  const accounts = state.accounts || [];
  const cards = state.cards || [];
  const transactions = state.transactions || [];
  const profile = state.profile || {};

  const categoryMap = new Map(categories.map((c) => [c.id, c.name]));
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const cardMap = new Map(cards.map((c) => [c.id, c]));

  const [, , day] = date.split('-').map(Number);
  const dim = daysInMonth(Number(date.slice(0, 4)), Number(date.slice(5, 7)));
  const monthStartIso = `${date.slice(0, 7)}-01`;

  const dayTxs = transactions
    .filter((tx) => tx.date === date)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
      || String(b.id).localeCompare(String(a.id)));

  let dayExpense = 0;
  let dayIncome = 0;
  const categoryAgg = new Map();
  dayTxs.forEach((tx) => {
    const kind = txType(tx);
    const amount = Math.round(Number(tx.amount) || 0);
    if (kind === 'expense') {
      dayExpense += amount;
      const key = tx.categoryId || 'other';
      const row = categoryAgg.get(key) || { total: 0, count: 0 };
      row.total += amount;
      row.count += 1;
      categoryAgg.set(key, row);
    } else if (kind === 'income') {
      dayIncome += amount;
    }
  });

  let mtdExpense = 0;
  let mtdIncome = 0;
  let mtdSavings = 0;
  transactions.forEach((tx) => {
    if (tx.date < monthStartIso || tx.date > date) return;
    const kind = txType(tx);
    const amount = Math.round(Number(tx.amount) || 0);
    if (kind === 'expense') mtdExpense += amount;
    else if (kind === 'income') mtdIncome += amount;
    else if (kind === 'savings') mtdSavings += amount;
  });

  const monthlyTotal = Math.round(Number(profile.monthlyCardLimit) || 0);
  const dailyAverage = Math.round(monthlyTotal / dim);

  return {
    date,
    total_expense: dayExpense,
    total_income: dayIncome,
    transaction_count: dayTxs.length,
    transactions: dayTxs.map((tx) => ({
      date: tx.date,
      type: txType(tx),
      category: categoryMap.get(tx.categoryId) || tx.categoryId || '',
      amount: Math.round(Number(tx.amount) || 0),
      memo: tx.memo || '',
      account: accountName(tx, accountMap, cardMap),
    })),
    category_totals: [...categoryAgg.entries()]
      .map(([categoryId, row]) => ({
        category: categoryMap.get(categoryId) || categoryId,
        total: row.total,
        count: row.count,
      }))
      .sort((a, b) => b.total - a.total || a.category.localeCompare(b.category, 'ko')),
    month_to_date: {
      total_expense: mtdExpense,
      total_income: mtdIncome,
      total_savings: mtdSavings,
      days_elapsed: day,
      days_in_month: dim,
    },
    budget: {
      monthly_total: monthlyTotal,
      daily_average: dailyAverage,
      spent_vs_daily_average: dayExpense - dailyAverage,
    },
  };
}

module.exports = {
  isAuthorized,
  resolvePeriod,
  buildSummary,
  resolveDailyDate,
  buildDaily,
};
