const { getState } = require('./store');
const db = require('./db');

function findAll() {
  return getState().savingsGoals || [];
}

function findById(id) {
  return findAll().find((item) => item.id === id) || null;
}

async function insert(item) {
  const saved = await db.insert('savings_goals', item, getState().userId);
  findAll().push(saved);
  return saved;
}

async function save(item) {
  await db.update('savings_goals', item);
  const list = findAll();
  const index = list.findIndex((row) => row.id === item.id);
  if (index >= 0) list[index] = item;
  return item;
}

async function remove(id) {
  const list = findAll();
  const index = list.findIndex((item) => item.id === id);
  if (index < 0) return false;
  await db.remove('savings_goals', id);
  list.splice(index, 1);
  return true;
}

module.exports = { findAll, findById, insert, save, remove };
