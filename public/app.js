// 家計簿アプリ（データはこの端末のブラウザ内 localStorage に保存）
'use strict';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);
const yen = (n) => '¥' + Number(n || 0).toLocaleString('ja-JP');
const signedYen = (n) => (n < 0 ? '−' : '') + yen(Math.abs(n));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => ymd(new Date());
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

// ================= データ =================
const STORAGE_KEY = 'kakeibo.v1';
const BACKUP_REMIND_DAYS = 7;

function defaultData() {
  const cats = [];
  ['食費', '日用品', '住居費', '水道光熱費', '通信費', '交通費', '医療費', '娯楽', '衣服', '交際費', 'その他']
    .forEach((name) => cats.push({ id: newId(), name, type: 'expense' }));
  ['給与', '賞与', '副収入', 'その他'].forEach((name) => cats.push({ id: newId(), name, type: 'income' }));
  return { version: 1, categories: cats, transactions: [], goals: [], recurring: [], yearStartMonth: 1, lastBackupAt: null, lastChangeAt: null };
}

// 目標：{ from: 'YYYY-MM', expense: 整数|null, saving: 整数|null }
// from の月から、次に別の目標を設定した月の前月まで適用される
// cats はカテゴリ別の支出目標 { カテゴリID: 整数 }（任意）
const isAmount = (v) => Number.isInteger(v) && v >= 0;
const isValidGoal = (g) => g && /^\d{4}-\d{2}$/.test(g.from)
  && [g.expense, g.saving].every((v) => v === null || isAmount(v))
  && (g.cats === undefined || (g.cats && typeof g.cats === 'object' && Object.values(g.cats).every(isAmount)));
const cleanGoals = (goals) => (Array.isArray(goals) ? goals.filter(isValidGoal) : []);

// 固定費（毎月の自動入力）：{ id, type, categoryId, amount, day: 1〜31（31=月末）, memo, lastApplied: 'YYYY-MM'（記録済みの最後の月） }
const isValidRule = (r) => r && typeof r.id === 'string' && (r.type === 'expense' || r.type === 'income')
  && typeof r.categoryId === 'string' && Number.isInteger(r.amount) && r.amount > 0
  && Number.isInteger(r.day) && r.day >= 1 && r.day <= 31 && /^\d{4}-\d{2}$/.test(r.lastApplied);
const cleanRecurring = (list) => (Array.isArray(list) ? list.filter(isValidRule).map((r) => ({ ...r, memo: String(r.memo || '') })) : []);

function isValidData(d) {
  return d && Array.isArray(d.categories) && Array.isArray(d.transactions)
    && d.categories.every((c) => c && typeof c.id === 'string' && typeof c.name === 'string' && (c.type === 'expense' || c.type === 'income'))
    && d.transactions.every((t) => t && typeof t.id === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.date)
      && (t.type === 'expense' || t.type === 'income') && typeof t.categoryId === 'string'
      && Number.isInteger(t.amount) && t.amount > 0);
}

// 1年の開始月（1〜12）。設定がない古いデータは 1月
const cleanYearStart = (v) => (Number.isInteger(v) && v >= 1 && v <= 12 ? v : 1);

function loadData() {
  try {
    const d = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (isValidData(d)) { d.goals = cleanGoals(d.goals); d.recurring = cleanRecurring(d.recurring); d.yearStartMonth = cleanYearStart(d.yearStartMonth); return d; }
  } catch { /* 初回または破損時は既定値 */ }
  return defaultData();
}

let data = loadData();

function saveData({ changed = true } = {}) {
  if (changed) data.lastChangeAt = Date.now();
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch (e) {
    toast('保存に失敗しました。空き容量を確認してください');
    throw e;
  }
  // ブラウザに勝手に消されにくくする（対応ブラウザのみ）
  navigator.storage?.persist?.().catch(() => {});
}
// 初回起動時に既定カテゴリを保存しておく
if (!localStorage.getItem(STORAGE_KEY)) saveData({ changed: false });

const catById = (id) => data.categories.find((c) => c.id === id);
const catName = (id) => catById(id)?.name ?? '(削除済み)';

// 「その他」カテゴリはどこに並べるときも常に最後
const OTHER_NAME = 'その他';
const isOther = (name) => name === OTHER_NAME;
const otherLast = (list, nameOf) => [...list.filter((x) => !isOther(nameOf(x))), ...list.filter((x) => isOther(nameOf(x)))];
const catsOf = (type) => otherLast(data.categories.filter((c) => c.type === type), (c) => c.name);

// ================= 状態 =================
const state = {
  view: 'input',
  month: today().slice(0, 7),
  year: new Date().getFullYear(),
  selectedCat: { expense: null, income: null },
  editingId: null,
  goalEditing: false,
  catEditingId: null, // 設定で名前を変更中のカテゴリ
  period: null, // レポート「期間の合計」で選んだ期間 { from, to }。null なら年月選択の月を含む1年間
};

// ================= 共通UI =================
// warn: 目標オーバーなどの警告（赤・長めに表示）
function toast(msg, { warn = false } = {}) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('warn', warn);
  el.classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.add('hidden'), warn ? 5000 : 2200);
}

function showView(view) {
  state.view = view;
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + view));
  hideTip();
  render();
  window.scrollTo(0, 0);
}
$$('.tab').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

function render() {
  renderOverBadge();
  if (state.view === 'input') renderInput();
  if (state.view === 'history') renderHistory();
  if (state.view === 'goal') { renderMonthInputs(); renderGoalCard(); }
  if (state.view === 'report') renderReport();
  if (state.view === 'settings') renderSettings();
}

function txRow(t, showDate) {
  const sub = [t.recurringId ? '固定費' : '', showDate ? fmtDate(t.date) : '', t.memo].filter(Boolean).join('　');
  return `<li data-tx="${t.id}">
    <span class="dot ${t.type}"></span>
    <div class="main"><div class="cat">${esc(catName(t.categoryId))}</div>${sub ? `<div class="sub">${esc(sub)}</div>` : ''}</div>
    <span class="amt ${t.type}">${t.type === 'income' ? '+' : '−'}${yen(t.amount)}</span>
  </li>`;
}
function fmtDate(s) {
  const d = new Date(s + 'T00:00:00');
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEK[d.getDay()]})`;
}
// 一覧の行をタップ → 編集
document.addEventListener('click', (e) => {
  const li = e.target.closest('li[data-tx]');
  if (li) startEdit(li.dataset.tx);
});

// ================= 入力 =================
const form = $('#tx-form');
const amountInput = $('#amount');

function currentType() { return form.type.value; }

function renderChips() {
  const type = currentType();
  const cats = catsOf(type);
  if (state.selectedCat[type] && !cats.some((c) => c.id === state.selectedCat[type])) state.selectedCat[type] = null;
  $('#cat-chips').innerHTML = cats.map((c) => `
    <button type="button" class="chip" role="radio" data-cat="${c.id}"
      aria-checked="${c.id === state.selectedCat[type]}">${esc(c.name)}</button>`).join('');
  renderCatGoalHint();
}

// 選んだカテゴリに目標があれば、その月の残りを表示
function renderCatGoalHint() {
  const el = $('#cat-goal-hint');
  const catId = state.selectedCat[currentType()];
  const month = (form.date.value || today()).slice(0, 7);
  const goal = currentType() === 'expense' && catId ? goalFor(month)?.cats?.[catId] : undefined;
  if (goal === undefined) { el.classList.add('hidden'); return; }
  const spent = monthTx(month).filter((t) => t.type === 'expense' && t.categoryId === catId).reduce((s, t) => s + t.amount, 0);
  const diff = goal - spent;
  const label = month === today().slice(0, 7) ? '今月' : monthLabel(month);
  el.classList.remove('hidden');
  el.classList.toggle('bad', diff < 0);
  el.classList.toggle('good', diff >= 0);
  el.textContent = `${catName(catId)}：${label}は ${yen(spent)} / 目標 ${yen(goal)}　` + (diff < 0 ? `⚠ −${yen(-diff)} オーバー` : `残り +${yen(diff)}`);
}
$('#cat-chips').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cat]');
  if (!b) return;
  state.selectedCat[currentType()] = b.dataset.cat;
  renderChips();
});
form.addEventListener('change', (e) => {
  if (e.target.name === 'type') renderChips();
  if (e.target.name === 'date') renderCatGoalHint();
});

// 金額は数字だけ受け付け、3桁区切りで表示
amountInput.addEventListener('input', () => {
  const digits = amountInput.value.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/\D/g, '').replace(/^0+/, '').slice(0, 10);
  amountInput.value = digits ? Number(digits).toLocaleString('ja-JP') : '';
});
const parseAmount = () => Number(amountInput.value.replace(/\D/g, ''));

function renderInput() {
  renderChips();
  if (!form.date.value) form.date.value = today();
  const editing = !!state.editingId;
  $('#submit-btn').textContent = editing ? '更新' : '追加';
  $('#edit-actions').classList.toggle('hidden', !editing);
  $('#edit-label').classList.toggle('hidden', !editing);

  const recent = [...data.transactions].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 5);
  $('#recent-list').innerHTML = recent.length
    ? recent.map((t) => txRow(t, true)).join('')
    : '<li class="empty-row">まだ記録がありません</li>';

  renderBackupBanner();
}

function resetForm({ keepDate = false } = {}) {
  state.editingId = null;
  amountInput.value = '';
  form.memo.value = '';
  if (!keepDate) form.date.value = today();
  state.selectedCat[currentType()] = null;
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const type = currentType();
  const amount = parseAmount();
  const categoryId = state.selectedCat[type];
  const date = form.date.value;
  if (!amount) { toast('金額を入力してください'); amountInput.focus(); return; }
  if (!categoryId) { toast('カテゴリを選んでください'); return; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { toast('日付を入力してください'); return; }
  const memo = form.memo.value.trim().slice(0, 200);
  const month = date.slice(0, 7);
  const before = goalChecks(month);

  let msg;
  if (state.editingId) {
    const t = data.transactions.find((x) => x.id === state.editingId);
    if (t) Object.assign(t, { type, amount, categoryId, date, memo, updatedAt: Date.now() });
    saveData();
    resetForm();
    msg = '更新しました';
  } else {
    data.transactions.push({ id: newId(), type, amount, categoryId, date, memo, createdAt: Date.now() });
    saveData();
    resetForm({ keepDate: true });
    msg = `${catName(categoryId)} ${yen(amount)} を追加しました`;
  }
  const warnings = overWarnings(before, goalChecks(month));
  toast([msg, ...warnings].join('\n'), { warn: warnings.length > 0 });
  amountInput.blur();
  render();
});

// 今回の記録で支出が増えた目標のうち、目標を超えているものの警告文
function overWarnings(before, after) {
  const prev = new Map(before.map((c) => [c.key, c.spent]));
  return after
    .filter((c) => c.spent > c.goal && c.spent > (prev.get(c.key) ?? 0))
    .map((c) => ((prev.get(c.key) ?? 0) <= c.goal
      ? `⚠ ${c.label}の目標（${yen(c.goal)}）を ${yen(c.spent - c.goal)} 超えました`
      : `⚠ ${c.label}は目標を ${yen(c.spent - c.goal)} 超えています`));
}

function startEdit(id) {
  const t = data.transactions.find((x) => x.id === id);
  if (!t) return;
  state.editingId = id;
  form.type.value = t.type;
  state.selectedCat[t.type] = t.categoryId;
  amountInput.value = t.amount.toLocaleString('ja-JP');
  form.date.value = t.date;
  form.memo.value = t.memo || '';
  if (state.view !== 'input') showView('input'); else renderInput();
  window.scrollTo(0, 0);
}

$('#cancel-edit').addEventListener('click', () => { resetForm(); renderInput(); });
$('#delete-btn').addEventListener('click', () => {
  const t = data.transactions.find((x) => x.id === state.editingId);
  if (!t || !confirm(`${fmtDate(t.date)} ${catName(t.categoryId)} ${yen(t.amount)} を削除しますか？`)) return;
  data.transactions = data.transactions.filter((x) => x.id !== t.id);
  saveData();
  resetForm();
  toast('削除しました');
  render();
});

// ================= 履歴 =================
function monthTx(month) {
  return data.transactions.filter((t) => t.date.startsWith(month));
}

function renderMonthInputs() { $$('.month-input').forEach((i) => { i.value = state.month; }); }
function setMonth(m) { state.month = m; state.goalEditing = false; state.period = null; render(); }
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-month-shift]');
  if (!b) return;
  const [y, m] = state.month.split('-').map(Number);
  const d = new Date(y, m - 1 + Number(b.dataset.monthShift), 1);
  setMonth(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
});
$$('.month-input').forEach((i) => i.addEventListener('change', () => { if (i.value) setMonth(i.value); }));

function renderHistory() {
  renderMonthInputs();
  const txs = monthTx(state.month).sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0));
  const income = txs.filter((t) => t.type === 'income').reduce((s, t) => s + t.amount, 0);
  const expense = txs.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
  $('#sum-income').textContent = yen(income);
  $('#sum-expense').textContent = yen(expense);
  $('#sum-balance').textContent = signedYen(income - expense);
  $('#sum-balance').className = 'value ' + (income - expense < 0 ? 'minus' : income - expense > 0 ? 'plus' : '');
  const isCal = prefs.historyView === 'calendar';
  $$('[data-hview]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.hview === prefs.historyView)));
  $('#history-list').classList.toggle('hidden', isCal);
  $('#calendar').classList.toggle('hidden', !isCal);
  if (isCal) { renderCalendar(txs); return; }

  if (!txs.length) { $('#history-list').innerHTML = '<p class="empty">この月の記録はありません</p>'; return; }
  const byDay = new Map();
  for (const t of txs) { if (!byDay.has(t.date)) byDay.set(t.date, []); byDay.get(t.date).push(t); }
  let html = '';
  for (const [date, list] of byDay) {
    const dayExpense = list.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
    html += `<div class="day-head"><span>${fmtDate(date)}</span><span class="day-expense">${dayExpense ? '支出 ' + yen(dayExpense) : ''}</span></div>
      <ul class="tx-list card">${list.map((t) => txRow(t, false)).join('')}</ul>`;
  }
  $('#history-list').innerHTML = html;
}

// ---- カレンダー表示 ----
// セル内は幅が狭いので短く（1万円以上は「1.2万」）
const shortAmount = (v) => (v >= 10000 ? `${Math.round(v / 1000) / 10}万` : v.toLocaleString('ja-JP'));
const sumOf = (list, type) => list.filter((t) => t.type === type).reduce((s, t) => s + t.amount, 0);

function renderCalendar(txs) {
  const month = state.month;
  const [y, m] = month.split('-').map(Number);
  const startDow = new Date(y, m - 1, 1).getDay();
  const days = new Date(y, m, 0).getDate();
  if (!state.selectedDay?.startsWith(month)) state.selectedDay = today().startsWith(month) ? today() : null;

  const byDay = new Map();
  for (const t of txs) { if (!byDay.has(t.date)) byDay.set(t.date, []); byDay.get(t.date).push(t); }
  const maxExp = Math.max(0, ...[...byDay.values()].map((l) => sumOf(l, 'expense')));
  // 支出額の濃さ（その月の最大額に対する割合で4段階）
  const level = (v) => (!v || !maxExp ? 0 : Math.min(4, Math.ceil((v / maxExp) * 4)));

  let cells = WEEK.map((w) => `<div class="cal-dow">${w}</div>`).join('');
  cells += '<div class="cal-blank"></div>'.repeat(startDow);
  for (let d = 1; d <= days; d++) {
    const key = `${month}-${pad(d)}`;
    const list = byDay.get(key) || [];
    const exp = sumOf(list, 'expense'), inc = sumOf(list, 'income');
    const cls = [`lv${level(exp)}`, key === state.selectedDay ? 'sel' : '', key === today() ? 'today' : ''].join(' ');
    const aria = `${m}月${d}日` + (exp ? ` 支出${exp}円` : '') + (inc ? ` 収入${inc}円` : '');
    cells += `<button type="button" class="cal-day ${cls}" data-day="${key}" aria-label="${aria}">
      <span class="d">${d}</span>
      ${exp ? `<span class="e">${shortAmount(exp)}</span>` : ''}
      ${inc ? `<span class="i">+${shortAmount(inc)}</span>` : ''}
    </button>`;
  }
  const trailing = (7 - ((startDow + days) % 7)) % 7;
  cells += '<div class="cal-blank"></div>'.repeat(trailing);

  let detail;
  if (!state.selectedDay) {
    detail = '<p class="empty">日付をタップすると、その日の内訳が表示されます</p>';
  } else {
    const list = (byDay.get(state.selectedDay) || []).slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const exp = sumOf(list, 'expense'), inc = sumOf(list, 'income');
    detail = `<div class="day-head"><span>${fmtDate(state.selectedDay)}</span>
        <span>${exp ? `<span class="day-expense">支出 ${yen(exp)}</span>` : ''}${inc ? ` <span class="day-income">収入 ${yen(inc)}</span>` : ''}</span></div>
      ${list.length ? `<ul class="tx-list card">${list.map((t) => txRow(t, false)).join('')}</ul>` : '<p class="empty">この日の記録はありません</p>'}
      <button type="button" class="block" data-add-day="${state.selectedDay}">＋ この日に記録を追加</button>`;
  }

  $('#calendar').innerHTML = `<div class="card cal-card">
      <div class="cal-grid">${cells}</div>
      <div class="cal-legend"><span>少</span><i class="lv1"></i><i class="lv2"></i><i class="lv3"></i><i class="lv4"></i><span>多</span><span class="cal-legend-note">色の濃さ＝その日の支出額</span></div>
    </div>
    <div class="cal-detail">${detail}</div>`;
}

document.addEventListener('click', (e) => {
  const v = e.target.closest('[data-hview]');
  if (v) { setPref('historyView', v.dataset.hview); renderHistory(); return; }
  const day = e.target.closest('[data-day]');
  if (day) { state.selectedDay = day.dataset.day; renderHistory(); return; }
  const add = e.target.closest('[data-add-day]');
  if (add) {
    resetForm();
    form.date.value = add.dataset.addDay;
    showView('input');
  }
});

// ================= レポート =================
// レポート内の切り替え：カテゴリ別の支出（月ごと）／月別の収入と支出（年ごと）／期間の合計
function renderReport() {
  const view = ['category', 'year', 'period'].includes(prefs.reportView) ? prefs.reportView : 'category';
  $$('[data-rview]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.rview === view)));
  $('#report-category').classList.toggle('hidden', view !== 'category');
  $('#report-year').classList.toggle('hidden', view !== 'year');
  $('#report-period').classList.toggle('hidden', view !== 'period');
  renderMonthInputs(); // 年月選択はどれでも表示（月別・期間は選んでいる月を含む年を表示）
  if (view === 'year') renderYearChart();
  else if (view === 'period') renderPeriod();
  else renderCategoryChart();
}

// ---- 期間の合計 ----
// 期間を選んでいないときは、年月選択の月を含む「1年間」（設定の1年の開始月から12か月）
function defaultPeriod() {
  const s = data.yearStartMonth || 1;
  const [y, m] = state.month.split('-').map(Number);
  const from = `${m >= s ? y : y - 1}-${pad(s)}`;
  return { from, to: shiftYm(from, 11) };
}
const currentPeriod = () => state.period || defaultPeriod();
const monthsBetween = (from, to) => {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm) + 1;
};

function renderPeriod() {
  const { from, to } = currentPeriod();
  $('#period-from').value = from;
  $('#period-to').value = to;
  const isDefault = !state.period;
  $('#period-reset').classList.toggle('hidden', isDefault);
  const body = $('#period-body');
  const n = monthsBetween(from, to);
  if (n < 1) {
    $('#period-length').textContent = '';
    body.innerHTML = '<p class="bad">開始の月は、終了の月より前にしてください。</p>';
    return;
  }
  $('#period-length').textContent = `${n}か月${isDefault ? `（1年の開始月：${data.yearStartMonth || 1}月）` : ''}`;
  let income = 0;
  let expense = 0;
  for (const t of data.transactions) {
    const ym = t.date.slice(0, 7);
    if (ym < from || ym > to) continue;
    if (t.type === 'income') income += t.amount; else expense += t.amount;
  }
  const bal = income - expense;
  // 月平均は、まだ来ていない月を除いた月数で割る
  const thisMonth = today().slice(0, 7);
  const nAvg = monthsBetween(from, to < thisMonth ? to : thisMonth);
  const avg = nAvg < 1 ? ''
    : `<p class="muted period-avg">月平均${nAvg < n ? `（今月までの${nAvg}か月）` : ''}：収入 ${yen(Math.round(income / nAvg))}　支出 ${yen(Math.round(expense / nAvg))}</p>`;
  body.innerHTML = `
    <div class="period-row"><span>総収入</span><strong class="income-text">${yen(income)}</strong></div>
    <div class="period-row"><span>総支出</span><strong class="expense-text">${yen(expense)}</strong></div>
    <div class="period-row total"><span>収支</span><strong class="${bal < 0 ? 'expense-text' : 'income-text'}">${bal > 0 ? '+' : ''}${signedYen(bal)}</strong></div>
    ${avg}`;
}
for (const id of ['period-from', 'period-to']) {
  $(`#${id}`).addEventListener('change', () => {
    const cur = currentPeriod();
    const v = $(`#${id}`).value;
    if (!v) { renderPeriod(); return; }
    state.period = id === 'period-from' ? { from: v, to: cur.to } : { from: cur.from, to: v };
    renderPeriod();
  });
}
// 前／次の期間：同じ長さだけずらす
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-period-shift]');
  if (!b) return;
  const { from, to } = currentPeriod();
  const n = Math.max(1, monthsBetween(from, to)) * Number(b.dataset.periodShift);
  state.period = { from: shiftYm(from, n), to: shiftYm(to, n) };
  renderPeriod();
});
$('#period-reset').addEventListener('click', () => { state.period = null; renderPeriod(); });
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-rview]');
  if (!b) return;
  setPref('reportView', b.dataset.rview);
  hideTip();
  renderReport();
});

// グラフの種類（端末ごとの表示設定。家計簿データとは別に保存）
const PREF_KEY = 'kakeibo.prefs';
const prefs = (() => {
  const def = { catChart: 'bar', yearChart: 'bar', historyView: 'list', reportView: 'category' };
  try { return { ...def, ...JSON.parse(localStorage.getItem(PREF_KEY)) }; } catch { return def; }
})();
function setPref(key, value) {
  prefs[key] = value;
  try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch { /* 保存できなくても表示は切り替える */ }
}
$('#cat-chart-type').value = prefs.catChart;
$('#year-chart-type').value = prefs.yearChart;
$('#cat-chart-type').addEventListener('change', (e) => { setPref('catChart', e.target.value); hideTip(); renderCategoryChart(); });
$('#year-chart-type').addEventListener('change', (e) => { setPref('yearChart', e.target.value); hideTip(); renderYearChart(); });

// これを超える分は「その他の項目」にまとめる。
// 円は最後の色が最初の色と隣り合うため、色覚の違いがあっても見分けられる6色まで（検証済み）
const PIE_MAX_SLICES = 6;

function renderCategoryChart() {
  const totals = new Map();
  for (const t of monthTx(state.month)) {
    if (t.type !== 'expense') continue;
    const name = catName(t.categoryId);
    totals.set(name, (totals.get(name) || 0) + t.amount);
  }
  // 金額の大きい順。ただし「その他」は常に最後
  const rows = otherLast([...totals.entries()].sort((a, b) => b[1] - a[1]), (r) => r[0]);
  const sum = rows.reduce((s, r) => s + r[1], 0);
  const el = $('#cat-chart');
  if (!rows.length) { el.innerHTML = '<p class="empty">この月の支出はありません</p>'; return; }
  if (prefs.catChart === 'pie') { renderPie(el, rows, sum); return; }
  const max = rows[0][1];
  el.innerHTML = rows.map(([name, v]) => `
      <div class="bar-row">
        <span class="name">${esc(name)}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${(v / max) * 100}%"></div></div>
        <span class="val">${yen(v)}<span class="pct">${((v / sum) * 100).toFixed(1)}%</span></span>
      </div>`).join('') + `<div class="bar-row"><strong class="name">合計</strong><span></span><strong class="val">${yen(sum)}</strong></div>`;
}

function renderPie(el, rows, sum) {
  // 上位6件（「その他」カテゴリを除く）を色分けし、残りと「その他」カテゴリは最後の灰色1枠にまとめる
  const named = rows.filter(([name]) => !isOther(name));
  const slices = named.slice(0, PIE_MAX_SLICES).map(([name, v], i) => ({ name, v, cls: `c${i + 1}` }));
  const rest = [...named.slice(PIE_MAX_SLICES), ...rows.filter(([name]) => isOther(name))];
  if (rest.length) {
    const onlyOther = rest.length === 1 && isOther(rest[0][0]);
    const extra = rest.filter(([name]) => !isOther(name)).length;
    slices.push({
      name: onlyOther ? OTHER_NAME : `その他（ほか${extra}項目を含む）`,
      v: rest.reduce((s, r) => s + r[1], 0),
      cls: 'c-other',
      detail: onlyOther ? null : rest,
    });
  }
  const S = 240, C = S / 2, RO = 110, RI = 68;
  const pt = (r, a) => `${(C + r * Math.cos(a)).toFixed(2)},${(C + r * Math.sin(a)).toFixed(2)}`;
  const arc = (a0, a1) => {
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return `M${pt(RO, a0)} A${RO},${RO} 0 ${large} 1 ${pt(RO, a1)} L${pt(RI, a1)} A${RI},${RI} 0 ${large} 0 ${pt(RI, a0)} Z`;
  };
  let a = -Math.PI / 2;
  const paths = slices.map((s, i) => {
    const a1 = a + (s.v / sum) * Math.PI * 2;
    // 1項目だけ（100%）のときは円を2つの半円で描く
    const d = slices.length === 1 ? arc(a, a + Math.PI) + ' ' + arc(a + Math.PI, a + Math.PI * 2 - 1e-6) : arc(a, a1);
    a = a1;
    return `<path class="slice ${s.cls}${slices.length === 1 ? ' single' : ''}" data-i="${i}" d="${d}"/>`;
  }).join('');

  el.innerHTML = `<div class="pie-wrap chart">
      <svg viewBox="0 0 ${S} ${S}" role="img" aria-label="カテゴリ別の支出の円グラフ">${paths}
        <text class="pie-center-label" x="${C}" y="${C - 8}" text-anchor="middle">合計</text>
        <text class="pie-center-value" x="${C}" y="${C + 16}" text-anchor="middle">${yen(sum)}</text>
      </svg>
    </div>
    <ul class="pie-legend">${slices.map((s, i) => `
      <li data-i="${i}"><i class="swatch ${s.cls}"></i><span class="name">${esc(s.name)}</span>
        <span class="val">${yen(s.v)}</span><span class="pct">${((s.v / sum) * 100).toFixed(1)}%</span></li>`).join('')}
    </ul>`;

  const svgEl = el.querySelector('svg');
  const select = (i, ev) => {
    el.querySelectorAll('.slice').forEach((p) => p.classList.toggle('dim', Number(p.dataset.i) !== i));
    el.querySelectorAll('.pie-legend li').forEach((li) => li.classList.toggle('on', Number(li.dataset.i) === i));
    const s = slices[i];
    const detail = s.detail ? s.detail.map(([n, v]) => `<div class="t-row"><span>${esc(n)}</span><span>${yen(v)}</span></div>`).join('') : '';
    showTip(`<div class="t-title"><i class="swatch ${s.cls}"></i>${esc(s.name)}</div>
      <div class="t-row"><span>${yen(s.v)}</span><span>${((s.v / sum) * 100).toFixed(1)}%</span></div>${detail}`, ev.clientX, ev.clientY);
  };
  svgEl.addEventListener('pointerdown', (ev) => {
    const p = ev.target.closest('.slice');
    if (p) select(Number(p.dataset.i), ev); else hideTip();
  });
  svgEl.addEventListener('pointermove', (ev) => {
    if (ev.pointerType !== 'mouse') return;
    const p = ev.target.closest('.slice');
    if (p) select(Number(p.dataset.i), ev); else hideTip();
  });
  svgEl.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') hideTip(); });
}

const tooltip = $('#tooltip');
function showTip(html, x0, y0) {
  tooltip.innerHTML = html;
  tooltip.classList.remove('hidden');
  const r = tooltip.getBoundingClientRect();
  let x = x0 - r.width / 2, y = y0 - r.height - 16;
  x = Math.max(8, Math.min(x, innerWidth - r.width - 8));
  if (y < 8) y = y0 + 16;
  tooltip.style.left = x + 'px';
  tooltip.style.top = y + 'px';
}
function hideTip() {
  tooltip.classList.add('hidden');
  $$('.year-chart .hit.on').forEach((h) => h.classList.remove('on'));
  $$('.slice.dim').forEach((p) => p.classList.remove('dim'));
  $$('.pie-legend li.on').forEach((li) => li.classList.remove('on'));
}
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.chart')) hideTip(); });
addEventListener('scroll', hideTip, { passive: true });

function renderYearChart() {
  state.year = Number(state.month.slice(0, 4)); // 年月選択で選んでいる月の年
  $('#year-label').textContent = state.year + '年';
  const months = Array.from({ length: 12 }, (_, i) => {
    const key = `${state.year}-${pad(i + 1)}`;
    const txs = monthTx(key);
    return {
      label: i + 1 + '月',
      income: txs.filter((t) => t.type === 'income').reduce((s, t) => s + t.amount, 0),
      expense: txs.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0),
    };
  });

  $('#year-table tbody').innerHTML = months.map((mo) => `
    <tr><td>${mo.label}</td><td class="num">${yen(mo.income)}</td><td class="num">${yen(mo.expense)}</td>
    <td class="num">${signedYen(mo.income - mo.expense)}</td></tr>`).join('');

  const W = 360, H = 200, L = 40, R = 4, T = 8, B = 22;
  const pw = W - L - R, ph = H - T - B;
  const rawMax = Math.max(1, ...months.flatMap((mo) => [mo.income, mo.expense]));
  const step = niceStep(rawMax / 4);
  const yMax = Math.ceil(rawMax / step) * step;
  const yPos = (v) => T + ph - (v / yMax) * ph;
  const slot = pw / 12;
  const bw = Math.min(10, slot * 0.36);
  const gap = 1.5;

  const bar = (x, w, v, cls) => {
    if (!v) return '';
    const y = yPos(v), h = T + ph - y, r = Math.min(3, h, w / 2);
    // 上端のみ角丸（ベースライン側は直角）
    return `<path class="${cls}" d="M${x},${T + ph} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${T + ph} Z"/>`;
  };

  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${state.year}年 月別の収入と支出"><g class="grid axis">`;
  for (let v = 0; v <= yMax; v += step) {
    svg += `<line x1="${L}" x2="${W - R}" y1="${yPos(v)}" y2="${yPos(v)}"/>`;
    svg += `<text x="${L - 5}" y="${yPos(v) + 4}" text-anchor="end">${shortYen(v)}</text>`;
  }
  svg += '</g><g class="axis">';
  months.forEach((mo, i) => {
    svg += `<text x="${L + slot * i + slot / 2}" y="${H - 6}" text-anchor="middle">${i + 1}</text>`;
  });
  svg += '</g>';
  months.forEach((mo, i) => {
    const cur = `${state.year}-${pad(i + 1)}` === state.month ? ' cur' : ''; // 選んでいる月の列を薄く色付け
    svg += `<rect class="hit${cur}" data-i="${i}" x="${L + slot * i}" y="${T}" width="${slot}" height="${ph}"/>`;
  });
  if (prefs.yearChart === 'line') {
    // 未来の月は線を引かない（0円に落ちて見えるのを防ぐ）
    const now = new Date();
    const last = state.year < now.getFullYear() ? 11 : state.year === now.getFullYear() ? now.getMonth() : -1;
    const xs = (i) => L + slot * i + slot / 2;
    for (const [key, cls] of [['income', 'l-income'], ['expense', 'l-expense']]) {
      if (last < 0) break;
      const pts = months.slice(0, last + 1).map((mo, i) => `${xs(i).toFixed(1)},${yPos(mo[key]).toFixed(1)}`);
      svg += `<polyline class="line ${cls}" points="${pts.join(' ')}"/>`;
      svg += months.slice(0, last + 1).map((mo, i) => `<circle class="dot-mark ${cls}" cx="${xs(i).toFixed(1)}" cy="${yPos(mo[key]).toFixed(1)}" r="3.5"/>`).join('');
    }
  } else {
    months.forEach((mo, i) => {
      const cx = L + slot * i + slot / 2;
      svg += bar(cx - gap / 2 - bw, bw, mo.income, 'b-income');
      svg += bar(cx + gap / 2, bw, mo.expense, 'b-expense');
    });
  }
  svg += '</svg>';

  const el = $('#year-chart');
  el.innerHTML = svg;
  const svgEl = el.querySelector('svg');
  // タップ・ホバーした位置の月を表示（棒の上でも反応するよう座標から月を求める）
  const pick = (ev) => {
    const r = svgEl.getBoundingClientRect();
    const x = ((ev.clientX - r.left) / r.width) * W;
    const i = Math.floor((x - L) / slot);
    if (!(i >= 0 && i <= 11)) { hideTip(); return; } // 範囲外や非表示（幅0でNaN）のときは何もしない
    const mo = months[i];
    $$('.year-chart .hit').forEach((h) => h.classList.toggle('on', Number(h.dataset.i) === i));
    const cx = r.left + ((L + slot * i + slot / 2) / W) * r.width;
    showTip(`<div class="t-title">${state.year}年${mo.label}</div>
      <div class="t-row"><span><i class="swatch income"></i>収入</span><span>${yen(mo.income)}</span></div>
      <div class="t-row"><span><i class="swatch expense"></i>支出</span><span>${yen(mo.expense)}</span></div>
      <div class="t-row"><span>収支</span><span>${signedYen(mo.income - mo.expense)}</span></div>`, cx, r.top + (T / H) * r.height);
  };
  svgEl.addEventListener('pointerdown', pick);
  svgEl.addEventListener('pointermove', (ev) => { if (ev.pointerType === 'mouse') pick(ev); });
  svgEl.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') hideTip(); });
}

function niceStep(x) {
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  const n = x / p;
  return Math.max(1, (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p);
}
function shortYen(v) {
  return v >= 10000 ? (v / 10000).toLocaleString('ja-JP') + '万' : v.toLocaleString('ja-JP');
}
// 年の ◀▶ は年月選択ごと1年動かす
$('#prev-year').addEventListener('click', () => { hideTip(); setMonth(shiftYm(state.month, -12)); });
$('#next-year').addEventListener('click', () => { hideTip(); setMonth(shiftYm(state.month, 12)); });

// ================= 目標 =================
function goalFor(month) {
  let best = null;
  for (const g of data.goals) if (g.from <= month && (!best || g.from > best.from)) best = g;
  // 「支出の目標額」（expense）は廃止。古いデータに残っていても使わない
  return best && (best.saving !== null || catGoalList(best).length) ? best : null;
}

// 存在する支出カテゴリのうち目標があるもの（カテゴリの並び順）
function catGoalList(g) {
  if (!g?.cats) return [];
  return catsOf('expense')
    .filter((c) => g.cats[c.id] !== undefined)
    .map((c) => ({ cat: c, goal: g.cats[c.id] }));
}

function monthTotals(month) {
  const txs = monthTx(month);
  const income = txs.filter((t) => t.type === 'income').reduce((s, t) => s + t.amount, 0);
  const expense = txs.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
  return { income, expense, saving: income - expense };
}


const monthLabel = (m) => `${m.slice(0, 4)}年${Number(m.slice(5))}月`;
const pct = (v, max) => (max > 0 ? Math.max(0, Math.min(100, (v / max) * 100)) : v > 0 ? 100 : 0);

// 支出のバー。目標を超えたら「目標までの分」と「超えた分（赤の斜線）」に分けて表示
function meterHtml(spent, goal, extra = '') {
  if (spent > goal) {
    const base = (goal / spent) * 100;
    return `<div class="meter over ${extra}" title="目標 ${yen(goal)}">
      ${goal > 0 ? `<div class="meter-fill expense" style="width:${base}%"></div>` : ''}
      <div class="meter-excess" style="width:${100 - base}%"></div></div>`;
  }
  return `<div class="meter ${extra}"><div class="meter-fill expense" style="width:${pct(spent, goal)}%"></div></div>`;
}

// その月のカテゴリ別の支出目標と実績の一覧
function goalChecks(month) {
  const g = goalFor(month);
  if (!g) return [];
  const spent = new Map();
  for (const t of monthTx(month)) {
    if (t.type === 'expense') spent.set(t.categoryId, (spent.get(t.categoryId) || 0) + t.amount);
  }
  return catGoalList(g).map(({ cat, goal }) => ({ key: cat.id, label: cat.name, goal, spent: spent.get(cat.id) || 0 }));
}
const hasOver = (month) => goalChecks(month).some((c) => c.spent > c.goal);

// 今月どれかの目標を超えていたら、下のタブの「目標」に赤い印
function renderOverBadge() {
  const over = hasOver(today().slice(0, 7));
  const tab = $('.tab[data-view="goal"]');
  tab.classList.toggle('alert', over);
  tab.setAttribute('aria-label', over ? '目標（今月の目標オーバーあり）' : '目標');
}

function savingGoalHtml(saving, goal) {
  const diff = saving - goal;
  const reached = diff >= 0;
  return `<div class="goal-row">
    <div class="goal-top"><span class="goal-name">貯金（収入−支出）</span><span>${signedYen(saving)} <span class="muted">/ 目標 ${yen(goal)}</span></span></div>
    <div class="meter"><div class="meter-fill saving" style="width:${pct(saving, goal)}%"></div></div>
    <div class="goal-diff ${reached ? 'good' : ''}">${reached ? `✓ 目標を <strong>${yen(diff)}</strong> 上回っています` : `目標まであと <strong>${yen(-diff)}</strong>`}</div>
  </div>`;
}

function renderGoalCard() {
  const el = $('#goal-card');
  const month = state.month;
  const g = goalFor(month);
  if (state.goalEditing) {
    const val = (v) => (v === null || v === undefined ? '' : v.toLocaleString('ja-JP'));
    el.innerHTML = `<h2>目標を設定</h2>
      <form id="goal-form" class="goal-form" autocomplete="off">
        <label class="field">貯金の目標額（月）<input class="amount-input" name="saving" inputmode="numeric" placeholder="未設定" value="${val(g?.saving)}"></label>
        <div class="cat-goals">
          <div class="cat-goals-title">カテゴリ別の支出目標（月）</div>
          <div class="cat-goal-inputs">
            ${catsOf('expense').map((c) => `
              <label class="cat-goal-input"><span>${esc(c.name)}</span>
                <input class="amount-input" data-goal-cat="${c.id}" inputmode="numeric" placeholder="未設定" value="${val(g?.cats?.[c.id])}"></label>`).join('')}
          </div>
          <p class="muted" id="cat-goal-sum"></p>
        </div>
        <button type="button" class="block" id="goal-clear">すべて未設定に戻す</button>
        <p class="muted">${monthLabel(month)}から適用され、翌月以降も同じ目標が続きます。空欄にすると目標なしになります。</p>
        <div class="edit-actions">
          <button type="button" id="goal-cancel">やめる</button>
          <button type="submit" class="primary">保存</button>
        </div>
      </form>`;
    updateCatGoalSum();
    return;
  }
  if (!g) {
    el.innerHTML = `<div class="card-head"><h2>目標</h2><button type="button" class="small" id="goal-edit">設定する</button></div>
      <p class="muted">貯金の目標額や、カテゴリ別の支出目標を決めると、この月の差額が表示されます。</p>`;
    return;
  }
  const t = monthTotals(month);
  const badge = hasOver(month) ? '<span class="over-badge">⚠ オーバーあり</span>' : '';
  el.innerHTML = `<div class="card-head"><h2>目標との差額${badge}</h2><button type="button" class="small" id="goal-edit">変更</button></div>
    ${g.saving !== null ? savingGoalHtml(t.saving, g.saving) : ''}
    ${catGoalsHtml(g, month)}`;
}

function catGoalsHtml(g, month) {
  const list = catGoalList(g);
  if (!list.length) return '';
  const spent = new Map();
  for (const t of monthTx(month)) if (t.type === 'expense') spent.set(t.categoryId, (spent.get(t.categoryId) || 0) + t.amount);
  return `<div class="goal-row cat-goal-list">
    <div class="goal-top"><span class="goal-name">カテゴリ別</span></div>
    ${list.map(({ cat, goal }) => {
      const s = spent.get(cat.id) || 0;
      const diff = goal - s;
      // 残りがプラス（まだ使える）は緑、マイナス（超えた）は赤。記号と文言でも区別する
      return `<div class="cat-goal ${diff < 0 ? 'is-over' : 'is-left'}">
        <div class="goal-top"><span>${esc(cat.name)}</span><span>${yen(s)} <span class="muted">/ ${yen(goal)}</span></span></div>
        ${meterHtml(s, goal, 'thin')}
        <div class="cat-goal-diff ${diff < 0 ? 'bad' : 'good'}">${diff < 0 ? `⚠ <strong>−${yen(-diff)}</strong> オーバー` : `残り <strong>+${yen(diff)}</strong>`}</div>
      </div>`;
    }).join('')}
  </div>`;
}

// 目標フォーム：カテゴリ別目標の合計
function updateCatGoalSum() {
  const el = $('#cat-goal-sum');
  if (!el) return;
  const num = (s) => Number(s.replace(/\D/g, '')) || 0;
  const sum = [...$$('[data-goal-cat]')].reduce((s, i) => s + num(i.value), 0);
  el.textContent = `カテゴリ別の合計 ${yen(sum)}`;
}

document.addEventListener('click', (e) => {
  if (e.target.closest('#goal-edit')) { state.goalEditing = true; renderGoalCard(); $('#goal-form [name=saving]').focus(); }
  if (e.target.closest('#goal-cancel')) { state.goalEditing = false; renderGoalCard(); }
  // 入力欄をすべて空にするだけ。保存を押すまでは反映しない（やめるで元に戻せる）
  if (e.target.closest('#goal-clear')) {
    for (const i of $$('#goal-form .amount-input')) i.value = '';
    updateCatGoalSum();
    toast('すべて未設定にしました。「保存」で反映されます');
  }
});
document.addEventListener('submit', (e) => {
  if (e.target.id !== 'goal-form') return;
  e.preventDefault();
  const num = (s) => { const d = s.replace(/\D/g, ''); return d ? Number(d) : null; };
  const cats = {};
  for (const i of e.target.querySelectorAll('[data-goal-cat]')) {
    const v = num(i.value);
    if (v !== null) cats[i.dataset.goalCat] = v;
  }
  const goal = { from: state.month, expense: null, saving: num(e.target.saving.value), cats };
  data.goals = data.goals.filter((g) => g.from !== goal.from);
  data.goals.push(goal);
  saveData();
  state.goalEditing = false;
  toast(goal.saving === null && !Object.keys(cats).length ?`${monthLabel(goal.from)}以降の目標をなしにしました` : `${monthLabel(goal.from)}以降の目標を保存しました`);
  render();
});

// 金額入力欄（目標など）は数字だけ受け付けて3桁区切り
document.addEventListener('input', (e) => {
  if (!e.target.classList?.contains('amount-input')) return;
  const el = e.target;
  const digits = el.value.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 10);
  el.value = digits ? Number(digits).toLocaleString('ja-JP') : '';
  if (el.closest('#goal-form')) updateCatGoalSum();
});

// ================= 設定 =================
function renderSettings() {
  $('#last-backup').textContent = data.lastBackupAt ? new Date(data.lastBackupAt).toLocaleString('ja-JP') : '未実施';
  for (const type of ['expense', 'income']) {
    $(`#cat-list-${type}`).innerHTML = catsOf(type).map((c) => {
      const used = data.transactions.filter((t) => t.categoryId === c.id).length;
      const inRecur = data.recurring.some((r) => r.categoryId === c.id);
      const pinned = isOther(c.name); // 「その他」は最後に固定なので動かさない
      if (c.id === state.catEditingId) {
        return `<li data-cat-id="${c.id}" ${pinned ? 'data-pinned' : ''} class="editing">
          <form class="cat-rename" data-rename-cat="${c.id}">
            <input type="text" name="name" value="${esc(c.name)}" maxlength="20" required aria-label="新しいカテゴリ名" enterkeyhint="done">
            <button type="submit" class="small primary">保存</button>
            <button type="button" class="small" data-rename-cancel>やめる</button>
          </form></li>`;
      }
      const handle = pinned
        ? '<span class="drag-spacer" aria-hidden="true"></span>'
        : `<button type="button" class="drag-handle" aria-label="${esc(c.name)}の並び順を変える（ドラッグ、または上下キー）">
             <svg viewBox="0 0 12 20" aria-hidden="true"><circle cx="3" cy="4" r="1.6"/><circle cx="9" cy="4" r="1.6"/><circle cx="3" cy="10" r="1.6"/><circle cx="9" cy="10" r="1.6"/><circle cx="3" cy="16" r="1.6"/><circle cx="9" cy="16" r="1.6"/></svg></button>`;
      return `<li data-cat-id="${c.id}" ${pinned ? 'data-pinned' : ''}>${handle}<span class="cat-name">${esc(c.name)}<span class="count">${[used ? used + '件' : '', inRecur ? '固定費' : ''].filter(Boolean).join('・')}</span></span>
        ${pinned ? '' : `<button type="button" class="small" data-edit-cat="${c.id}" aria-label="${esc(c.name)}の名前を変更">変更</button>`}
        <button type="button" class="small danger" data-del-cat="${c.id}" ${used || inRecur ? `disabled title="${used ? '記録' : '固定費'}で使っているため削除できません"` : ''}
          aria-label="${esc(c.name)}を削除${used || inRecur ? '（使用中のため削除できません）' : ''}">削除</button></li>`;
    }).join('');
  }
  $('#year-start').value = String(data.yearStartMonth || 1);
  $('#storage-info').textContent = `記録 ${data.transactions.length} 件`;
  renderRecurring();
}

// ---- 固定費（毎月の自動入力） ----
const ymOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const shiftYm = (m, n) => { const [y, mo] = m.split('-').map(Number); return ymOf(new Date(y, mo - 1 + n, 1)); };
// その月の記録日（31日などがない月は月末）
const ruleDate = (m, day) => { const [y, mo] = m.split('-').map(Number); return `${m}-${pad(Math.min(day, new Date(y, mo, 0).getDate()))}`; };
const everyLabel = (day) => (day === 31 ? '毎月末' : `毎月${day}日`);

// 記録日を過ぎた月の分を記録する（アプリを開いたときなどに実行。開かなかった月の分もまとめて）
function applyRecurring() {
  const added = [];
  const nowYm = today().slice(0, 7);
  for (const r of data.recurring) {
    for (let m = shiftYm(r.lastApplied, 1); m <= nowYm; m = shiftYm(m, 1)) {
      const date = ruleDate(m, r.day);
      if (date > today()) break;
      const t = { id: newId(), type: r.type, amount: r.amount, categoryId: r.categoryId, date, memo: r.memo, recurringId: r.id, createdAt: Date.now() + added.length };
      data.transactions.push(t);
      added.push(t);
      r.lastApplied = m;
    }
  }
  if (!added.length) return;
  saveData();
  const names = added.slice(0, 3).map((t) => `${catName(t.categoryId)} ${yen(t.amount)}`).join('、');
  toast(`固定費を${added.length}件記録しました\n${names}${added.length > 3 ? ' ほか' : ''}`);
}

function renderRecurring() {
  const el = $('#recur-body');
  if (state.recurEditing) { el.innerHTML = recurFormHtml(); return; }
  const rules = [...data.recurring].sort((a, b) => a.day - b.day);
  el.innerHTML = (rules.length
    ? `<ul class="recur-list">${rules.map((r) => `
        <li>
          <div class="main"><div>${esc(catName(r.categoryId))}${r.memo ? ` <span class="muted">${esc(r.memo)}</span>` : ''}</div>
            <div class="sub">${everyLabel(r.day)}</div></div>
          <span class="amt ${r.type}">${r.type === 'income' ? '+' : '−'}${yen(r.amount)}</span>
          <button type="button" class="small" data-recur-edit="${r.id}">編集</button>
        </li>`).join('')}</ul>`
    : '<p class="muted">家賃やスマホ代、サブスクなどを登録すると、毎月決まった日に自動で記録されます。</p>')
    + '<button type="button" class="block" data-recur-edit="new">＋ 固定費を追加</button>';
}

function recurFormHtml() {
  const isNew = state.recurEditing === 'new';
  const r = isNew ? { type: 'expense', categoryId: '', amount: '', day: new Date().getDate(), memo: '' } : data.recurring.find((x) => x.id === state.recurEditing);
  const catOptions = (type) => catsOf(type).map((c) => `<option value="${c.id}" ${c.id === r.categoryId ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  const days = Array.from({ length: 31 }, (_, i) => i + 1)
    .map((d) => `<option value="${d}" ${d === r.day ? 'selected' : ''}>${d === 31 ? '31日（月末）' : d + '日'}</option>`).join('');
  return `<form id="recur-form" class="recur-form" autocomplete="off">
      <div class="type-toggle" role="radiogroup" aria-label="種別">
        <label><input type="radio" name="rtype" value="expense" ${r.type === 'expense' ? 'checked' : ''}><span>支出</span></label>
        <label><input type="radio" name="rtype" value="income" ${r.type === 'income' ? 'checked' : ''}><span>収入</span></label>
      </div>
      <div class="row2">
        <label class="field">カテゴリ<select name="category" required>${catOptions(r.type)}</select></label>
        <label class="field">金額（円）<input class="amount-input" name="amount" inputmode="numeric" required value="${r.amount ? r.amount.toLocaleString('ja-JP') : ''}"></label>
      </div>
      <div class="row2">
        <label class="field">毎月の日<select name="day">${days}</select></label>
        <label class="field">メモ<input type="text" name="memo" maxlength="200" placeholder="任意（例：家賃）" value="${esc(r.memo)}"></label>
      </div>
      ${isNew ? '<label class="check hidden" id="recur-now-wrap"><input type="checkbox" name="applyNow" checked> <span id="recur-now-label"></span></label>' : ''}
      <p class="muted">${isNew ? '' : '変更はこれから記録される分に反映されます。すでに記録された分は変わりません。'}31日がない月は月末に記録します。</p>
      <div class="edit-actions">
        <button type="button" id="recur-cancel">やめる</button>
        <button type="submit" class="primary">${isNew ? '登録' : '保存'}</button>
      </div>
      ${isNew ? '' : '<button type="button" class="block danger" id="recur-delete">この固定費を削除</button>'}
    </form>`;
}

// 新規登録で、今月の記録日がもう過ぎているときだけ「今月分も記録する」を出す
function updateRecurNow() {
  const f = $('#recur-form');
  const wrap = $('#recur-now-wrap');
  if (!f || !wrap) return;
  const date = ruleDate(today().slice(0, 7), Number(f.day.value));
  const passed = date <= today();
  wrap.classList.toggle('hidden', !passed);
  $('#recur-now-label').textContent = `今月分（${fmtDate(date)}）もすぐ記録する`;
}

document.addEventListener('click', (e) => {
  const edit = e.target.closest('[data-recur-edit]');
  if (edit) { state.recurEditing = edit.dataset.recurEdit; renderRecurring(); updateRecurNow(); return; }
  if (e.target.closest('#recur-cancel')) { state.recurEditing = null; renderRecurring(); return; }
  if (e.target.closest('#recur-delete')) {
    const r = data.recurring.find((x) => x.id === state.recurEditing);
    if (!r || !confirm(`固定費「${catName(r.categoryId)} ${yen(r.amount)}（${everyLabel(r.day)}）」を削除しますか？\nすでに記録された分は残ります。`)) return;
    data.recurring = data.recurring.filter((x) => x.id !== r.id);
    saveData();
    state.recurEditing = null;
    toast('固定費を削除しました');
    renderSettings();
  }
});
document.addEventListener('change', (e) => {
  const f = e.target.closest('#recur-form');
  if (!f) return;
  if (e.target.name === 'rtype') {
    f.category.innerHTML = catsOf(e.target.value).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  }
  if (e.target.name === 'day') updateRecurNow();
});
document.addEventListener('submit', (e) => {
  if (e.target.id !== 'recur-form') return;
  e.preventDefault();
  const f = e.target;
  const type = f.rtype.value;
  const amount = Number(f.amount.value.replace(/\D/g, ''));
  const categoryId = f.category.value;
  const day = Number(f.day.value);
  const memo = f.memo.value.trim().slice(0, 200);
  if (!amount) { toast('金額を入力してください'); return; }
  if (!catById(categoryId)) { toast('カテゴリを選んでください'); return; }

  if (state.recurEditing === 'new') {
    const nowYm = today().slice(0, 7);
    const passed = ruleDate(nowYm, day) <= today();
    // 今月分を記録するなら「先月まで記録済み」、しないなら「今月まで記録済み」として登録
    const applyNow = passed && f.applyNow?.checked;
    const lastApplied = passed && !applyNow ? nowYm : shiftYm(nowYm, -1);
    data.recurring.push({ id: newId(), type, categoryId, amount, day, memo, lastApplied });
    saveData();
    state.recurEditing = null;
    toast(`固定費を登録しました（${everyLabel(day)}）`);
    applyRecurring();
  } else {
    const r = data.recurring.find((x) => x.id === state.recurEditing);
    if (r) Object.assign(r, { type, categoryId, amount, day, memo });
    saveData();
    state.recurEditing = null;
    toast('固定費を保存しました');
  }
  render();
});

$('#cat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  const name = f.name.value.trim();
  const type = f.type.value;
  if (!name) return;
  if (data.categories.some((c) => c.type === type && c.name === name)) { toast('同じ名前のカテゴリがあります'); return; }
  data.categories.push({ id: newId(), name, type });
  saveData();
  f.name.value = '';
  renderSettings();
});

// ---- 1年の開始月 ----
$('#year-start').innerHTML = Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">${i + 1}月${i === 0 ? '（1月〜12月）' : `（${i + 1}月〜翌年${i}月）`}</option>`).join('');
$('#year-start').addEventListener('change', (e) => {
  data.yearStartMonth = cleanYearStart(Number(e.target.value));
  saveData();
  state.period = null;
  toast(`1年の開始月を${data.yearStartMonth}月にしました`);
});

// ---- カテゴリの名前の変更 ----
// ID は変えないので、記録・目標・固定費はそのまま新しい名前で表示される。「その他」は変更できない。
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-edit-cat]');
  if (b) {
    state.catEditingId = b.dataset.editCat;
    renderSettings();
    const input = $(`[data-rename-cat="${state.catEditingId}"] input`);
    if (input) { input.focus(); input.select(); }
    return;
  }
  if (e.target.closest('[data-rename-cancel]')) { state.catEditingId = null; renderSettings(); }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && e.target.closest?.('.cat-rename')) { state.catEditingId = null; renderSettings(); }
});
document.addEventListener('submit', (e) => {
  const f = e.target.closest('[data-rename-cat]');
  if (!f) return;
  e.preventDefault();
  const c = catById(f.dataset.renameCat);
  const name = f.name.value.trim().slice(0, 20);
  if (!c || isOther(c.name)) return;
  if (!name) { toast('名前を入れてください'); return; }
  if (name === c.name) { state.catEditingId = null; renderSettings(); return; }
  if (data.categories.some((x) => x.type === c.type && x.id !== c.id && x.name === name)) { toast('同じ名前のカテゴリがあります'); return; }
  if (isOther(name)) { toast('「その他」という名前には変更できません'); return; }
  const old = c.name;
  c.name = name;
  saveData();
  state.catEditingId = null;
  renderSettings();
  renderChips();
  toast(`「${old}」を「${name}」に変更しました`);
});

// ---- カテゴリの並べ替え ----
// 左端のつまみをドラッグして入れ替える（上下キーでも1つずつ動かせる）。「その他」は最後のまま。
function saveCatOrder(ul) {
  const type = ul.id.replace('cat-list-', '');
  const ids = [...ul.children].filter((li) => !li.hasAttribute('data-pinned')).map((li) => li.dataset.catId);
  const before = catsOf(type).filter((c) => !isOther(c.name)).map((c) => c.id);
  if (ids.join() === before.join()) return false;
  const list = ids.map(catById).filter(Boolean);
  const others = data.categories.filter((c) => c.type === type && isOther(c.name));
  data.categories = [...data.categories.filter((c) => c.type !== type), ...list, ...others];
  saveData();
  renderChips();
  return true;
}

let catDrag = null;
const pageY = (clientY) => clientY + window.scrollY;

function catDragStep() {
  const d = catDrag;
  if (!d) return;
  const { li, ul } = d;
  let dy = pageY(d.clientY) - d.startY;
  // 上の行の半分を超えたら入れ替え（下も同様。「その他」の下には行かせない）
  for (;;) {
    const prev = li.previousElementSibling;
    const next = li.nextElementSibling;
    if (prev && dy < -prev.offsetHeight / 2) {
      ul.insertBefore(li, prev); d.startY -= prev.offsetHeight; dy += prev.offsetHeight;
    } else if (next && !next.hasAttribute('data-pinned') && dy > next.offsetHeight / 2) {
      ul.insertBefore(next, li); d.startY += next.offsetHeight; dy -= next.offsetHeight;
    } else break;
  }
  // 一番上より上、「その他」（または一番下）より下へは動かさない
  const next = li.nextElementSibling;
  if (!li.previousElementSibling) dy = Math.max(dy, 0);
  if (!next || next.hasAttribute('data-pinned')) dy = Math.min(dy, 0);
  li.style.transform = `translateY(${dy}px)`;
}

// 画面の端まで持っていったら自動でスクロール
function catDragScroll() {
  const d = catDrag;
  if (!d) return;
  const tabbar = $('.tabbar').getBoundingClientRect().top;
  const edge = 70;
  let v = 0;
  if (d.clientY < edge) v = -Math.ceil((edge - d.clientY) / 6);
  else if (d.clientY > tabbar - edge) v = Math.ceil((d.clientY - (tabbar - edge)) / 6);
  if (v) { window.scrollBy(0, v); catDragStep(); }
  d.raf = requestAnimationFrame(catDragScroll);
}

document.addEventListener('pointerdown', (e) => {
  const h = e.target.closest('.drag-handle');
  if (!h || catDrag || (e.pointerType === 'mouse' && e.button !== 0)) return;
  e.preventDefault();
  const li = h.closest('li');
  h.setPointerCapture?.(e.pointerId);
  catDrag = { li, ul: li.parentElement, pointerId: e.pointerId, startY: pageY(e.clientY), clientY: e.clientY };
  li.classList.add('dragging');
  li.parentElement.classList.add('sorting');
  // 行を入れ替えたときにブラウザがスクロール位置を引き戻さないようにする（自動スクロールのため）
  document.documentElement.style.overflowAnchor = 'none';
  catDrag.raf = requestAnimationFrame(catDragScroll);
});
document.addEventListener('pointermove', (e) => {
  if (!catDrag || e.pointerId !== catDrag.pointerId) return;
  e.preventDefault();
  catDrag.clientY = e.clientY;
  catDragStep();
});
function endCatDrag(e) {
  if (!catDrag || e.pointerId !== catDrag.pointerId) return;
  const { li, ul, raf } = catDrag;
  cancelAnimationFrame(raf);
  catDrag = null;
  li.style.transform = '';
  li.classList.remove('dragging');
  ul.classList.remove('sorting');
  document.documentElement.style.overflowAnchor = '';
  if (saveCatOrder(ul)) toast('並び順を変更しました');
}
document.addEventListener('pointerup', endCatDrag);
document.addEventListener('pointercancel', endCatDrag);

// キーボード（上下キー）でも並べ替えられるようにする
document.addEventListener('keydown', (e) => {
  const h = e.target.closest?.('.drag-handle');
  if (!h || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  e.preventDefault();
  const li = h.closest('li');
  const ul = li.parentElement;
  if (e.key === 'ArrowUp' && li.previousElementSibling) ul.insertBefore(li, li.previousElementSibling);
  const next = li.nextElementSibling;
  if (e.key === 'ArrowDown' && next && !next.hasAttribute('data-pinned')) ul.insertBefore(next, li);
  h.focus();
  saveCatOrder(ul);
});

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-del-cat]');
  if (!b) return;
  const c = catById(b.dataset.delCat);
  if (!c) return;
  if (data.transactions.some((t) => t.categoryId === c.id)) { toast('使用中のカテゴリは削除できません'); return; }
  if (data.recurring.some((r) => r.categoryId === c.id)) { toast('固定費で使っているカテゴリは削除できません'); return; }
  if (!confirm(`カテゴリ「${c.name}」を削除しますか？`)) return;
  data.categories = data.categories.filter((x) => x.id !== c.id);
  saveData();
  renderSettings();
});

// ---- バックアップ ----
async function shareOrDownload(content, filename, mime) {
  const file = new File([content], filename, { type: mime });
  // スマホでは共有メニューから iCloud Drive / Googleドライブ / LINE などに保存できる
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return true;
    } catch (e) {
      if (e.name === 'AbortError') return false;
      // 共有に失敗したらダウンロードにフォールバック
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return true;
}

async function backup() {
  const payload = {
    app: 'kakeibo', version: 1, exportedAt: new Date().toISOString(),
    categories: data.categories, transactions: data.transactions, goals: data.goals, recurring: data.recurring,
    yearStartMonth: data.yearStartMonth,
  };
  const ok = await shareOrDownload(JSON.stringify(payload), `kakeibo-backup-${today()}.json`, 'application/json');
  if (!ok) return;
  data.lastBackupAt = Date.now();
  saveData({ changed: false });
  toast('バックアップを保存しました');
  render();
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-action="backup"]')) backup(); });

function renderBackupBanner() {
  const banner = $('#backup-banner');
  const hasUnsaved = data.transactions.length > 0 && (!data.lastBackupAt || (data.lastChangeAt || 0) > data.lastBackupAt);
  const days = data.lastBackupAt ? Math.floor((Date.now() - data.lastBackupAt) / 86400000) : null;
  const show = hasUnsaved && (days === null ? data.transactions.length >= 5 : days >= BACKUP_REMIND_DAYS);
  banner.classList.toggle('hidden', !show);
  if (show) $('#backup-banner-text').textContent = days === null ? 'まだバックアップしていません' : `最後のバックアップから${days}日経っています`;
}

$('#restore-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let d;
  try { d = JSON.parse(await file.text()); } catch { toast('ファイルを読み込めませんでした'); return; }
  if (d?.app !== 'kakeibo' || !isValidData(d)) { toast('家計簿のバックアップファイルではありません'); return; }
  const when = d.exportedAt ? new Date(d.exportedAt).toLocaleString('ja-JP') : '不明';
  if (!confirm(`バックアップ（${when}・${d.transactions.length}件）で、今のデータ（${data.transactions.length}件）を置き換えます。よろしいですか？`)) return;
  data = { version: 1, categories: d.categories, transactions: d.transactions, goals: cleanGoals(d.goals), recurring: cleanRecurring(d.recurring), yearStartMonth: cleanYearStart(d.yearStartMonth), lastBackupAt: Date.now(), lastChangeAt: Date.now() - 1 };
  saveData({ changed: false });
  state.period = null;
  resetForm();
  toast('復元しました');
  applyRecurring(); // バックアップ以降に記録日を過ぎた固定費があれば記録
  render();
});

$('#export-csv').addEventListener('click', () => {
  const cell = (v) => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows = [...data.transactions].sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || 0) - (b.createdAt || 0));
  const lines = ['日付,種別,カテゴリ,金額,メモ', ...rows.map((t) =>
    [t.date, t.type === 'income' ? '収入' : '支出', catName(t.categoryId), t.amount, t.memo].map(cell).join(','))];
  // BOM付きでExcelでも文字化けしない
  shareOrDownload('﻿' + lines.join('\r\n'), `kakeibo-${today()}.csv`, 'text/csv');
});

// ================= 起動 =================
// 別タブで変更されたら読み直す
addEventListener('storage', (e) => { if (e.key === STORAGE_KEY) { data = loadData(); render(); } });
// 日付をまたいでアプリを開き直したとき、入力日を今日に戻す
let shownDay = today();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || today() === shownDay) return;
  shownDay = today();
  if (!state.editingId) form.date.value = shownDay;
  applyRecurring();
  render();
});

form.date.value = today();
applyRecurring();
render();

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  // ホーム画面のアプリは開きっぱなしのことが多いので、戻ってきたときにも新しい版を確認する
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => {});
  });
}
