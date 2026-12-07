const dashboardService = require('../services/dashboardService');
const cardLimit = require('../services/cardLimit');
const spendingReport = require('../services/spendingReport');
const weeklyChallenge = require('../services/weeklyChallenge');
const savingsGoal = require('../services/savingsGoal');

function redirectFlash(res, result) {
  const params = new URLSearchParams();
  params.set(result.ok ? 'notice' : 'error', result.ok ? result.notice : result.error);
  res.redirect(303, `/?${params}`);
}

async function home(req, res) {
  res.locals.pageTitle = '대시보드';
  const dashboard = dashboardService.getDashboard();
  const [report] = await Promise.all([
    spendingReport.present(),
    dashboardService.rememberNetWorth(dashboard.snapshot),
  ]);
  const cardFlash = cardLimit.flash(req.query);
  const targetFlash = spendingReport.flash(req.query);
  const challengeFlash = weeklyChallenge.flash(req.query);
  const goalFlash = savingsGoal.flash(req.query);
  res.render('dashboard', {
    dashboard,
    spendingReport: report,
    challenge: weeklyChallenge.present(),
    savingsGoals: savingsGoal.present(),
    flash: {
      notice: cardFlash.notice || targetFlash.notice || challengeFlash.notice || goalFlash.notice,
      error: cardFlash.error || targetFlash.error || challengeFlash.error || goalFlash.error,
    },
  });
}

async function saveTarget(req, res) {
  redirectFlash(res, await spendingReport.save(req.body));
}

async function saveChallenge(req, res) {
  redirectFlash(res, await weeklyChallenge.save(req.body));
}

async function createGoal(req, res) {
  redirectFlash(res, await savingsGoal.create(req.body));
}

async function updateGoal(req, res) {
  redirectFlash(res, await savingsGoal.update(req.params.id, req.body));
}

async function deleteGoal(req, res) {
  redirectFlash(res, await savingsGoal.remove(req.params.id));
}

module.exports = { home, saveTarget, saveChallenge, createGoal, updateGoal, deleteGoal };
