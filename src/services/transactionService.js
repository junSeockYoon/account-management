const crypto = require('crypto');
const accountRepository = require('../repositories/accountRepository');
const savingsRepository = require('../repositories/savingsRepository');
const cardRepository = require('../repositories/cardRepository');
const transactionRepository = require('../repositories/transactionRepository');
const categoryRepository = require('../repositories/categoryRepository');
const metaRepository = require('../repositories/metaRepository');
const recurringRepository = require('../repositories/recurringRepository');
const weeklyChallenge = require('../services/weeklyChallenge');
const cardLimit = require('../services/cardLimit');
const form = require('../utils/form');
const { formatKRW, formatSignedKRW, formatMonthDay, shiftMonth } = require('../utils/format');

const MAX_INSTALLMENTS = 36;

const NOTICES = {
  created: '저장했습니다.',
  'created-installment': '할부로 저장했습니다. 회차별로 나눠 두었습니다.',
  updated: '수정했습니다.',
  deleted: '삭제했습니다.',
  recurring: '매달 고정 지출을 저장했습니다.',
  'recurring-deleted': '고정 지출을 지웠습니다. 이미 만든 거래는 남습니다.',
  imported: '명세서에서 가져왔습니다.',
};

const ERRORS = {
  invalid: '입력값을 다시 확인해 주세요.',
  notfound: '거래를 찾지 못했습니다.',
  nouser: 'Supabase에 가입한 사용자가 없어 저장할 수 없습니다.',
  statement: '미결제 포함 여부를 저장하지 못했습니다. Supabase에서 card-statement.sql을 실행해 주세요.',
  installment: '할부를 저장하지 못했습니다. Supabase에서 installments.sql을 실행해 주세요.',
  cardpay: '카드값 이체를 저장하지 못했습니다. Supabase에서 card-payment.sql을 실행해 주세요.',
  'recur-invalid': '금액, 날짜, 카테고리, 결제 수단을 다시 확인해 주세요.',
  'recur-write': '고정 지출을 저장하지 못했습니다. Supabase에서 recurring.sql을 실행해 주세요.',
  password: '명세서 비밀번호가 올바르지 않습니다.',
  file: '명세서 PDF 파일을 선택해 주세요.',
  parse: '명세서에서 이용내역을 읽지 못했습니다. KB국민카드 PDF인지 확인해 주세요.',
  empty: '가져올 이용내역이 없습니다.',
};

const TYPE_LABELS = { income: '수입', expense: '지출', transfer: '이체' };
const CLASS_LABELS = { fixed: '고정비', variable: '변동비' };

function indexes() {
  return {
    categories: new Map(categoryRepository.findAll().map((item) => [item.id, item])),
    accounts: new Map(accountRepository.findAll().map((item) => [item.id, item])),
    cards: new Map(cardRepository.findAll().map((item) => [item.id, item])),
    savings: new Map(savingsRepository.findAll().map((item) => [item.id, item])),
  };
}

function accountLabel(account) {
  return `${account.bankName} ${account.name}`;
}

function targetLabel(tx, index) {
  if (tx.toAssetType === 'card') {
    const card = index.cards.get(tx.toAssetId);
    return card ? `${card.issuer} ${card.name} 카드값` : '카드 없음';
  }
  if (tx.toAssetType === 'savings') {
    const item = index.savings.get(tx.toAssetId);
    return item ? `${item.bankName} ${item.productName}` : '적금 없음';
  }
  const account = index.accounts.get(tx.toAssetId);
  return account ? accountLabel(account) : '계좌 없음';
}

function methodText(tx, index) {
  if (tx.type === 'transfer') {
    const source = index.accounts.get(tx.accountId);
    return `${source ? accountLabel(source) : '계좌 없음'} → ${targetLabel(tx, index)}`;
  }
  if (tx.paymentMethod === 'card') {
    const card = index.cards.get(tx.cardId);
    return card ? `${card.issuer} ${card.name}` : '카드';
  }
  const account = index.accounts.get(tx.accountId);
  const name = account ? accountLabel(account) : '계좌 없음';
  return tx.paymentMethod === 'cash' ? `현금 · ${name}` : name;
}

function monthOptions(transactions, asOf) {
  const months = new Set(transactions.map((tx) => tx.date.slice(0, 7)));
  months.add(asOf.slice(0, 7));
  return [...months].sort((a, b) => b.localeCompare(a)).map((value) => {
    const [year, month] = value.split('-');
    return { value, label: `${year}년 ${Number(month)}월` };
  });
}

function shortAmount(amount) {
  const rounded = Math.round(Math.abs(Number(amount) || 0));
  if (rounded < 10000) return rounded.toLocaleString('ko-KR');
  const man = Math.round(rounded / 1000) / 10;
  const digits = Number.isInteger(man)
    ? man.toLocaleString('ko-KR')
    : man.toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${digits}만`;
}

function pageHref(params) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value) search.set(key, value);
  });
  const text = search.toString();
  return text ? `/transactions?${text}` : '/transactions';
}

const WEEKDAY_LABELS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];

function dayTitle(iso) {
  const [year, month, day] = iso.split('-').map(Number);
  const weekday = WEEKDAY_LABELS[new Date(year, month - 1, day).getDay()] || '';
  return `${weekday} ${formatMonthDay(iso)}`.trim();
}

function buildGroups(rows) {
  const groups = [];
  rows.forEach((row) => {
    const item = (({ form, search, amount, ...rest }) => rest)(row);
    let group = groups[groups.length - 1];
    if (!group || group.date !== row.date) {
      group = {
        date: row.date,
        title: dayTitle(row.date),
        expense: 0,
        income: 0,
        transfer: 0,
        items: [],
      };
      groups.push(group);
    }
    group[row.type] += row.amount;
    group.items.push(item);
  });
  return groups.map((group) => ({
    date: group.date,
    title: group.title,
    totalText: group.expense > 0
      ? `지출 ${formatKRW(group.expense)}`
      : group.income > 0
        ? `수입 ${formatKRW(group.income)}`
        : group.transfer > 0
          ? `이체 ${formatKRW(group.transfer)}`
          : '',
    items: group.items,
  }));
}

function buildCalendar(transactions, monthKey, asOf, selectedDay, hrefParams) {
  const [year, month] = monthKey.split('-').map(Number);
  const startWeekday = new Date(year, month - 1, 1).getDay();
  const daysInMonth = new Date(year, month, 0).getDate();
  const totals = new Map();
  transactions.forEach((tx) => {
    if (!tx.date.startsWith(monthKey) || (tx.type !== 'expense' && tx.type !== 'income')) return;
    const current = totals.get(tx.date) || { expense: 0, income: 0 };
    current[tx.type] += tx.amount;
    totals.set(tx.date, current);
  });

  const cells = Array.from({ length: startWeekday }, () => ({ blank: true }));
  for (let day = 1; day <= daysInMonth; day += 1) {
    const iso = `${monthKey}-${String(day).padStart(2, '0')}`;
    const sum = totals.get(iso) || { expense: 0, income: 0 };
    const weekday = (startWeekday + day - 1) % 7;
    cells.push({
      blank: false,
      day,
      iso,
      href: pageHref({ ...hrefParams, month: monthKey, day: iso }),
      weekdayTone: weekday === 0 ? 'sun' : weekday === 6 ? 'sat' : 'day',
      future: iso > asOf,
      today: iso === asOf,
      selected: iso === selectedDay,
      expenseText: sum.expense ? shortAmount(sum.expense) : '',
      incomeText: sum.income ? shortAmount(sum.income) : '',
    });
  }
  while (cells.length % 7 !== 0) cells.push({ blank: true });

  return {
    label: `${year}년 ${month}월`,
    weekdays: ['일', '월', '화', '수', '목', '금', '토'],
    cells,
  };
}

function monthFrom(body) {
  const date = form.isoDate(body && body.date);
  if (date) return date.slice(0, 7);
  const month = String((body && body.month) || '');
  return /^\d{4}-\d{2}$/.test(month) ? month : metaRepository.getAsOf().slice(0, 7);
}

function fail(error, body) {
  return { ok: false, error, month: monthFrom(body) };
}

function ok(notice, month, detail) {
  return { ok: true, notice, month, detail: detail || '' };
}

function cleanDetail(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 160);
}

function saveDetail(...parts) {
  return cleanDetail(parts.filter(Boolean).join(' '));
}

function categoryOf(id, group) {
  const category = categoryRepository.findAll().find((item) => item.id === id);
  return category && category.group === group ? category.id : null;
}

function parseTarget(value) {
  const [type, id] = String(value || '').split(':');
  if (type === 'account' && accountRepository.findById(id)) return { type, id };
  if (type === 'savings' && savingsRepository.findById(id)) return { type, id };
  const card = type === 'card' ? cardRepository.findById(id) : null;
  if (card && card.type === 'credit') return { type, id };
  return null;
}

function splitAmounts(total, months) {
  const base = Math.floor(total / months);
  const rem = total - base * months;
  return Array.from({ length: months }, (_, index) => (index === 0 ? base + rem : base));
}

function parseInstallmentMonths(body, tx) {
  if (tx.type !== 'expense' || tx.paymentMethod !== 'card') return 1;
  const card = cardRepository.findById(tx.cardId);
  if (!card || card.type !== 'credit') return 1;
  const raw = String(body.installmentMonths ?? '1').trim();
  if (!/^\d{1,2}$/.test(raw)) return null;
  const months = Number(raw);
  if (months < 1 || months > MAX_INSTALLMENTS) return null;
  if (months >= 2 && tx.amount < months) return null;
  return months;
}

function parse(body) {
  const type = form.oneOf(body.type, ['income', 'expense', 'transfer']);
  const amount = form.integerAmount(body.amount);
  const date = form.isoDate(body.date);
  const memo = form.optionalText(body.memo, 80);
  if (!type || !amount || !date || memo == null) return null;

  const tx = {
    type,
    amount,
    date,
    memo,
    categoryId: null,
    expenseClass: null,
    paymentMethod: null,
    cardId: null,
    accountId: null,
    toAssetType: null,
    toAssetId: null,
  };

  if (type === 'expense') {
    const expenseClass = form.oneOf(body.expenseClass, ['fixed', 'variable']);
    const paymentMethod = form.oneOf(body.paymentMethod, ['card', 'account', 'cash']);
    const categoryId = categoryOf(body.categoryId, 'expense');
    if (!expenseClass || !paymentMethod || !categoryId) return null;
    tx.expenseClass = expenseClass;
    tx.paymentMethod = paymentMethod;
    tx.categoryId = categoryId;
    if (paymentMethod === 'card') {
      const card = cardRepository.findById(body.cardId);
      if (!card) return null;
      if (card.type === 'debit' && !accountRepository.findById(card.linkedAccountId)) return null;
      tx.cardId = card.id;
    } else {
      const account = accountRepository.findById(body.accountId);
      if (!account) return null;
      tx.accountId = account.id;
    }
    return tx;
  }

  if (type === 'income') {
    const paymentMethod = form.oneOf(body.paymentMethod, ['account', 'cash']);
    const categoryId = categoryOf(body.categoryId, 'income');
    const account = accountRepository.findById(body.accountId);
    if (!paymentMethod || !categoryId || !account) return null;
    tx.paymentMethod = paymentMethod;
    tx.categoryId = categoryId;
    tx.accountId = account.id;
    return tx;
  }

  const source = accountRepository.findById(body.accountId);
  const target = parseTarget(body.toAsset);
  if (!source || !target || (target.type === 'account' && target.id === source.id)) return null;
  tx.categoryId = 'transfer';
  tx.paymentMethod = 'account';
  tx.accountId = source.id;
  tx.toAssetType = target.type;
  tx.toAssetId = target.id;
  return tx;
}

// shortcut: 잔액이 부족해도 기록한다. 거절하려면 적용 전에 잔액을 보면 된다.
function apply(tx, sign) {
  const amount = tx.amount * sign;
  if (tx.type === 'expense') {
    if (tx.paymentMethod === 'card') {
      const card = cardRepository.findById(tx.cardId);
      if (!card) return false;
      if (card.type === 'credit') {
        // 미결제는 카드사 금액을 직접 적은 값이다. 내역을 넣어도 바꾸지 않는다.
        return true;
      }
      const account = accountRepository.findById(card.linkedAccountId);
      if (!account) return false;
      account.balance -= amount;
      return true;
    }
    const account = accountRepository.findById(tx.accountId);
    if (!account) return false;
    account.balance -= amount;
    return true;
  }
  if (tx.type === 'income') {
    const account = accountRepository.findById(tx.accountId);
    if (!account) return false;
    account.balance += amount;
    return true;
  }
  const source = accountRepository.findById(tx.accountId);
  if (!source || (tx.toAssetType !== 'card' && source.id === tx.toAssetId)) return false;
  if (tx.toAssetType === 'card') {
    const card = cardRepository.findById(tx.toAssetId);
    if (!card || card.type !== 'credit') return false;
    source.balance -= amount;
    card.unpaidAmount = Math.max(0, (Number(card.unpaidAmount) || 0) - amount);
    return true;
  }
  if (tx.toAssetType === 'savings') {
    const target = savingsRepository.findById(tx.toAssetId);
    if (!target) return false;
    source.balance -= amount;
    target.accumulated += amount;
    return true;
  }
  const target = tx.toAssetType === 'account' ? accountRepository.findById(tx.toAssetId) : null;
  if (!target) return false;
  source.balance -= amount;
  target.balance += amount;
  return true;
}

function blankForm(asOf) {
  const expense = categoryRepository.findAll().find((item) => item.group === 'expense');
  return {
    type: 'expense',
    amount: '',
    date: asOf,
    paymentMethod: 'card',
    cardId: '',
    accountId: '',
    toAsset: '',
    categoryId: expense ? expense.id : '',
    expenseClass: 'variable',
    memo: '',
    installmentMonths: '1',
    installmentLocked: false,
    installmentLabel: '',
  };
}

function installmentChoices() {
  return [
    { value: '1', label: '일시불' },
    ...Array.from({ length: MAX_INSTALLMENTS - 1 }, (_, index) => {
      const months = index + 2;
      return { value: String(months), label: `${months}개월` };
    }),
  ];
}

function formChoices(index) {
  return {
    categories: categoryRepository.findAll().map((item) => ({
      id: item.id,
      name: item.name,
      group: item.group,
    })),
    accounts: accountRepository.findAll().map((item) => ({ id: item.id, label: accountLabel(item) })),
    cards: cardRepository.findAll().map((item) => ({
      id: item.id,
      label: `${item.issuer} ${item.name}`,
      credit: item.type === 'credit',
    })),
    targets: [
      ...accountRepository.findAll().map((item) => ({
        value: `account:${item.id}`,
        label: accountLabel(item),
      })),
      ...savingsRepository.findAll().map((item) => ({
        value: `savings:${item.id}`,
        label: `${item.bankName} ${item.productName}`,
      })),
      ...cardRepository.findAll()
        .filter((item) => item.type === 'credit')
        .map((item) => ({
          value: `card:${item.id}`,
          label: `카드값 · ${item.issuer} ${item.name}`,
        })),
    ],
    recurring: recurringRepository.findAll()
      .map((item) => presentRecurring(item, index))
      .sort((a, b) => a.chargeDay - b.chargeDay || a.title.localeCompare(b.title, 'ko')),
    installmentMonths: installmentChoices(),
  };
}

function getEntry(query) {
  const asOf = metaRepository.getAsOf();
  const index = indexes();
  const tx = query.id ? transactionRepository.findById(query.id) : null;
  const profile = metaRepository.getProfile();
  return {
    asOf,
    editingId: tx ? tx.id : '',
    form: tx ? decorate(tx, index).form : blankForm(asOf),
    notice: NOTICES[query.notice] || '',
    error: tx || !query.id ? (ERRORS[query.error] || '') : ERRORS.notfound,
    billGuide: cardLimit.entryGuide(
      transactionRepository.findAll(),
      asOf,
      profile.cardCycleDay,
      cardRepository.findAll(),
    ),
    ...formChoices(index),
  };
}

function getPage(query) {
  const asOf = metaRepository.getAsOf();
  const transactions = transactionRepository.findAll();
  const months = monthOptions(transactions, asOf);
  const known = new Set(months.map((item) => item.value));
  const month = query.month === 'all' || known.has(query.month) ? query.month : asOf.slice(0, 7);
  const type = TYPE_LABELS[query.type] ? query.type : 'all';
  const q = String(query.q || '').trim().slice(0, 40);
  const needle = q.toLowerCase();
  const calendarKey = month === 'all' ? asOf.slice(0, 7) : month;
  const day = month !== 'all' && form.isoDate(query.day) === query.day && query.day.startsWith(`${month}-`)
    ? query.day
    : '';
  const index = indexes();
  const hrefParams = { type: type === 'all' ? '' : type, q };
  const monthIndex = months.findIndex((item) => item.value === calendarKey);

  const rows = transactions
    .filter((tx) => month === 'all' || tx.date.startsWith(month))
    .filter((tx) => !day || tx.date === day)
    .map((tx) => decorate(tx, index))
    .filter((row) => !needle || row.search.includes(needle))
    .filter((row) => type === 'all' || row.type === type)
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));

  const totals = { expense: 0, income: 0, transfer: 0 };
  rows.forEach((row) => {
    totals[row.type] += row.amount;
  });

  const filterBase = {
    month: month === 'all' ? 'all' : month,
    q,
    day,
  };
  const monthNavBase = { type: type === 'all' ? '' : type, q };

  return {
    month,
    type,
    q,
    day,
    dayLabel: day ? dayTitle(day) : '',
    clearDayHref: day ? pageHref({ month, ...hrefParams }) : '',
    asOf,
    monthLabel: month === 'all' ? '전체 기간' : `${calendarKey.slice(0, 4)}년 ${Number(calendarKey.slice(5, 7))}월`,
    prevMonthHref: month !== 'all' && monthIndex >= 0 && months[monthIndex + 1]
      ? pageHref({ month: months[monthIndex + 1].value, ...monthNavBase })
      : '',
    nextMonthHref: month !== 'all' && monthIndex > 0
      ? pageHref({ month: months[monthIndex - 1].value, ...monthNavBase })
      : '',
    allHref: pageHref({ month: 'all', ...monthNavBase }),
    months,
    types: [
      { value: 'all', label: '전체' },
      { value: 'expense', label: '지출' },
      { value: 'income', label: '수입' },
      { value: 'transfer', label: '이체' },
    ].map((item) => ({
      ...item,
      active: type === item.value,
      href: pageHref({
        ...filterBase,
        type: item.value === 'all' ? '' : item.value,
      }),
    })),
    totals: {
      expenseText: formatKRW(totals.expense),
      incomeText: formatKRW(totals.income),
      transferText: formatKRW(totals.transfer),
      count: rows.length,
      headline: type === 'income'
        ? `수입 ${formatKRW(totals.income)}`
        : type === 'transfer'
          ? `이체 ${formatKRW(totals.transfer)}`
          : `지출 ${formatKRW(totals.expense)}`,
    },
    groups: buildGroups(rows),
    calendar: {
      ...buildCalendar(transactions, calendarKey, asOf, day, hrefParams),
      open: query.calendar === '1',
      prevHref: monthIndex >= 0 && months[monthIndex + 1]
        ? pageHref({ month: months[monthIndex + 1].value, ...hrefParams, calendar: '1' })
        : '',
      nextHref: monthIndex > 0
        ? pageHref({ month: months[monthIndex - 1].value, ...hrefParams, calendar: '1' })
        : '',
    },
    notice: NOTICES[query.notice] || '',
    detail: cleanDetail(query.detail),
    error: ERRORS[query.error] || '',
  };
}

function presentRecurring(item, index) {
  const category = index.categories.get(item.categoryId);
  const where = item.paymentMethod === 'card'
    ? (index.cards.get(item.cardId) ? `${index.cards.get(item.cardId).issuer} ${index.cards.get(item.cardId).name}` : '카드')
    : (() => {
      const account = index.accounts.get(item.accountId);
      const name = account ? accountLabel(account) : '계좌 없음';
      return item.paymentMethod === 'cash' ? `현금 · ${name}` : name;
    })();
  return {
    id: item.id,
    chargeDay: item.chargeDay,
    title: item.memo || (category ? category.name : '고정 지출'),
    detail: `매월 ${item.chargeDay}일 · ${category ? category.name : '카테고리 없음'} · ${where}`,
    amountText: formatKRW(item.amount),
  };
}

function decorate(tx, index) {
  const category = index.categories.get(tx.categoryId);
  const where = methodText(tx, index);
  const classLabel = CLASS_LABELS[tx.expenseClass] || '';
  const signed = tx.type === 'expense' ? -tx.amount : tx.amount;
  const asOf = metaRepository.getAsOf();
  const cycleDay = metaRepository.getProfile().cardCycleDay;
  const creditCard = tx.paymentMethod === 'card' && index.cards.get(tx.cardId) && index.cards.get(tx.cardId).type === 'credit';
  const bill = tx.type === 'expense' && creditCard
    ? cardLimit.billFor(tx, asOf, cycleDay, [...index.cards.values()])
    : null;
  const installment = tx.installmentMonths >= 2 && tx.installmentIndex >= 1
    ? {
      label: `${tx.installmentIndex}/${tx.installmentMonths}회`,
      totalText: formatKRW(tx.installmentTotal || 0),
    }
    : null;
  return {
    id: tx.id,
    date: tx.date,
    type: tx.type,
    amount: tx.amount,
    dateText: formatMonthDay(tx.date),
    typeLabel: TYPE_LABELS[tx.type],
    classLabel,
    categoryName: category ? category.name : '기타',
    categoryColor: category && /^#[0-9A-Fa-f]{6}$/.test(category.color) ? category.color : '#94A3B8',
    billLabel: bill ? bill.label : '',
    installmentLabel: installment ? installment.label : '',
    where,
    memo: tx.memo,
    amountText: tx.type === 'transfer' ? formatKRW(tx.amount) : formatSignedKRW(signed),
    tone: tx.type === 'income' ? 'up' : tx.type === 'expense' ? 'down' : 'flat',
    confirmLabel: tx.memo || (category ? category.name : '이 거래'),
    statement: tx.type === 'expense' && creditCard
      ? { included: tx.includedInUnpaid !== false }
      : null,
    search: [
      tx.memo,
      category ? category.name : '',
      where,
      TYPE_LABELS[tx.type],
      classLabel,
      installment ? installment.label : '',
    ]
      .join(' ')
      .toLowerCase(),
    form: {
      type: tx.type,
      amount: tx.amount,
      date: tx.date,
      paymentMethod: tx.paymentMethod || 'account',
      cardId: tx.cardId || '',
      accountId: tx.accountId || '',
      toAsset: tx.toAssetType ? `${tx.toAssetType}:${tx.toAssetId}` : '',
      categoryId: tx.categoryId,
      expenseClass: tx.expenseClass || 'variable',
      memo: tx.memo || '',
      installmentMonths: tx.installmentMonths >= 2 ? String(tx.installmentMonths) : '1',
      installmentLocked: Boolean(tx.installmentGroupId),
      installmentLabel: installment
        ? `${installment.label} · 총액 ${installment.totalText}`
        : '',
    },
  };
}

function writeFailure(err) {
  if (err.code === 'NO_USER') return { ok: false, error: 'nouser' };
  if (err.code === 'WRITE') return { ok: false, error: 'invalid' };
  return null;
}

async function saveEffects(tx) {
  const jobs = [];
  const account = tx.accountId && accountRepository.findById(tx.accountId);
  if (account) jobs.push(accountRepository.save(account));
  if (tx.paymentMethod === 'card' && tx.cardId) {
    const card = cardRepository.findById(tx.cardId);
    if (card) {
      jobs.push(cardRepository.save(card));
      const linked = card.linkedAccountId && accountRepository.findById(card.linkedAccountId);
      if (linked) jobs.push(accountRepository.save(linked));
    }
  }
  if (tx.toAssetType === 'savings') {
    const target = savingsRepository.findById(tx.toAssetId);
    if (target) jobs.push(savingsRepository.save(target));
  }
  if (tx.toAssetType === 'account') {
    const target = accountRepository.findById(tx.toAssetId);
    if (target) jobs.push(accountRepository.save(target));
  }
  if (tx.toAssetType === 'card') {
    const card = cardRepository.findById(tx.toAssetId);
    if (card) jobs.push(cardRepository.save(card));
  }
  await Promise.all(jobs);
}

async function commitNew(tx) {
  const row = { ...tx, balanceApplied: true };
  if (row.includedInUnpaid === undefined && row.paymentMethod === 'card') {
    const card = cardRepository.findById(row.cardId);
    if (card && card.type === 'credit') row.includedInUnpaid = false;
  }
  if (!apply(row, 1)) return false;
  await transactionRepository.insert(row);
  await saveEffects(row);
  return true;
}

async function commitInstallments(tx, months) {
  const amounts = splitAmounts(tx.amount, months);
  const groupId = crypto.randomUUID();
  const rows = amounts.map((amount, index) => ({
    ...tx,
    amount,
    date: shiftMonth(tx.date, index),
    balanceApplied: true,
    includedInUnpaid: false,
    installmentGroupId: groupId,
    installmentMonths: months,
    installmentIndex: index + 1,
    installmentTotal: tx.amount,
  }));
  for (const row of rows) {
    if (!apply(row, 1)) return null;
  }
  for (const row of rows) {
    await transactionRepository.insert(row);
  }
  await saveEffects(rows[0]);
  return rows[0];
}

async function create(body) {
  const parsed = parse(body);
  if (!parsed) return fail('invalid', body);
  const months = parseInstallmentMonths(body, parsed);
  if (months == null) return fail('invalid', body);
  try {
    if (months >= 2) {
      const first = await commitInstallments(parsed, months);
      if (!first) return fail('invalid', body);
      return ok(
        'created-installment',
        first.date.slice(0, 7),
        saveDetail(
          `${months}개월 · 1회 ${formatKRW(first.amount)}`,
          weeklyChallenge.savedText(first),
          cardLimit.billSavedText(first),
        ),
      );
    }
    if (!await commitNew(parsed)) return fail('invalid', body);
  } catch (err) {
    if (err.code === 'WRITE' && months >= 2) {
      return { ok: false, error: 'installment', month: parsed.date.slice(0, 7) };
    }
    const failed = writeFailure(err);
    if (failed && parsed.toAssetType === 'card') {
      return { ok: false, error: 'cardpay', month: parsed.date.slice(0, 7) };
    }
    if (failed) return { ...failed, month: parsed.date.slice(0, 7) };
    throw err;
  }
  return ok(
    'created',
    parsed.date.slice(0, 7),
    saveDetail(weeklyChallenge.savedText(parsed), cardLimit.billSavedText(parsed)),
  );
}

async function update(id, body) {
  const parsed = parse(body);
  if (!parsed) return fail('invalid', body);
  const tx = transactionRepository.findById(id);
  if (!tx) return fail('notfound', body);
  const previous = { ...tx };
  const installmentFields = {
    installmentGroupId: tx.installmentGroupId || '',
    installmentMonths: tx.installmentMonths,
    installmentIndex: tx.installmentIndex,
    installmentTotal: tx.installmentTotal,
  };
  if (tx.balanceApplied) {
    apply(tx, -1);
    if (!apply({ ...tx, ...parsed }, 1)) {
      apply(tx, 1);
      return fail('invalid', body);
    }
  }
  Object.assign(tx, parsed, installmentFields);
  try {
    await transactionRepository.save(tx);
    await saveEffects(previous);
    await saveEffects(tx);
  } catch (err) {
    const failed = writeFailure(err);
    if (failed && (tx.toAssetType === 'card' || previous.toAssetType === 'card')) {
      return { ok: false, error: 'cardpay', month: tx.date.slice(0, 7) };
    }
    if (failed) return { ...failed, month: tx.date.slice(0, 7) };
    throw err;
  }
  return ok(
    'updated',
    tx.date.slice(0, 7),
    saveDetail(weeklyChallenge.savedText(tx), cardLimit.billSavedText(tx)),
  );
}

async function remove(id, body) {
  const tx = transactionRepository.findById(id);
  if (!tx) return fail('notfound', body);
  const month = tx.date.slice(0, 7);
  if (tx.balanceApplied) apply(tx, -1);
  try {
    await transactionRepository.remove(id);
    await saveEffects(tx);
  } catch (err) {
    const failed = writeFailure(err);
    if (failed) return { ...failed, month };
    throw err;
  }
  return ok('deleted', month, weeklyChallenge.savedText(tx));
}

async function setStatement(id, body) {
  const tx = transactionRepository.findById(id);
  if (!tx) return fail('notfound', body);
  const card = tx.paymentMethod === 'card' ? cardRepository.findById(tx.cardId) : null;
  if (tx.type !== 'expense' || !card || card.type !== 'credit') return fail('invalid', body);
  const raw = body.included;
  const value = Array.isArray(raw) ? raw[raw.length - 1] : raw;
  tx.includedInUnpaid = value === '1';
  try {
    await transactionRepository.save(tx);
  } catch (err) {
    const failed = writeFailure(err);
    if (failed) return { ...failed, error: 'statement', month: monthFrom(body) };
    throw err;
  }
  return ok('statement', monthFrom(body));
}

module.exports = { getPage, getEntry, create, update, remove, commitNew, setStatement };
