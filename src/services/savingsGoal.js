const { getState } = require('../repositories/store');
const accountRepository = require('../repositories/accountRepository');
const categoryRepository = require('../repositories/categoryRepository');
const metaRepository = require('../repositories/metaRepository');
const savingsGoalRepository = require('../repositories/savingsGoalRepository');
const { formatKRW, monthStart } = require('../utils/format');
const form = require('../utils/form');

const MAX_AMOUNT = 100000000;
const MAX_GOALS = 12;

const FLASH = {
  'goal-created': '목표를 만들었습니다.',
  'goal-updated': '목표를 수정했습니다.',
  'goal-deleted': '목표를 삭제했습니다.',
  'goal-invalid': '이름, 유형, 금액, 연결 항목을 확인해 주세요.',
  'goal-write': '목표를 저장하지 못했습니다. Supabase에서 savings-goals.sql을 먼저 실행해 주세요.',
  'goal-account': '모으는 계좌를 저장하지 못했습니다. Supabase에서 savings-goals-account.sql을 실행해 주세요.',
  'goal-limit': '목표는 최대 12개까지 만들 수 있습니다.',
  'goal-missing': '목표를 찾지 못했습니다.',
};

function accountLabel(account) {
  return `${account.bankName} · ${account.name}`;
}

function cashAccounts(accounts) {
  return accounts.filter((item) => item.kind === 'checking' || item.kind === 'parking' || item.kind === 'brokerage');
}

function parseAccountId(raw) {
  const accountId = String(raw || '').trim();
  if (!accountId) return '';
  const allowed = cashAccounts(accountRepository.findAll()).some((item) => item.id === accountId);
  return allowed ? accountId : null;
}

function sumCategory(transactions, categoryId, start, end) {
  return transactions.reduce((total, tx) => {
    if (tx.type !== 'expense' || tx.categoryId !== categoryId) return total;
    if (tx.date < start || tx.date > end) return total;
    return total + tx.amount;
  }, 0);
}

function progressView(current, target) {
  const remaining = target - current;
  const percent = target > 0 ? Math.round((current / target) * 1000) / 10 : 0;
  return {
    current,
    target,
    currentText: formatKRW(current),
    targetText: formatKRW(target),
    remainingText: formatKRW(Math.abs(remaining)),
    over: remaining < 0,
    met: remaining === 0,
    under: remaining > 0,
    bar: Math.min(Math.max(percent, 0), 100),
  };
}

function balanceCurrent(goal, accounts) {
  if (goal.accountId) {
    const account = accounts.find((item) => item.id === goal.accountId);
    return account ? account.balance : 0;
  }
  return cashAccounts(accounts).reduce((total, item) => total + item.balance, 0);
}

function accountLine(goal, accountMap) {
  if (!goal.accountId) return goal.goalType === 'balance' ? '현금성 전체' : '계좌 미지정';
  if (!accountMap.has(goal.accountId)) return '삭제된 계좌';
  return accountLabel(accountMap.get(goal.accountId));
}

function presentGoal(goal, { asOf, accounts, categories, transactions }) {
  const names = new Map(categories.map((item) => [item.id, item.name]));
  const accountMap = new Map(accounts.map((item) => [item.id, item]));
  const start = monthStart(asOf);
  const accountText = accountLine(goal, accountMap);

  if (goal.goalType === 'balance') {
    const current = balanceCurrent(goal, accounts);
    const view = progressView(current, goal.targetAmount);
    let statusLine = '';
    let tone = 'ok';
    if (view.over || view.met) {
      statusLine = view.met ? '목표 잔액에 맞춰 있습니다' : `목표보다 ${view.remainingText} 더 있습니다`;
      tone = 'ok';
    } else {
      statusLine = `${view.remainingText} 더 있으면 됩니다`;
      tone = 'warn';
    }
    return {
      id: goal.id,
      name: goal.name,
      goalType: goal.goalType,
      typeLabel: '잔액 유지',
      linkLabel: accountText,
      accountText,
      categoryId: '',
      accountId: goal.accountId || '',
      ...view,
      statusLine,
      tone,
    };
  }

  const current = sumCategory(transactions, goal.categoryId, start, asOf);
  const view = progressView(current, goal.targetAmount);
  const categoryName = names.get(goal.categoryId) || '카테고리';
  let statusLine = '';
  let tone = 'ok';
  if (view.over) {
    statusLine = `이번 달 목표를 ${view.remainingText} 넘겼습니다`;
    tone = 'over';
  } else if (view.met) {
    statusLine = '이번 달 목표만큼 기록했습니다';
    tone = 'ok';
  } else {
    statusLine = `이번 달 목표까지 ${view.remainingText} 남음`;
    tone = 'warn';
  }

  return {
    id: goal.id,
    name: goal.name,
    goalType: goal.goalType,
    typeLabel: '매달 모으기',
    linkLabel: `${categoryName} · ${accountText}`,
    accountText,
    categoryId: goal.categoryId,
    accountId: goal.accountId || '',
    ...view,
    statusLine,
    tone,
  };
}

function formOptions() {
  const accounts = cashAccounts(accountRepository.findAll()).map((item) => ({
    id: item.id,
    label: accountLabel(item),
  }));
  const categories = categoryRepository.findAll()
    .filter((item) => item.group === 'expense')
    .map((item) => ({ id: item.id, name: item.name }));
  return { accounts, categories };
}

function present() {
  const state = getState();
  const asOf = state.asOf || metaRepository.getAsOf();
  const accounts = state.accounts || accountRepository.findAll();
  const categories = state.categories || categoryRepository.findAll();
  const transactions = state.transactions || [];
  const goals = savingsGoalRepository.findAll()
    .filter((item) => !item.archived)
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ko'))
    .map((goal) => presentGoal(goal, { asOf, accounts, categories, transactions }));

  return {
    goals,
    empty: goals.length === 0,
    options: formOptions(),
    monthLabel: `${Number(asOf.slice(5, 7))}월`,
  };
}

function flash(query) {
  return {
    notice: FLASH[query.notice] || '',
    error: FLASH[query.error] || '',
  };
}

function parseGoal(body) {
  const name = form.text(body.name, 40);
  const goalType = form.oneOf(body.goalType, ['balance', 'monthly']);
  const targetAmount = form.integerAmount(String(body.targetAmount ?? '').replace(/,/g, ''));
  const accountId = parseAccountId(body.accountId);
  if (!name || !goalType || targetAmount == null || targetAmount < 1 || targetAmount > MAX_AMOUNT || accountId == null) {
    return null;
  }

  if (goalType === 'balance') {
    return {
      name,
      goalType,
      targetAmount,
      categoryId: '',
      accountId,
      archived: false,
    };
  }

  const categoryId = String(body.categoryId || '').trim();
  const allowed = categoryRepository.findAll().some((item) => item.group === 'expense' && item.id === categoryId);
  if (!allowed) return null;
  return {
    name,
    goalType,
    targetAmount,
    categoryId,
    accountId,
    archived: false,
  };
}

function writeError(err, parsed) {
  if (err.code !== 'WRITE' && err.code !== 'NO_USER') throw err;
  if (parsed && parsed.goalType === 'monthly' && parsed.accountId) return { ok: false, error: 'goal-account' };
  return { ok: false, error: 'goal-write' };
}

async function create(body) {
  const state = getState();
  if (!state.userId) return { ok: false, error: 'goal-write' };
  const active = savingsGoalRepository.findAll().filter((item) => !item.archived);
  if (active.length >= MAX_GOALS) return { ok: false, error: 'goal-limit' };
  const parsed = parseGoal(body);
  if (!parsed) return { ok: false, error: 'goal-invalid' };
  try {
    await savingsGoalRepository.insert({
      ...parsed,
      sortOrder: active.length,
    });
    return { ok: true, notice: 'goal-created' };
  } catch (err) {
    return writeError(err, parsed);
  }
}

async function update(id, body) {
  const current = savingsGoalRepository.findById(id);
  if (!current || current.archived) return { ok: false, error: 'goal-missing' };
  const parsed = parseGoal(body);
  if (!parsed) return { ok: false, error: 'goal-invalid' };
  try {
    await savingsGoalRepository.save({
      ...current,
      ...parsed,
    });
    return { ok: true, notice: 'goal-updated' };
  } catch (err) {
    return writeError(err, parsed);
  }
}

async function remove(id) {
  const current = savingsGoalRepository.findById(id);
  if (!current) return { ok: false, error: 'goal-missing' };
  try {
    await savingsGoalRepository.remove(id);
    return { ok: true, notice: 'goal-deleted' };
  } catch (err) {
    if (err.code === 'WRITE' || err.code === 'NO_USER') return { ok: false, error: 'goal-write' };
    throw err;
  }
}

module.exports = {
  present,
  create,
  update,
  remove,
  flash,
};
