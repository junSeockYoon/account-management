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

function dedupeKey(date, amount, merchant, cardId) {
  return `${date}|${amount}|${normalizeMerchantKey(merchant)}|${cardId}`;
}

function existingKeyCounts(cardId) {
  const counts = new Map();
  transactionRepository.findAll().forEach((tx) => {
    if (tx.type !== 'expense' || tx.paymentMethod !== 'card' || tx.cardId !== cardId) return;
    const key = dedupeKey(tx.date, tx.amount, tx.memo || '', cardId);
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  return counts;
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

function isDuplicate(counts, row, cardId, memo) {
  const amounts = [...new Set([row.amount, row.usageAmount].filter((value) => value > 0))];
  for (const amount of amounts) {
    const key = dedupeKey(row.date, amount, memo, cardId);
    const left = counts.get(key) || 0;
    if (left > 0) {
      counts.set(key, left - 1);
      return true;
    }
  }
  return false;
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

  const counts = existingKeyCounts(card.id);
  let imported = 0;
  let skipped = 0;
  let month = metaRepository.getAsOf().slice(0, 7);

  for (const row of rows) {
    const categoryId = guessCategoryId(row.merchant);
    if (!categoryId) return { ok: false, error: 'invalid' };

    const tx = buildTx(row, card.id, categoryId);
    if (isDuplicate(counts, row, card.id, tx.memo)) {
      skipped += 1;
      continue;
    }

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

module.exports = { importKbStatement, guessCategoryId, dedupeKey };
