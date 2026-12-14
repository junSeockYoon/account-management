const crypto = require('crypto');
const cardRepository = require('../repositories/cardRepository');
const categoryRepository = require('../repositories/categoryRepository');
const transactionRepository = require('../repositories/transactionRepository');
const metaRepository = require('../repositories/metaRepository');
const { parseKbStatement, normalizeMerchantKey } = require('./kbStatementParser');
const transactionService = require('./transactionService');
const { formatKRW } = require('../utils/format');

const CATEGORY_RULES = [
  { id: 'cafe', re: /커피|카페|메가MGC|스타벅스|이디야|투썸|빽다방|컴포즈|아이즈크림|배스킨|설빙|던킨|도넛|디저트|베이커리|빵/i },
  { id: 'food', re: /버거킹|맥도날드|본죽|빕스|김밥|카츠|쌀국수|민촌|해월|그릭|서브웨이|써브웨이|쿠팡이츠|배달|치킨|피자|족발|삼겹|국수|분식|토스트|비빔밥|한식|중식|일식|식당|음식|김밥|우동|라면|초밥|스시|고기|갈비|찌개|백반|도시락|BHC|비에이치씨|맥도날|롯데리아|맘스터치|엽기|떡볶이|순대|국밥|마라|중식|중식/i },
  { id: 'living', re: /씨유|CU|지에스25|GS25|세븐일레븐|이마트|홈플러스|롯데마트|다이소|올리브영|다이소|편의점|마트|코스트코|더현대|식품/i },
  { id: 'transport', re: /택시|카카오T|우버|버스|지하철|교통|주유|충전|주차|톨게이트|도시철도/i },
  { id: 'telecom', re: /유플러스|LG유플|SKT|KT|통신|인터넷상거래-LG/i },
  { id: 'medical', re: /병원|의원|약국|치과|한의|클리닉|헬스|필의원|톡스/i },
  { id: 'shopping', re: /쿠팡|네이버페이|무신사|아이디어스|카카오|선물하기|KREAM|크림|쇼핑|마켓|스마트스토어|지그재그|에이블리/i },
  { id: 'leisure', re: /영화|CGV|메가박스|롯데시네마|게임|스팀|닌텐도|문화|공연|뮤지엄|전시/i },
  { id: 'housing', re: /관리공단|관리비|공과금|도시가스|전기요금|수도|ETAX|지방세|재산세/i },
  { id: 'subscription', re: /넷플릭스|스포티파이|유튜브|구독|멤버십|애플|Adobe/i },
];

function guessCategoryId(merchant) {
  const categories = categoryRepository.findAll().filter((item) => item.group === 'expense');
  const ids = new Set(categories.map((item) => item.id));
  for (const rule of CATEGORY_RULES) {
    if (rule.re.test(merchant) && ids.has(rule.id)) return rule.id;
  }
  if (ids.has('shopping')) return 'shopping';
  return categories[0] ? categories[0].id : null;
}

const MODEL = () => process.env.DEEPSEEK_MODEL || 'deepseek-flash';

const MATCH_PROMPT = [
  '카드 명세서 한 줄이 이미 적어 둔 거래와 같은 결제인지 고릅니다.',
  '가맹점 이름과 메모는 달라도 됩니다. 날짜는 같고, 금액은 카드 할인만큼 다를 수 있습니다.',
  '이용금액과 청구금액 사이, 또는 그 금액에서 12%·500원 안쪽이면 같은 결제 후보입니다.',
  '같은 날의 다른 결제, 메모가 비어 카테고리만 있는 경우, 확신이 없는 경우는 빼십시오.',
  '후보는 각 줄에 적힌 id만 쓸 수 있습니다. JSON만 반환합니다.',
  '{"matches":[{"row":0,"id":"후보 id"}]}',
  '맞는 것이 없으면 {"matches":[]} 입니다.',
].join('\n');

function amountRelation(existingAmount, row) {
  if (existingAmount === row.amount) return 'principal';
  if (row.usageAmount > 0 && existingAmount === row.usageAmount) return 'usage';
  const targets = [row.amount, row.usageAmount].filter((value, index, list) => value > 0 && list.indexOf(value) === index);
  return targets.some((target) => {
    const gap = Math.abs(existingAmount - target);
    return gap > 0 && gap <= Math.max(500, Math.round(target * 0.12));
  }) ? 'near' : '';
}

function inDiscountWindow(amount, row) {
  if (!(row.usageAmount > 0) || row.usageAmount === row.amount) return false;
  const low = Math.min(row.amount, row.usageAmount);
  const high = Math.max(row.amount, row.usageAmount);
  return amount >= low && amount <= high;
}

function merchantHits(memo, merchant) {
  const key = normalizeMerchantKey(merchant);
  const memoKey = normalizeMerchantKey(memo);
  if (!key || !memoKey) return false;
  return memoKey.includes(key) || key.includes(memoKey);
}

function loadPool(cardId) {
  const names = new Map(categoryRepository.findAll().map((item) => [item.id, item.name]));
  return transactionRepository.findAll()
    .filter((tx) => tx.type === 'expense' && tx.paymentMethod === 'card' && tx.cardId === cardId)
    .map((tx) => ({
      id: tx.id,
      date: tx.date,
      amount: tx.amount,
      memo: tx.memo || '',
      category: names.get(tx.categoryId) || '',
      used: false,
    }));
}

function takeExact(rows, pool, relation, skip) {
  const edges = [];
  rows.forEach((row, index) => {
    if (skip.has(index)) return;
    pool.forEach((tx) => {
      if (tx.used || tx.date !== row.date || amountRelation(tx.amount, row) !== relation) return;
      edges.push({
        index,
        tx,
        named: merchantHits(tx.memo, row.merchant) ? 0 : 1,
      });
    });
  });
  edges.sort((a, b) => a.named - b.named || a.index - b.index || String(a.tx.id).localeCompare(String(b.tx.id)));
  edges.forEach((edge) => {
    if (skip.has(edge.index) || edge.tx.used) return;
    skip.add(edge.index);
    edge.tx.used = true;
  });
}

function nearGroups(rows, pool, skip) {
  const groups = [];
  rows.forEach((row, index) => {
    if (skip.has(index)) return;
    const candidates = pool
      .filter((tx) => !tx.used && tx.date === row.date && amountRelation(tx.amount, row) === 'near')
      .slice(0, 5);
    if (candidates.length) groups.push({ index, row, candidates });
  });
  return groups;
}

function parseMatchText(text, groups) {
  const raw = String(text || '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return new Map();
  let data;
  try {
    data = JSON.parse(raw.slice(start, end + 1));
  } catch (_) {
    return new Map();
  }
  const list = data && Array.isArray(data.matches) ? data.matches : [];
  const byRow = new Map(groups.map((group) => [group.index, group]));
  const picks = new Map();
  const usedIds = new Set();
  list.forEach((item) => {
    const index = Number(item && item.row);
    const group = byRow.get(index);
    const id = item && String(item.id || '');
    if (!group || picks.has(index) || usedIds.has(id)) return;
    const tx = group.candidates.find((candidate) => candidate.id === id && !candidate.used);
    if (!tx) return;
    picks.set(index, tx);
    usedIds.add(id);
  });
  return picks;
}

async function callMatchModel(groups) {
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key || !groups.length) return { ran: false, picks: new Map() };
  const payload = {
    rows: groups.map((group) => ({
      row: group.index,
      date: group.row.date,
      merchant: group.row.merchant,
      usageAmount: group.row.usageAmount,
      billedAmount: group.row.amount,
      candidates: group.candidates.map((tx) => ({
        id: tx.id,
        amount: tx.amount,
        memo: tx.memo,
        category: tx.category,
      })),
    })),
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL(),
        temperature: 0,
        max_tokens: 800,
        thinking: { type: 'disabled' },
        reasoning_effort: 'none',
        messages: [
          { role: 'system', content: MATCH_PROMPT },
          { role: 'user', content: JSON.stringify(payload) },
        ],
      }),
    });
    if (!response.ok) {
      console.error(`[kb-statement] match model ${response.status}`);
      return { ran: false, picks: new Map() };
    }
    const data = await response.json();
    const content = data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : '';
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content) ? content.map((part) => part.text || '').join('') : '';
    return { ran: true, picks: parseMatchText(text, groups) };
  } catch (err) {
    console.error(`[kb-statement] match model ${err.name === 'AbortError' ? 'timeout' : 'failed'}`);
    return { ran: false, picks: new Map() };
  } finally {
    clearTimeout(timer);
  }
}

async function askMatches(groups) {
  const picks = new Map();
  let ran = groups.length === 0;
  for (let offset = 0; offset < groups.length; offset += 20) {
    const chunk = groups.slice(offset, offset + 20);
    const result = await callMatchModel(chunk);
    if (!result.ran) return { ran: false, picks };
    ran = true;
    result.picks.forEach((tx, index) => picks.set(index, tx));
  }
  return { ran, picks };
}

function applyWindowFallback(groups, skip) {
  groups.forEach((group) => {
    if (skip.has(group.index)) return;
    const windowed = group.candidates.filter((tx) => !tx.used && inDiscountWindow(tx.amount, group.row));
    if (windowed.length !== 1) return;
    skip.add(group.index);
    windowed[0].used = true;
  });
}

async function matchStatementRows(rows, pool) {
  const skip = new Set();
  ['principal', 'usage'].forEach((relation) => takeExact(rows, pool, relation, skip));
  const groups = nearGroups(rows, pool, skip);
  const asked = await askMatches(groups);
  if (asked.ran) {
    asked.picks.forEach((tx, index) => {
      if (tx.used || skip.has(index)) return;
      skip.add(index);
      tx.used = true;
    });
    return skip;
  }
  applyWindowFallback(groups, skip);
  return skip;
}

function memoFor(row) {
  if (row.type === 'installment' && row.installmentIndex && row.installmentMonths) {
    return `${row.merchant} (할부 ${row.installmentIndex}/${row.installmentMonths})`.slice(0, 80);
  }
  return String(row.merchant || '').slice(0, 80);
}

function buildTx(row, cardId, categoryId) {
  const tx = {
    type: 'expense',
    amount: row.amount,
    date: row.date,
    memo: memoFor(row),
    categoryId,
    expenseClass: 'variable',
    paymentMethod: 'card',
    cardId,
    accountId: null,
    toAssetType: null,
    toAssetId: null,
    includedInUnpaid: true,
  };
  if (row.type === 'installment' && row.installmentMonths >= 2 && row.installmentIndex >= 1) {
    tx.installmentGroupId = crypto.randomUUID();
    tx.installmentMonths = row.installmentMonths;
    tx.installmentIndex = row.installmentIndex;
    tx.installmentTotal = row.usageAmount;
  }
  return tx;
}

async function importKbStatement({ buffer, password, cardId }) {
  const card = cardRepository.findById(cardId);
  if (!card) return { ok: false, error: 'invalid' };
  if (!buffer || !buffer.length) return { ok: false, error: 'file' };
  if (!String(password || '').trim()) return { ok: false, error: 'password' };

  let rows;
  try {
    rows = await parseKbStatement(buffer, password);
  } catch (err) {
    if (err.code === 'PASSWORD') return { ok: false, error: 'password' };
    return { ok: false, error: 'parse' };
  }

  if (!rows.length) return { ok: false, error: 'empty' };

  const pool = loadPool(card.id);
  const skip = await matchStatementRows(rows, pool);
  let imported = 0;
  let skipped = 0;
  let month = metaRepository.getAsOf().slice(0, 7);

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const categoryId = guessCategoryId(row.merchant);
    if (!categoryId) return { ok: false, error: 'invalid' };

    if (skip.has(index)) {
      skipped += 1;
      continue;
    }
    const tx = buildTx(row, card.id, categoryId);

    if (!await transactionService.commitNew(tx)) {
      return { ok: false, error: 'invalid', month: tx.date.slice(0, 7) };
    }
    imported += 1;
    month = tx.date.slice(0, 7);
  }

  return {
    ok: true,
    notice: 'imported',
    month,
    detail: `새로 ${imported}건 · 중복 건너뜀 ${skipped}건 · 합계 ${formatKRW(rows.reduce((sum, row) => sum + row.amount, 0))}`,
    imported,
    skipped,
  };
}

module.exports = {
  importKbStatement,
  guessCategoryId,
  amountRelation,
  matchStatementRows,
};
