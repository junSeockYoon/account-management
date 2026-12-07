(function () {
  const dialog = document.getElementById('goal-dialog');
  if (!dialog) return;

  const form = dialog.querySelector('[data-goal-form]');
  const title = dialog.querySelector('[data-goal-dialog-title]');
  const nameInput = dialog.querySelector('[data-goal-name]');
  const targetInput = dialog.querySelector('[data-goal-target]');
  const categorySelect = dialog.querySelector('[data-goal-category]');
  const accountSelect = dialog.querySelector('[data-goal-account]');
  const categoryWrap = dialog.querySelector('[data-goal-category-wrap]');
  const accountLabel = dialog.querySelector('[data-goal-account-label]');
  const allCashOption = accountSelect.querySelector('[data-all-cash]');
  const hint = dialog.querySelector('[data-goal-hint]');
  const submit = dialog.querySelector('[data-goal-submit]');
  const typeInputs = dialog.querySelectorAll('[data-goal-type-input]');

  function selectedType() {
    const checked = dialog.querySelector('[data-goal-type-input]:checked');
    return checked ? checked.value : 'monthly';
  }

  function syncType() {
    const type = selectedType();
    const monthly = type === 'monthly';
    categoryWrap.classList.toggle('hidden', !monthly);
    categorySelect.disabled = !monthly;
    accountLabel.textContent = monthly ? '모으는 계좌' : '볼 계좌';
    if (allCashOption) {
      allCashOption.textContent = monthly ? '선택 안 함' : '현금성 전체';
    }
    hint.textContent = monthly
      ? '매달 모으기는 카테고리 지출로 진행률을 보고, 모으는 계좌는 어디에 모아 둘지 표시합니다.'
      : '잔액 유지는 선택한 계좌(또는 현금성 전체) 잔액과 목표를 비교합니다.';
  }

  function openCreate() {
    form.action = '/savings-goals';
    title.textContent = '목표 만들기';
    submit.textContent = '만들기';
    nameInput.value = '';
    targetInput.value = '';
    typeInputs.forEach((input) => {
      input.checked = input.value === 'monthly';
    });
    if (categorySelect.querySelector('option[value="ceremony"]')) {
      categorySelect.value = 'ceremony';
    } else if (categorySelect.options.length) {
      categorySelect.selectedIndex = 0;
    }
    accountSelect.value = '';
    syncType();
    if (!dialog.open) dialog.showModal();
  }

  function openEdit(button) {
    form.action = `/savings-goals/${button.dataset.id}/update`;
    title.textContent = '목표 수정';
    submit.textContent = '저장';
    nameInput.value = button.dataset.name || '';
    targetInput.value = button.dataset.target || '';
    const goalType = button.dataset.goalType === 'balance' ? 'balance' : 'monthly';
    typeInputs.forEach((input) => {
      input.checked = input.value === goalType;
    });
    categorySelect.value = button.dataset.categoryId || categorySelect.value;
    accountSelect.value = button.dataset.accountId || '';
    syncType();
    if (!dialog.open) dialog.showModal();
  }

  document.querySelectorAll('[data-open-goal]').forEach((button) => {
    button.addEventListener('click', openCreate);
  });
  document.querySelectorAll('[data-edit-goal]').forEach((button) => {
    button.addEventListener('click', () => openEdit(button));
  });
  typeInputs.forEach((input) => {
    input.addEventListener('change', syncType);
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  syncType();
})();
