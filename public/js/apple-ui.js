(function () {
  // Instant press feedback: mark interactive chrome with apple-press.
  const selector = [
    'a[href]',
    'button',
    'summary',
    '[data-tx-toggle]',
    '[data-open-challenge]',
    '[data-open-goal]',
    '[data-edit-goal]',
  ].join(',');

  document.querySelectorAll(selector).forEach((el) => {
    if (el.classList.contains('apple-press') || el.classList.contains('apple-nav-item')) return;
    if (el.closest('nav[aria-label="하단 메뉴"]')) return;
    el.classList.add('apple-press');
  });
})();
