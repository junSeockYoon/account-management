(function () {
  document.addEventListener('submit', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLFormElement) || !target.hasAttribute('data-confirm')) return;
    const label = target.getAttribute('data-confirm') || '이 거래';
    if (!window.confirm(`${label} 항목을 삭제할까요?`)) event.preventDefault();
  });
})();

(function () {
  document.querySelectorAll('details').forEach((details) => {
    const label = details.querySelector('summary span:last-child');
    if (!label) return;
    const sync = () => {
      label.textContent = details.open ? '접기' : '펼치기';
    };
    details.addEventListener('toggle', sync);
    sync();
  });
})();

(function () {
  document.querySelectorAll('[data-tx-row]').forEach((row) => {
    const toggle = row.querySelector('[data-tx-toggle]');
    const actions = row.querySelector('[data-tx-actions]');
    if (!toggle || !actions) return;
    toggle.addEventListener('click', () => {
      const open = actions.classList.toggle('hidden') === false;
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      document.querySelectorAll('[data-tx-actions]').forEach((other) => {
        if (other === actions) return;
        other.classList.add('hidden');
        const otherToggle = other.closest('[data-tx-row]')?.querySelector('[data-tx-toggle]');
        if (otherToggle) otherToggle.setAttribute('aria-expanded', 'false');
      });
    });
  });
})();

(function () {
  const root = document.getElementById('tx-entry');
  if (!root) return;
  const form = root.querySelector('[data-editor]');
  if (!form) return;
  const hint = root.querySelector('[data-bill-hint]');
  const guideNode = document.getElementById('bill-guide');
  let guide = null;
  if (guideNode) {
    try {
      guide = JSON.parse(guideNode.textContent || 'null');
    } catch {
      guide = null;
    }
  }

  function daysInMonth(year, month) {
    return new Date(year, month, 0).getDate();
  }

  function isoDate(year, month, day) {
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  function shiftMonth(year, month, delta) {
    const date = new Date(year, month - 1 + delta, 1);
    return { year: date.getFullYear(), month: date.getMonth() + 1 };
  }

  function billPeriod(date, cycleDay) {
    const [year, month, day] = date.split('-').map(Number);
    if (!(cycleDay >= 1 && cycleDay <= 31)) {
      return {
        start: `${date.slice(0, 7)}-01`,
        end: isoDate(year, month, daysInMonth(year, month)),
      };
    }
    let startYear = year;
    let startMonth = month;
    if (day < Math.min(cycleDay, daysInMonth(year, month))) {
      const previous = shiftMonth(year, month, -1);
      startYear = previous.year;
      startMonth = previous.month;
    }
    const next = shiftMonth(startYear, startMonth, 1);
    return {
      start: isoDate(startYear, startMonth, Math.min(cycleDay, daysInMonth(startYear, startMonth))),
      end: isoDate(next.year, next.month, Math.min(cycleDay, daysInMonth(next.year, next.month))),
    };
  }

  function billLabel(date, cycleDay, asOf) {
    const { end } = billPeriod(date, cycleDay);
    const year = end.slice(0, 4);
    const month = Number(end.slice(5, 7));
    if (asOf && year !== asOf.slice(0, 4)) return `${year}년 ${month}월 청구`;
    return `${month}월 청구`;
  }

  const installmentBox = form.querySelector('[data-for="installment"]');
  const installmentHint = form.querySelector('[data-installment-hint]');
  const installmentSelect = form.querySelector('[data-installment-months]');

  function formatWon(amount) {
    return `${Math.round(amount).toLocaleString('ko-KR')}원`;
  }

  function syncInstallmentHint() {
    if (!installmentHint) return;
    const credit = form.type.value === 'expense'
      && form.paymentMethod.value === 'card'
      && form.cardId.selectedOptions[0]?.dataset.credit === '1';
    const months = Number(installmentSelect?.value || form.elements.namedItem('installmentMonths')?.value || 1);
    const amount = Number(String(form.amount.value || '').replace(/,/g, ''));
    if (!credit || !(months >= 2) || !Number.isFinite(amount) || amount < months) {
      installmentHint.hidden = true;
      installmentHint.textContent = '';
      return;
    }
    const base = Math.floor(amount / months);
    const first = base + (amount - base * months);
    installmentHint.textContent = first === base
      ? `매월 ${formatWon(base)} · ${months}회 · 총액 ${formatWon(amount)}`
      : `1회 ${formatWon(first)}, 이후 매월 ${formatWon(base)} · ${months}회 · 총액 ${formatWon(amount)}`;
    installmentHint.hidden = false;
  }

  function syncBillHint() {
    if (!hint || !guide) return;
    const credit = form.type.value === 'expense'
      && form.paymentMethod.value === 'card'
      && form.cardId.selectedOptions[0]?.dataset.credit === '1';
    if (!credit || !form.date.value) {
      hint.hidden = true;
      hint.textContent = '';
      return;
    }
    const date = form.date.value;
    const label = billLabel(date, guide.cycleDay, guide.asOf);
    const { start, end } = billPeriod(date, guide.cycleDay);
    const months = Number(installmentSelect?.value || 1);
    if (months >= 2) {
      hint.textContent = `할부 1회차(${label})만 이번 청구 흐름에 들어가고, 남은 회차는 이후 달에 나눠집니다.`;
      hint.hidden = false;
      return;
    }
    if (end < guide.asOf) {
      hint.textContent = `이 금액은 ${label} 구간에 들어갑니다. 이미 지난 청구 구간입니다.`;
    } else if (start === billPeriod(guide.asOf, guide.cycleDay).start) {
      hint.textContent = `이 금액은 ${label}에 들어갑니다. 다음 청구에 지금까지 ${guide.nextText}. 이번에 낼 금액은 ${guide.dueText}.`;
    } else {
      hint.textContent = `이 금액은 ${label}에 들어갑니다. 이번에 낼 금액은 ${guide.dueText}.`;
    }
    hint.hidden = false;
  }

  function sync() {
    const type = form.type.value;
    form.querySelector('[data-for="class"]').hidden = type !== 'expense';
    form.querySelector('[data-for="payment"]').hidden = type === 'transfer';
    form.querySelector('[data-for="destination"]').hidden = type !== 'transfer';
    if (type === 'income' && form.paymentMethod.value === 'card') form.paymentMethod.value = 'account';
    [...form.paymentMethod.options].forEach((option) => {
      option.disabled = type === 'income' && option.value === 'card';
    });
    const card = type === 'expense' && form.paymentMethod.value === 'card';
    const credit = card && form.cardId.selectedOptions[0]?.dataset.credit === '1';
    const showAccount = type === 'income' || type === 'transfer' || !card;
    form.querySelector('[data-for="card"]').hidden = !card;
    form.querySelector('[data-for="account"]').hidden = !showAccount;
    if (installmentBox) installmentBox.hidden = !credit;
    if (!credit && installmentSelect) installmentSelect.value = '1';
    const labels = { income: '입금 계좌', transfer: '출금 계좌', expense: form.paymentMethod.value === 'cash' ? '현금 계좌' : '출금 계좌' };
    form.querySelector('[data-account-label]').textContent = labels[type] || '계좌';
    [...form.categoryId.options].forEach((option) => {
      option.disabled = option.dataset.group !== type;
    });
    if (form.categoryId.selectedOptions[0]?.disabled) {
      const next = [...form.categoryId.options].find((option) => !option.disabled);
      if (next) form.categoryId.value = next.value;
    }
    syncBillHint();
    syncInstallmentHint();
  }

  form.type.addEventListener('change', sync);
  form.paymentMethod.addEventListener('change', sync);
  form.cardId.addEventListener('change', sync);
  form.date.addEventListener('change', syncBillHint);
  form.date.addEventListener('input', syncBillHint);
  form.amount.addEventListener('input', () => {
    syncBillHint();
    syncInstallmentHint();
  });
  if (installmentSelect) {
    installmentSelect.addEventListener('change', () => {
      syncBillHint();
      syncInstallmentHint();
    });
  }
  sync();
  const amount = form.elements.namedItem('amount');
  if (amount && !amount.value) amount.focus();
})();

(function () {
  const form = document.querySelector('[data-recurring]');
  if (!form) return;
  const cardBox = form.querySelector('[data-recurring-card]');
  const accountBox = form.querySelector('[data-recurring-account]');
  function sync() {
    const card = form.paymentMethod.value === 'card';
    cardBox.hidden = !card;
    accountBox.hidden = card;
  }
  form.paymentMethod.addEventListener('change', sync);
  sync();
})();
