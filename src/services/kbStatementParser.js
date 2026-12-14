const path = require('path');
const { pathToFileURL } = require('url');

const DATE_RE = /^(\d{2})\.(\d{2})\.(\d{2})$/;
const MONEY_RE = /^-?\d{1,3}(,\d{3})*$/;
const INSTALLMENT_RE = /^(\d{1,2})\/(\d{1,2})$/;
const Y_TOLERANCE = 1.5;

let pdfjsModulePromise;

function parseMoney(text) {
  const raw = String(text || '').replace(/,/g, '').trim();
  if (!/^-?\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

function toIsoDate(yy, mm, dd) {
  const year = 2000 + Number(yy);
  const month = Number(mm);
  const day = Number(dd);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function classifyToken(token) {
  const { x, t } = token;
  if (DATE_RE.test(t) && x < 40) return { kind: 'date', value: t };
  if (x >= 40 && x < 100) return { kind: 'card', value: t };
  if ((t === '일시불' || t === '할부') && x >= 100 && x < 135) return { kind: 'type', value: t };
  if (INSTALLMENT_RE.test(t) && x >= 320 && x < 370) {
    const [, index, months] = t.match(INSTALLMENT_RE);
    return { kind: 'installment', index: Number(index), months: Number(months) };
  }
  if (MONEY_RE.test(t)) {
    const amount = parseMoney(t);
    if (amount == null) return { kind: 'text', value: t };
    if (x >= 250 && x < 330) return { kind: 'usage', value: amount };
    if (x >= 360 && x < 430) return { kind: 'principal', value: amount };
    if (x >= 430 && x < 470) return { kind: 'fee', value: amount };
    if (x >= 470) return { kind: 'remain', value: amount };
    return { kind: 'money', value: amount, x };
  }
  if (x >= 130 && x < 260 && t !== 'P') return { kind: 'merchant', value: t };
  return { kind: 'text', value: t };
}

function clusterLines(items) {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const item of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - item.y) <= Y_TOLERANCE) {
      last.tokens.push(item);
      continue;
    }
    lines.push({ y: item.y, tokens: [item] });
  }
  return lines.map((line) => ({
    y: line.y,
    tokens: line.tokens.sort((a, b) => a.x - b.x),
  }));
}

function buildRow(parts) {
  const dateMatch = String(parts.date || '').match(DATE_RE);
  if (!dateMatch) return null;
  const date = toIsoDate(dateMatch[1], dateMatch[2], dateMatch[3]);
  if (!date) return null;

  const merchant = String(parts.merchant || '').replace(/\s+/g, ' ').trim();
  if (/^My WE:SH/i.test(merchant)) return null;

  const usage = parts.usage;
  const principal = parts.principal != null ? parts.principal : usage;
  if (principal == null || principal <= 0) return null;

  return {
    date,
    cardLabel: String(parts.card || '').trim(),
    type: parts.type === '할부' ? 'installment' : 'lump',
    merchant: merchant || '가맹점 미상',
    usageAmount: usage != null ? usage : principal,
    amount: principal,
    installmentIndex: parts.installmentIndex || null,
    installmentMonths: parts.installmentMonths || null,
  };
}

function lineParts(tokens) {
  const parts = {
    date: '',
    card: '',
    type: '',
    merchant: '',
    usage: null,
    principal: null,
    installmentIndex: null,
    installmentMonths: null,
  };
  const merchants = [];
  for (const token of tokens) {
    const item = classifyToken(token);
    if (item.kind === 'date') parts.date = item.value;
    else if (item.kind === 'card') parts.card = item.value;
    else if (item.kind === 'type') parts.type = item.value;
    else if (item.kind === 'merchant') merchants.push(item.value);
    else if (item.kind === 'usage') parts.usage = item.value;
    else if (item.kind === 'principal') parts.principal = item.value;
    else if (item.kind === 'installment') {
      parts.installmentIndex = item.index;
      parts.installmentMonths = item.months;
    }
  }
  parts.merchant = merchants.join(' ').trim();
  return parts;
}

function isBenefitLine(parts, tokens) {
  const text = tokens.map((item) => item.t).join(' ');
  if (/^My WE:SH/i.test(parts.merchant) || /My WE:SH/i.test(text)) return true;
  if (parts.usage != null && parts.usage < 0) return true;
  if (parts.principal != null && parts.principal < 0) return true;
  return false;
}

function extractItems(content) {
  return content.items
    .filter((item) => item && item.str && String(item.str).trim())
    .map((item) => ({
      t: String(item.str).trim(),
      x: item.transform[4],
      y: item.transform[5],
    }));
}

function fail(code, cause) {
  const error = new Error(code.toLowerCase());
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

async function loadPdfjs() {
  if (!pdfjsModulePromise) {
    pdfjsModulePromise = (async () => {
      const pdfPath = require.resolve('pdfjs-dist/legacy/build/pdf.mjs');
      const pdfjs = await import(pathToFileURL(pdfPath).href);
      try {
        const workerPath = require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
        pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;
      } catch (_) {
        // Worker optional in Node; fake worker may be used instead.
      }
      return pdfjs;
    })();
  }
  return pdfjsModulePromise;
}

function standardFontDataUrl() {
  try {
    const pdfPath = require.resolve('pdfjs-dist/legacy/build/pdf.mjs');
    const root = path.dirname(path.dirname(path.dirname(pdfPath)));
    return pathToFileURL(path.join(root, 'standard_fonts') + path.sep).href;
  } catch (_) {
    return undefined;
  }
}

async function loadPdf(buffer, password) {
  let pdfjs;
  try {
    pdfjs = await loadPdfjs();
  } catch (err) {
    console.error('[kb-statement] pdfjs load failed', err);
    throw fail('PARSE', err);
  }

  try {
    const options = {
      data: new Uint8Array(buffer),
      password: String(password || '').trim(),
      useSystemFonts: true,
      isEvalSupported: false,
      useWorkerFetch: false,
      isOffscreenCanvasSupported: false,
      disableFontFace: true,
    };
    const fonts = standardFontDataUrl();
    if (fonts) options.standardFontDataUrl = fonts;

    return await pdfjs.getDocument(options).promise;
  } catch (err) {
    const name = String((err && (err.name || err.message)) || '');
    if (/PasswordException|NeedPassword|IncorrectPassword|password/i.test(name)) {
      throw fail('PASSWORD', err);
    }
    console.error('[kb-statement] pdf open failed', err);
    throw fail('PARSE', err);
  }
}

async function parseKbStatement(buffer, password) {
  const doc = await loadPdf(buffer, password);
  const rows = [];
  let pendingMerchant = '';

  for (let pageNum = 1; pageNum <= doc.numPages; pageNum += 1) {
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();
    const lines = clusterLines(extractItems(content));

    for (const line of lines) {
      const text = line.tokens.map((item) => item.t).join(' ');
      if (/이용일|이용카드|이용가맹점|카드 이용내역|카드별 이용금액/.test(text)) continue;

      const parts = lineParts(line.tokens);
      if (isBenefitLine(parts, line.tokens)) {
        pendingMerchant = '';
        continue;
      }

      if (!parts.date) {
        if (parts.merchant && !parts.usage && parts.principal == null) {
          pendingMerchant = parts.merchant;
        }
        continue;
      }

      if (!parts.merchant && pendingMerchant) {
        parts.merchant = pendingMerchant;
      }
      pendingMerchant = '';

      const row = buildRow(parts);
      if (row) rows.push(row);
    }
  }

  return rows;
}

function normalizeMerchantKey(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\(주\)|주식회사|㈜/g, '')
    .replace(/할부\s*\d+\s*\/\s*\d+/g, '')
    .replace(/[^0-9a-z가-힣]/gi, '')
    .slice(0, 48);
}

module.exports = { parseKbStatement, normalizeMerchantKey };
