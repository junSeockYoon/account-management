const savingsGoal = require('../services/savingsGoal');

function redirectFlash(res, result) {
  const params = new URLSearchParams();
  params.set(result.ok ? 'notice' : 'error', result.ok ? result.notice : result.error);
  res.redirect(303, `/goals?${params}`);
}

async function show(req, res) {
  res.locals.pageTitle = '모으기';
  const flash = savingsGoal.flash(req.query);
  res.render('goals', {
    savingsGoals: savingsGoal.present(),
    flash,
  });
}

async function create(req, res) {
  redirectFlash(res, await savingsGoal.create(req.body));
}

async function update(req, res) {
  redirectFlash(res, await savingsGoal.update(req.params.id, req.body));
}

async function remove(req, res) {
  redirectFlash(res, await savingsGoal.remove(req.params.id));
}

module.exports = { show, create, update, remove };
