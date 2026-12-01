// app.js — gestionale finanze personali (local-first, IndexedDB, nessun server).
'use strict';

/* ---------- Archivio IndexedDB ---------- */
const DB = (() => {
  const STORES = ['transactions', 'categories', 'rules', 'profiles', 'accounts', 'deleted'];
  let db;
  const open = () => new Promise((res, rej) => {
    const r = indexedDB.open('finanze', 2);
    r.onupgradeneeded = () => STORES.forEach(s => r.result.objectStoreNames.contains(s) || r.result.createObjectStore(s, { keyPath: 'id' }));
    r.onsuccess = () => { db = r.result; res(); };
    r.onerror = () => rej(r.error);
  });
  const tx = (store, mode, fn) => new Promise((res, rej) => {
    const t = db.transaction(store, mode); const out = fn(t.objectStore(store));
    t.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
    t.onerror = () => rej(t.error);
  });
  return {
    open, STORES,
    all: s => tx(s, 'readonly', st => st.getAll()),
    put: (s, v) => tx(s, 'readwrite', st => { (Array.isArray(v) ? v : [v]).forEach(x => st.put(x)); }),
    del: (s, id) => tx(s, 'readwrite', st => { (Array.isArray(id) ? id : [id]).forEach(x => st.delete(x)); }),
    clear: s => tx(s, 'readwrite', st => { st.clear(); }),
  };
})();
const SYNC_STORES = ['transactions', 'categories', 'rules', 'profiles', 'accounts'];

/* ---------- Stato & utilità ---------- */
const S = { transactions: [], categories: [], rules: [], profiles: [], accounts: [], deleted: [] };
const UI = { mode: 'out', period: 'month', anchor: null, openCat: null };
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const slug = s => 'd-' + CSV.norm(s).replace(/ /g, '-');
const eur = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const fmt = c => eur.format(c / 100);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const iso = d => d.toLocaleDateString('sv-SE');
const today = () => iso(new Date());
const thisMonth = () => today().slice(0, 7);
const itDate = d => d.split('-').reverse().join('/');
const addDays = (s, n) => { const d = new Date(s + 'T12:00'); d.setDate(d.getDate() + n); return iso(d); };
const monthName = ym => { const [y, m] = ym.split('-'); return new Date(y, m - 1, 1).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' }); };
const shiftMonth = (ym, n) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const catById = id => S.categories.find(c => c.id === id);
const accById = id => S.accounts.find(a => a.id === id);
const transferCat = () => S.categories.find(c => c.kind === 'transfer');
const isTransfer = t => !!t.transferId || catById(t.categoryId)?.kind === 'transfer';
const ls = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const curAcc = () => $('#acc-filter').value;
const catIco = (c, size) => ico(c?.icon || 'tag', c?.color || '#757575', size);
const accIco = (a, size) => ico(a?.icon || 'wallet', a?.color || '#546e7a', size);
const centsToInput = c => (Math.abs(c) / 100).toFixed(2).replace('.', ',');

async function save(store, objs) {
  const arr = Array.isArray(objs) ? objs : [objs];
  const now = Date.now();
  arr.forEach(o => (o.updatedAt = now));
  if (arr.length) await DB.put(store, arr);
}
async function remove(store, ids) {
  const arr = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
  if (!arr.length) return;
  await DB.del(store, arr);
  const tombs = arr.map(id => ({ id: `${store}:${id}`, store, refId: id, at: Date.now() }));
  await DB.put('deleted', tombs);
  S.deleted.push(...tombs);
  S[store] = S[store].filter(x => !arr.includes(x.id));
}

function toast(msg, action, ms = 3500) {
  const t = $('#toast'); $('#toast-msg').textContent = msg; t.hidden = false;
  const b = $('#toast-btn');
  b.hidden = !action; if (action) { b.textContent = action.label; b.onclick = () => { t.hidden = true; action.fn(); }; }
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), action ? 8000 : ms);
}

/* ---------- Dati iniziali ---------- */
const DEFAULT_CATS = [
  ['Spesa', 'cart', '#43a047', 'out'], ['Casa', 'home', '#6d4c41', 'out'], ['Bollette', 'bolt', '#c0a000', 'out'],
  ['Trasporti', 'car', '#1e88e5', 'out'], ['Ristoranti e bar', 'food', '#fb8c00', 'out'], ['Salute', 'heart', '#e53935', 'out'],
  ['Svago', 'game', '#8e24aa', 'out'], ['Abbigliamento', 'shirt', '#d81b60', 'out'], ['Abbonamenti', 'tv', '#3949ab', 'out'],
  ['Viaggi', 'plane', '#00acc1', 'out'], ['Tasse e commissioni', 'receipt', '#757575', 'out'], ['Altro', 'dots', '#546e7a', 'out'],
  ['Stipendio', 'briefcase', '#43a047', 'in'], ['Rimborsi', 'undo', '#00897b', 'in'], ['Altre entrate', 'coins', '#7cb342', 'in'],
  ['Trasferimenti tra conti', 'repeat', '#546e7a', 'transfer'],
];
const DEFAULT_RULES = {
  'Spesa': ['esselunga', 'coop', 'conad', 'lidl', 'carrefour', 'eurospin', 'pam', 'despar', 'md spa', 'penny', 'aldi'],
  'Trasporti': ['eni', 'q8', 'tamoil', 'esso', 'telepass', 'trenitalia', 'italo', 'atm', 'uber', 'autostrade', 'free now'],
  'Abbonamenti': ['netflix', 'spotify', 'disney', 'amazon prime', 'dazn', 'icloud', 'google one', 'apple com bill'],
  'Bollette': ['enel', 'a2a', 'hera', 'iren', 'edison', 'tim', 'vodafone', 'fastweb', 'iliad', 'windtre', 'acea'],
  'Salute': ['farmacia', 'parafarmacia'],
  'Ristoranti e bar': ['ristorante', 'pizzeria', 'bar', 'mcdonald', 'just eat', 'deliveroo', 'glovo'],
  'Tasse e commissioni': ['imposta di bollo', 'commissioni', 'canone', 'f24'],
  'Stipendio': ['stipendio', 'emolumenti', 'retribuzione'],
  'Trasferimenti tra conti': ['revolut', 'top up', 'topup', 'ricarica', 'giroconto'],
};
// Nomi generici: il codice è pubblico, i nomi reali dei conti si impostano in Impostazioni → Conti.
const DEFAULT_ACCOUNTS = [['Conto corrente', 'bank', '#1e88e5'], ['Carta', 'card', '#8e24aa'], ['Contanti', 'cash', '#43a047']];

async function load() {
  for (const s of DB.STORES) S[s] = await DB.all(s);
  if (!S.categories.length) {
    S.categories = DEFAULT_CATS.map(([name, icon, color, kind], i) => ({ id: slug(name), name, icon, color, kind, order: i }));
    S.rules = Object.entries(DEFAULT_RULES).flatMap(([cat, kws]) => kws.map(k => ({ id: slug('r ' + k), keyword: k, categoryId: slug(cat) })));
    await save('categories', S.categories); await save('rules', S.rules);
  }
  if (!S.accounts.length) {
    S.accounts = DEFAULT_ACCOUNTS.map(([name, icon, color], i) => ({ id: slug(name), name, icon, color, order: i, balanceRef: null }));
    await save('accounts', S.accounts);
  }
  // migrazione dalle versioni con emoji
  const fixCats = S.categories.filter(c => !ICONS[c.icon] || !c.color).map((c, i) => {
    const d = DEFAULT_CATS.find(x => x[0] === c.name);
    c.icon = ICONS[c.icon] ? c.icon : d ? d[1] : 'tag'; c.color = c.color || (d ? d[2] : COLORS[i % COLORS.length]); return c;
  });
  await save('categories', fixCats);
  const fixAcc = S.accounts.filter(a => !ICONS[a.icon] || !a.color).map((a, i) => { a.icon = ICONS[a.icon] ? a.icon : ['bank', 'card', 'cash'][i] || 'wallet'; a.color = a.color || COLORS[(i * 5) % COLORS.length]; return a; });
  await save('accounts', fixAcc);
  const orphans = S.transactions.filter(t => !t.accountId || !accById(t.accountId));
  if (orphans.length) { orphans.forEach(t => (t.accountId = S.accounts[0].id)); await save('transactions', orphans); }
  S.categories.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  S.accounts.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

/* ---------- Conti e saldi ---------- */
function balanceOf(accId, at = today()) {
  const a = accById(accId), ref = a?.balanceRef || { date: '0000-00-00', amount: 0 };
  let b = ref.amount;
  for (const t of S.transactions) {
    if (t.accountId !== accId) continue;
    if (t.date > ref.date && t.date <= at) b += t.amount;
    else if (t.date > at && t.date <= ref.date) b -= t.amount;
  }
  return b;
}
function findAccount(name) {
  const n = CSV.norm(name); if (!n) return null;
  const words = new Set(n.split(' ').filter(w => w.length >= 3 && !/^(card|carta|plus|visa|debit|credit|conto)$/.test(w)));
  return S.accounts.find(a => CSV.norm(a.name) === n)
    || S.accounts.find(a => { const an = CSV.norm(a.name); return n.includes(an) || an.includes(n); })
    // basta una parola in comune: es. carta "XME Card Plus" → conto "Intesa XME"
    || S.accounts.find(a => CSV.norm(a.name).split(' ').some(w => words.has(w))) || null;
}
const accOptions = (sel, withAll) => (withAll ? `<option value="">Tutti i conti</option>` : '')
  + S.accounts.map(a => `<option value="${a.id}"${a.id === sel ? ' selected' : ''}>${esc(a.name)}</option>`).join('');
function renderAccFilter() {
  const cur = curAcc() || ls.get('accFilter') || '';
  $('#acc-filter').innerHTML = accOptions(cur, true);
  $('#acc-filter').value = accById(cur) ? cur : '';
  const a = curAcc();
  $('#hero-balance').textContent = fmt(a ? balanceOf(a) : S.accounts.reduce((s, x) => s + balanceOf(x.id), 0));
}
function renderAccCards() {
  const cur = curAcc();
  const total = S.accounts.reduce((s, a) => s + balanceOf(a.id), 0);
  $('#acc-cards').innerHTML = `<button class="acc-card${!cur ? ' sel' : ''}" data-acc="">${ico('wallet', '#0f766e', 34)}<span><span class="small">Totale</span><b class="${total >= 0 ? '' : 'neg'}">${fmt(total)}</b></span></button>`
    + S.accounts.map(a => { const b = balanceOf(a.id); return `<button class="acc-card${cur === a.id ? ' sel' : ''}" data-acc="${a.id}">${accIco(a, 34)}<span><span class="small">${esc(a.name)}</span><b class="${b >= 0 ? '' : 'neg'}">${fmt(b)}</b></span></button>`; }).join('');
}

/* ---------- Categorizzazione ---------- */
const fallbackCat = amount => S.categories.find(c => c.name === (amount >= 0 ? 'Altre entrate' : 'Altro'))?.id
  || S.categories.find(c => c.kind === (amount >= 0 ? 'in' : 'out'))?.id;
function ruleCategory(description) {
  const d = ` ${CSV.norm(description)} `;
  const hits = S.rules.filter(r => { const k = CSV.norm(r.keyword); return k && (d.includes(` ${k} `) || (k.length >= 5 && d.includes(k))); })
    .sort((a, b) => b.keyword.length - a.keyword.length);
  return hits[0]?.categoryId && catById(hits[0].categoryId) ? hits[0].categoryId : null;
}
function guessCategory(description, amount, csvCategoryName) {
  if (csvCategoryName) {
    const c = S.categories.find(c => CSV.norm(c.name) === CSV.norm(csvCategoryName));
    if (c) return c.id;
  }
  return ruleCategory(description) || fallbackCat(amount);
}
function catOptions(selected) {
  const groups = [['out', 'Spese'], ['in', 'Entrate'], ['transfer', 'Esclusi dai totali']];
  return groups.map(([k, lbl]) => {
    const cs = S.categories.filter(c => c.kind === k);
    return cs.length ? `<optgroup label="${lbl}">${cs.map(c => `<option value="${c.id}"${c.id === selected ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup>` : '';
  }).join('');
}

/* ---------- Navigazione ---------- */
function showTab(name) {
  $$('.tab').forEach(t => t.classList.toggle('active', t.id === `tab-${name}`));
  $$('.tabbar button').forEach(b => { const on = b.dataset.tab === name; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); });
  document.body.className = document.body.className.replace(/\btab-\w+/g, '').trim() + ` tab-${name}`;
  if (name === 'home') renderHome();
  if (name === 'list') renderList();
  if (name === 'set') renderSettings();
  if (name === 'add' && !$('#f-id').value) resetForm();
  window.scrollTo(0, 0);
}
const activeTab = () => $('.tab.active').id.slice(4);
function rerender() { renderAccFilter(); const t = activeTab(); if (t !== 'add' && t !== 'imp') showTab(t); }

/* ---------- Home: periodo, ciambella, categorie ---------- */
function periodRange() {
  const a = UI.anchor || today(), t = UI.period;
  if (t === 'day') {
    const lbl = a === today() ? 'Oggi' : a === addDays(today(), -1) ? 'Ieri' : new Date(a + 'T12:00').toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
    return { from: a, to: a, label: lbl };
  }
  if (t === 'week') {
    const d = new Date(a + 'T12:00'), from = addDays(a, -((d.getDay() + 6) % 7)), to = addDays(from, 6);
    const f = x => new Date(x + 'T12:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'short' });
    return { from, to, label: `${f(from)} – ${f(to)} ${to.slice(0, 4)}` };
  }
  if (t === 'year') return { from: a.slice(0, 4) + '-01-01', to: a.slice(0, 4) + '-12-31', label: a.slice(0, 4) };
  const ym = a.slice(0, 7), last = new Date(+ym.slice(0, 4), +ym.slice(5), 0).getDate();
  return { from: ym + '-01', to: `${ym}-${last}`, label: monthName(ym) };
}
function shiftPeriod(n) {
  const a = UI.anchor || today(), t = UI.period;
  if (t === 'day') UI.anchor = addDays(a, n);
  else if (t === 'week') UI.anchor = addDays(a, 7 * n);
  else if (t === 'year') UI.anchor = `${+a.slice(0, 4) + n}-01-01`;
  else UI.anchor = shiftMonth(a.slice(0, 7), n) + '-01';
  UI.openCat = null; renderHome();
}
const inRange = (t, r) => t.date >= r.from && t.date <= r.to;
function periodTx(r) {
  const a = curAcc();
  return S.transactions.filter(t => inRange(t, r) && !isTransfer(t) && (!a || t.accountId === a));
}
function renderHome() {
  renderAccFilter();
  $$('.periods button').forEach(b => b.classList.toggle('active', b.dataset.p === UI.period));
  $$('#hero-tabs button').forEach(b => { const on = b.dataset.mode === UI.mode; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); });
  const r = periodRange(); $('#p-label').textContent = r.label;
  const tx = periodTx(r), sign = UI.mode === 'out' ? -1 : 1;
  const inc = tx.filter(t => t.amount > 0).reduce((s, t) => s + t.amount, 0);
  const out = -tx.filter(t => t.amount < 0).reduce((s, t) => s + t.amount, 0) || 0; // evita "-0,00 €"
  $('#home-kpi').innerHTML = `<div><span>Entrate</span><b class="pos">${fmt(inc)}</b></div><div><span>Spese</span><b class="neg">${fmt(out)}</b></div>`
    + `<div><span>Risparmio</span><b class="${inc - out >= 0 ? 'pos' : 'neg'}">${fmt(inc - out)}</b></div>`;
  const by = new Map();
  tx.filter(t => Math.sign(t.amount) === sign).forEach(t => by.set(t.categoryId, (by.get(t.categoryId) || 0) + Math.abs(t.amount)));
  const rows = [...by].sort((a, b) => b[1] - a[1]), tot = rows.reduce((s, x) => s + x[1], 0);
  $('#d-total').textContent = fmt(tot); $('#d-total').className = sign < 0 ? 'neg' : 'pos';
  $('#d-sub').textContent = sign < 0 ? 'Spese' : 'Entrate';
  // ciambella
  const R = 78, C = 2 * Math.PI * R, gap = rows.length > 1 ? 2 : 0;
  let off = 0, svg = `<circle cx="100" cy="100" r="${R}" fill="none" stroke="var(--line)" stroke-width="24"/>`;
  rows.forEach(([id, v]) => {
    const len = (v / tot) * C, c = catById(id);
    svg += `<circle class="seg${UI.openCat === id ? ' hl' : ''}" data-cat="${id}" cx="100" cy="100" r="${R}" fill="none" stroke="${c?.color || '#999'}" stroke-width="24"
      stroke-dasharray="${Math.max(0, len - gap)} ${C}" stroke-dashoffset="${-off}" transform="rotate(-90 100 100)"><title>${esc(c?.name)}: ${fmt(v)}</title></circle>`;
    off += len;
  });
  $('#donut').innerHTML = svg;
  // elenco categorie
  $('#home-empty').hidden = rows.length > 0;
  $('#cat-sum').innerHTML = rows.map(([id, v]) => {
    const c = catById(id), open = UI.openCat === id;
    let det = '';
    if (open) {
      det = '<ul class="cat-detail">' + tx.filter(t => t.categoryId === id && Math.sign(t.amount) === sign).sort((a, b) => b.date.localeCompare(a.date))
        .map(t => `<li data-tx="${t.id}"><span><span class="d">${itDate(t.date).slice(0, 5)}</span>${esc(t.description || '—')}</span><span>${fmt(t.amount)}</span></li>`).join('') + '</ul>';
    }
    return `<li><div class="cat-row" data-cat="${id}" role="button" tabindex="0" aria-expanded="${open}">${catIco(c)}<span class="nm">${esc(c?.name || 'Senza categoria')}</span>
      <span class="pc">${Math.round(v / tot * 100)}%</span><span class="v">${fmt(v)}</span></div>${det}</li>`;
  }).join('');
  renderTrend();
}
function renderTrend() {
  const a = curAcc(), ym = (UI.anchor || today()).slice(0, 7);
  const months = Array.from({ length: 12 }, (_, i) => shiftMonth(ym, i - 11));
  const st = months.map(m => {
    const tx = S.transactions.filter(t => t.date.startsWith(m) && !isTransfer(t) && (!a || t.accountId === a));
    return { inc: tx.filter(t => t.amount > 0).reduce((s, t) => s + t.amount, 0), out: -tx.filter(t => t.amount < 0).reduce((s, t) => s + t.amount, 0) };
  });
  const max = Math.max(1, ...st.flatMap(s => [s.inc, s.out]));
  $('#sum-trend').innerHTML = months.map((m, i) => `<div class="m${m === ym ? ' sel' : ''}" data-m="${m}" title="${monthName(m)}: +${fmt(st[i].inc)} / -${fmt(st[i].out)}">
    <div class="pair"><i class="in" style="height:${st[i].inc / max * 100}%"></i><i class="out" style="height:${st[i].out / max * 100}%"></i></div>
    <span>${new Date(m + '-01T12:00').toLocaleDateString('it-IT', { month: 'narrow' })}</span></div>`).join('');
}

/* ---------- Lista movimenti ---------- */
function filteredTx() {
  const m = $('#list-month').value, c = $('#list-cat').value, q = CSV.norm($('#list-q').value), a = curAcc();
  return S.transactions.filter(t => (!a || t.accountId === a) && (!m || t.date.startsWith(m)) && (!c || t.categoryId === c)
    && (!q || CSV.norm(`${t.description} ${t.note || ''} ${catById(t.categoryId)?.name || ''}`).includes(q)))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || 0) - (a.createdAt || 0));
}
const kpi = (label, v, cls) => `<div class="kpi"><span class="small">${label}</span><b class="${cls || ''}">${fmt(v)}</b></div>`;
function renderList() {
  renderAccFilter(); renderAccCards();
  const sel = $('#list-cat'), cur = sel.value;
  sel.innerHTML = `<option value="">Tutte le categorie</option>${catOptions(cur)}`; sel.value = cur;
  const list = filteredTx(), all = !curAcc();
  const inc = list.filter(t => t.amount > 0 && !isTransfer(t)).reduce((s, t) => s + t.amount, 0);
  const out = list.filter(t => t.amount < 0 && !isTransfer(t)).reduce((s, t) => s + t.amount, 0);
  $('#list-totals').innerHTML = kpi('Entrate', inc, 'pos') + kpi('Spese', out, 'neg') + kpi('Differenza', inc + out, inc + out >= 0 ? 'pos' : 'neg');
  $('#list-empty').hidden = list.length > 0;
  let html = '', day = '';
  for (const t of list.slice(0, 1000)) {
    if (t.date !== day) { day = t.date; html += `<li class="day">${new Date(day + 'T12:00').toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</li>`; }
    const c = catById(t.categoryId), a = accById(t.accountId);
    const sub = [c?.name, all ? a?.name : null].filter(Boolean).map(esc).join(' · ') + (t.source === 'auto' && !t.reconciled ? ' · <span class="prov">⏳ provvisorio</span>' : '');
    html += `<li class="tx" data-id="${t.id}" role="button" tabindex="0">${catIco(c, 38)}
      <div class="main"><div class="desc">${esc(t.description || c?.name || '—')}</div><div class="sub">${sub}</div></div>
      <span class="amt ${t.amount >= 0 ? 'pos' : 'neg'}">${fmt(t.amount)}</span></li>`;
  }
  if (list.length > 1000) html += `<li class="day">…e altri ${list.length - 1000} movimenti: restringi i filtri</li>`;
  $('#tx-list').innerHTML = html;
}

/* ---------- Nuovo / modifica ---------- */
const formKind = () => document.querySelector('input[name=kind]:checked').value;
function applyKindUI() {
  const k = formKind();
  $$('[data-kind=transfer]').forEach(el => (el.hidden = k !== 'transfer'));
  $$('[data-kind=inout]').forEach(el => (el.hidden = k === 'transfer'));
  $('#f-acc-lbl').textContent = k === 'transfer' ? 'Dal conto' : 'Conto';
  document.body.classList.remove('kind-out', 'kind-in', 'kind-transfer'); document.body.classList.add(`kind-${k}`);
}
function renderCatGrid() {
  const kind = formKind() === 'in' ? 'in' : 'out', sel = $('#f-cat').value;
  $('#f-cat-grid').innerHTML = S.categories.filter(c => c.kind === kind).map(c =>
    `<button type="button" class="icon-tile${c.id === sel ? ' sel' : ''}" data-cat="${c.id}" style="--c:${c.color}" aria-pressed="${c.id === sel}">${catIco(c, 48)}<span>${esc(c.name)}</span></button>`).join('')
    + `<button type="button" class="icon-tile add" data-new="${kind}">${ico('plus', 'transparent', 48)}<span>Nuova</span></button>`;
}
function setCat(id) { $('#f-cat').value = id || ''; renderCatGrid(); }
function renderAccChips() {
  const chip = (a, sel, grp) => `<button type="button" class="chip${a.id === sel ? ' sel' : ''}" data-acc="${a.id}" data-grp="${grp}" aria-pressed="${a.id === sel}">${accIco(a, 28)}${esc(a.name)}</button>`;
  $('#f-acc-chips').innerHTML = S.accounts.map(a => chip(a, $('#f-acc').value, 1)).join('');
  $('#f-acc2-chips').innerHTML = S.accounts.map(a => chip(a, $('#f-acc2').value, 2)).join('');
}
function renderDateChips() {
  const d = $('#f-date').value;
  $$('#f-date-chips .chip[data-d]').forEach(b => b.classList.toggle('sel', d === addDays(today(), +b.dataset.d)));
  $('.chip-date').classList.toggle('sel', d !== today() && d !== addDays(today(), -1));
}
function resetForm(kind) {
  $('#tx-form').reset(); $('#f-id').value = '';
  if (kind) document.querySelector(`input[name=kind][value=${kind}]`).checked = true;
  $('#f-date').value = today();
  $('#f-save').textContent = 'Aggiungi';
  $('#f-cancel').hidden = $('#f-delete').hidden = $('#f-info').hidden = true;
  const def = curAcc() || ls.get('lastAcc') || S.accounts[0]?.id;
  $('#f-acc').value = accById(def) ? def : S.accounts[0]?.id; $('#f-acc2').value = S.accounts.find(a => a.id !== $('#f-acc').value)?.id || '';
  $('#f-cat').value = '';
  applyKindUI(); renderCatGrid(); renderAccChips(); renderDateChips();
  $('#desc-suggest').innerHTML = [...new Set(S.transactions.map(t => t.description).filter(Boolean))].slice(-300).map(d => `<option value="${esc(d)}">`).join('');
}
function openAdd(kind) { $('#f-id').value = ''; showTab('add'); resetForm(kind); setTimeout(() => $('#f-amount').focus(), 50); }
function editTx(id) {
  const t = S.transactions.find(x => x.id === id); if (!t) return;
  $('#f-id').value = t.id; showTab('add');
  $('#tx-form').reset(); $('#f-id').value = t.id;
  const legs = t.transferId ? S.transactions.filter(x => x.transferId === t.transferId) : null;
  const kind = legs && legs.length === 2 ? 'transfer' : t.amount >= 0 ? 'in' : 'out';
  document.querySelector(`input[name=kind][value=${kind}]`).checked = true;
  if (kind === 'transfer') { $('#f-acc').value = legs.find(x => x.amount < 0).accountId; $('#f-acc2').value = legs.find(x => x.amount > 0).accountId; }
  else { $('#f-acc').value = t.accountId; $('#f-acc2').value = S.accounts.find(a => a.id !== t.accountId)?.id || ''; }
  $('#f-cat').value = t.categoryId;
  $('#f-amount').value = centsToInput(t.amount);
  $('#f-date').value = t.date; $('#f-desc').value = t.description; $('#f-note').value = t.note || '';
  $('#f-save').textContent = 'Salva modifiche';
  $('#f-cancel').hidden = $('#f-delete').hidden = false;
  applyKindUI(); renderCatGrid(); renderAccChips(); renderDateChips();
  const info = [];
  if (t.source === 'auto') info.push(t.reconciled ? 'Registrato da notifica e confermato dall\'estratto conto.' : 'Registrato da notifica, in attesa di conferma dall\'estratto conto.');
  if (t.source === 'csv') info.push('Importato da estratto conto.');
  if (t.bankDescription && t.bankDescription !== t.description) info.push(`Descrizione banca: ${t.bankDescription}`);
  $('#f-info').textContent = info.join(' '); $('#f-info').hidden = !info.length;
}
async function saveForm(e) {
  e.preventDefault();
  const cents = CSV.parseAmount($('#f-amount').value);
  if (cents == null || cents === 0) { toast('Inserisci un importo'); $('#f-amount').focus(); return; }
  const kind = formKind(), id = $('#f-id').value, abs = Math.abs(cents);
  const prev = id && S.transactions.find(t => t.id === id);
  const base = { date: $('#f-date').value || today(), description: $('#f-desc').value.trim(), note: $('#f-note').value.trim() };
  let catChanged = false;
  if (kind === 'transfer') {
    const from = $('#f-acc').value, to = $('#f-acc2').value;
    if (!to || from === to) { toast('Scegli due conti diversi'); return; }
    const tid = prev?.transferId || uid();
    let legs = S.transactions.filter(x => x.transferId === tid);
    if (prev && !prev.transferId) legs = [prev];
    const outLeg = legs.find(x => x.amount < 0) || legs[0] || { id: uid(), source: 'manual', createdAt: Date.now() };
    const inLeg = legs.find(x => x !== outLeg) || { id: uid(), source: 'manual', createdAt: Date.now() };
    const desc = base.description || `Trasferimento ${accById(from).name} → ${accById(to).name}`;
    Object.assign(outLeg, base, { description: desc, accountId: from, amount: -abs, categoryId: transferCat()?.id, transferId: tid });
    Object.assign(inLeg, base, { description: desc, accountId: to, amount: abs, categoryId: transferCat()?.id, transferId: tid });
    for (const l of [outLeg, inLeg]) if (!S.transactions.includes(l)) S.transactions.push(l);
    await save('transactions', [outLeg, inLeg]);
  } else {
    let cat = $('#f-cat').value;
    if (!catById(cat) || catById(cat).kind !== kind) cat = ruleCategory(base.description) || fallbackCat(kind === 'in' ? 1 : -1);
    if (prev?.transferId) {
      await remove('transactions', S.transactions.filter(x => x.transferId === prev.transferId && x.id !== prev.id).map(x => x.id));
      delete prev.transferId;
    }
    catChanged = prev && prev.categoryId !== cat && prev.source !== 'manual';
    const t = Object.assign(prev || { id: uid(), source: 'manual', createdAt: Date.now() }, base,
      { accountId: $('#f-acc').value, amount: kind === 'in' ? abs : -abs, categoryId: cat });
    if (!prev) S.transactions.push(t);
    await save('transactions', t);
    if (catChanged) {
      const kw = CSV.norm(t.bankDescription || t.description).split(' ').slice(0, 2).join(' ');
      if (kw) setTimeout(() => toast('Categoria aggiornata', { label: `Usa sempre per "${kw}"`, fn: async () => {
        const r = { id: uid(), keyword: kw, categoryId: cat }; S.rules.push(r); await save('rules', r); toast('Regola creata');
      } }), 50);
    }
  }
  ls.set('lastAcc', $('#f-acc').value);
  if (!catChanged) toast(prev ? 'Movimento aggiornato' : `Aggiunto: ${kind === 'out' ? '-' : ''}${fmt(abs)}`);
  UI.anchor = base.date; $('#list-month').value = base.date.slice(0, 7);
  $('#f-id').value = '';
  showTab(prev ? 'list' : 'home');
}
async function deleteTx(id) {
  const t = S.transactions.find(x => x.id === id); if (!t) return;
  const ids = t.transferId ? S.transactions.filter(x => x.transferId === t.transferId).map(x => x.id) : [id];
  const backup = S.transactions.filter(x => ids.includes(x.id)).map(x => ({ ...x }));
  await remove('transactions', ids);
  toast(ids.length > 1 ? 'Trasferimento eliminato' : 'Movimento eliminato', { label: 'Annulla', fn: async () => {
    S.deleted = S.deleted.filter(d => !ids.includes(d.refId)); await DB.del('deleted', ids.map(i => `transactions:${i}`));
    S.transactions.push(...backup); await save('transactions', backup); rerender();
  } });
}

/* ---------- Editor categoria / conto ---------- */
const CAT_ICONS = ['cart', 'home', 'bolt', 'car', 'fuel', 'bus', 'food', 'coffee', 'heart', 'pill', 'game', 'ticket', 'music', 'shirt', 'scissors', 'tv', 'phone', 'wifi',
  'plane', 'umbrella', 'shield', 'receipt', 'book', 'school', 'paw', 'smile', 'gift', 'dumbbell', 'tools', 'star', 'briefcase', 'undo', 'coins', 'repeat', 'wallet', 'card', 'bank', 'cash', 'tag', 'dots'];
function openEditor({ type, item, kind }) {
  const d = $('#ed-dialog'), isCat = type === 'cat';
  const st = { icon: item?.icon || (isCat ? 'tag' : 'wallet'), color: item?.color || COLORS[(S[isCat ? 'categories' : 'accounts'].length * 3) % COLORS.length] };
  $('#ed-title').textContent = `${item ? 'Modifica' : 'Nuova'} ${isCat ? 'categoria' : 'conto'}`;
  $('#ed-name').value = item?.name || '';
  $('#ed-kind-wrap').hidden = !isCat || !!item; $('#ed-kind').value = item?.kind || kind || 'out';
  $('#ed-del').hidden = !item;
  const paint = () => {
    $('#ed-preview').innerHTML = ico(st.icon, st.color, 44);
    $('#ed-icons').innerHTML = CAT_ICONS.map(k => `<button type="button" data-i="${k}" class="${k === st.icon ? 'sel' : ''}" aria-label="${k}" aria-pressed="${k === st.icon}">${glyph(k)}</button>`).join('');
    $('#ed-colors').innerHTML = COLORS.map(c => `<button type="button" data-c="${c}" class="${c === st.color ? 'sel' : ''}" style="background:${c}" aria-label="Colore ${c}" aria-pressed="${c === st.color}"></button>`).join('');
  };
  paint();
  $('#ed-form').onsubmit = null;
  $('#ed-icons').onclick = e => { const b = e.target.closest('[data-i]'); if (b) { st.icon = b.dataset.i; paint(); } };
  $('#ed-colors').onclick = e => { const b = e.target.closest('[data-c]'); if (b) { st.color = b.dataset.c; paint(); } };
  return runDialog(d, v => (v === 'ok' && $('#ed-name').value.trim() ? { action: 'save', name: $('#ed-name').value.trim(), icon: st.icon, color: st.color, kind: $('#ed-kind').value }
    : v === 'delete' ? { action: 'delete' } : null), () => $('#ed-name').focus());
}
/** Apre un <dialog> e risolve con map(valore del pulsante premuto). Non dipende dall'evento "close". */
function runDialog(d, map, onOpen, validate) {
  return new Promise(res => {
    let done = false;
    const finish = v => { if (done) return; done = true; d.onclose = null; form.onsubmit = null; if (d.open) d.close(v); res(map(v)); };
    const form = d.querySelector('form');
    form.onsubmit = e => {
      const v = e.submitter?.value || 'ok';
      if (v === 'ok' && validate && !validate()) { e.preventDefault(); return; }
      e.preventDefault(); finish(v);
    };
    d.querySelectorAll('button[type=button][data-close]').forEach(b => (b.onclick = () => finish(b.dataset.close)));
    d.oncancel = e => { e.preventDefault(); finish('cancel'); };
    d.onclose = () => finish(d.returnValue || 'cancel');
    d.returnValue = ''; d.showModal(); onOpen?.();
  });
}
async function editCategory(id, kind) {
  const c = id ? catById(id) : null;
  const r = await openEditor({ type: 'cat', item: c, kind });
  if (!r) return null;
  if (r.action === 'delete') { await deleteCategory(id); return null; }
  const obj = c || { id: uid(), order: S.categories.length };
  Object.assign(obj, { name: r.name, icon: r.icon, color: r.color, kind: c ? c.kind : r.kind });
  if (!c) S.categories.push(obj);
  await save('categories', obj);
  return obj.id;
}
async function deleteCategory(id) {
  const c = catById(id), n = S.transactions.filter(t => t.categoryId === id).length;
  if (S.categories.filter(x => x.kind === c.kind).length <= 1) { toast('Serve almeno una categoria di questo tipo'); return false; }
  if (!confirm(`Eliminare "${c.name}"?${n ? ` I suoi ${n} movimenti passeranno a "Altro"/"Altre entrate".` : ''}`)) return false;
  await remove('categories', id);
  const moved = S.transactions.filter(t => t.categoryId === id); moved.forEach(t => (t.categoryId = fallbackCat(t.amount)));
  await save('transactions', moved);
  await remove('rules', S.rules.filter(r => r.categoryId === id).map(r => r.id));
  renderSettings(); return true;
}
async function editAccount(id) {
  const a = id ? accById(id) : null;
  const r = await openEditor({ type: 'acc', item: a });
  if (!r) return;
  if (r.action === 'delete') {
    const n = S.transactions.filter(t => t.accountId === id).length;
    if (S.accounts.length <= 1) return toast('Serve almeno un conto');
    if (!confirm(n ? `"${a.name}" ha ${n} movimenti: verranno eliminati anche quelli. Continuare?` : `Eliminare il conto "${a.name}"?`)) return;
    await remove('transactions', S.transactions.filter(t => t.accountId === id).map(t => t.id));
    await remove('accounts', id);
  } else {
    const obj = a || { id: uid(), order: S.accounts.length, balanceRef: null };
    Object.assign(obj, { name: r.name, icon: r.icon, color: r.color });
    if (!a) S.accounts.push(obj);
    await save('accounts', obj);
  }
  renderAccFilter(); renderSettings();
}

/* ---------- Import CSV / Excel ---------- */
const IMP = { text: '', xlsx: null, rows: [], headers: [], data: [], preview: [], profile: null, fileName: '', skipped: [] };
/** Uno o più file: se sono export di "Budget e finanze" li unisce, altrimenti importa il primo. */
async function onFiles(list) {
  const files = [...(list || [])]; if (!files.length) return;
  const sheets = [];
  for (const f of files) {
    const buf = await f.arrayBuffer(), h = new Uint8Array(buf.slice(0, 2));
    if (h[0] !== 0x50 || h[1] !== 0x4b) { sheets.length = 0; break; }
    try { const s = await CSV.readXlsxAll(buf); if (!isBudgetAppExport(s)) { sheets.length = 0; break; } sheets.push(...s); }
    catch { sheets.length = 0; break; }
  }
  if (sheets.length) return prepareBudgetApp(sheets, files.length);
  if (files.length > 1) toast('Importo solo il primo file: per gli estratti conto scegline uno alla volta', null, 5000);
  return onFile(files[0]);
}
async function onFile(file) {
  if (!file) return;
  IMP.ba = null; $('#imp-ba').hidden = true; $('#imp-generic').hidden = false;
  IMP.fileName = file.name;
  const buf = await file.arrayBuffer();
  const head = new Uint8Array(buf.slice(0, 4));
  try {
    if (head[0] === 0x50 && head[1] === 0x4b) { IMP.xlsx = await CSV.readXlsx(buf); IMP.text = ''; }
    else if (head[0] === 0xd0 && head[1] === 0xcf) { toast('Formato .xls vecchio non supportato: aprilo e salvalo come .xlsx o CSV', null, 6000); return; }
    else { IMP.xlsx = null; IMP.text = CSV.decode(buf); $('#m-delim').value = CSV.detectDelimiter(IMP.text); }
  } catch (err) { toast(`Impossibile leggere il file: ${err.message}`, null, 6000); return; }
  $('.csv-only').hidden = !!IMP.xlsx;
  reparse(true);
  $('#imp-step2').hidden = false;
  $('#imp-step2').scrollIntoView({ behavior: 'smooth' });
}
const impDelim = () => (IMP.xlsx ? 'xlsx' : $('#m-delim').value);
function guessTargetAccount() {
  const hay = CSV.norm(`${IMP.fileName} ${IMP.headers.join(' ')}`);
  if (/started date|data di inizio|revolut/.test(hay)) return findAccount('revolut')?.id || findAccount('carta')?.id;
  if (/intesa|xme|conto o carta/.test(hay)) return findAccount('intesa')?.id || findAccount('conto corrente')?.id;
  return null;
}
function reparse(autodetect) {
  IMP.rows = IMP.xlsx || CSV.parse(IMP.text, $('#m-delim').value);
  // file coda di Comandi rapidi senza intestazione: "2026-12-01;-€4,50;Bar;Revolut Visa"
  const r0 = IMP.rows[0] || [];
  if (autodetect) IMP.headless = r0.length === 4 && !!CSV.parseDate(r0[0]) && CSV.parseAmount(r0[1]) != null;
  if (IMP.headless) {
    $('#m-header').value = 0;
    IMP.headers = ['data', 'importo', 'descrizione', 'conto'];
    IMP.data = IMP.rows;
  } else {
    let h = autodetect ? CSV.detectHeaderRow(IMP.rows) : Math.max(0, (+$('#m-header').value || 1) - 1);
    h = Math.min(h, Math.max(0, IMP.rows.length - 1));
    $('#m-header').value = h + 1;
    IMP.headers = IMP.rows[h] || [];
    IMP.data = IMP.rows.slice(h + 1);
  }
  const sig = CSV.signature(IMP.headers);
  IMP.profile = S.profiles.find(p => p.signature === sig && p.delimiter === impDelim()) || null;
  const opts = '<option value="-1">—</option>' + IMP.headers.map((x, i) => `<option value="${i}">${esc(x || `Colonna ${i + 1}`)}</option>`).join('');
  $$('.colsel').forEach(s => (s.innerHTML = opts));
  if (autodetect || IMP.profile) {
    const map = IMP.profile ? IMP.profile.map : CSV.guessMapping(IMP.headers, IMP.data);
    CSV.FIELDS.forEach(f => ($(`#m-${f}`).value = map[f] ?? -1));
    $('#m-mode').value = map.amount > -1 || map.debit < 0 ? 'single' : 'split';
    $('#m-invert').checked = !!IMP.profile?.invert;
    // il file coda creato da Comandi rapidi (data;importo;descrizione;conto) è sempre provvisorio
    $('#m-prov').checked = IMP.profile ? !!IMP.profile.provisional : sig === 'data|importo|descrizione|conto';
    $('#m-name').value = IMP.profile?.name || IMP.fileName.replace(/\.[^.]+$/, '');
    $('#m-acc').innerHTML = accOptions(IMP.profile?.accountId || guessTargetAccount() || curAcc() || S.accounts[0]?.id);
  }
  $('#imp-profile').textContent = IMP.profile ? `Profilo riconosciuto: "${IMP.profile.name}"` : 'Nuovo formato: controlla la mappatura proposta, verrà salvata per i prossimi import.';
  updatePreview();
}
function currentMap() {
  const m = Object.fromEntries(CSV.FIELDS.map(f => [f, +$(`#m-${f}`).value]));
  if ($('#m-mode').value === 'single') { m.debit = -1; m.credit = -1; } else m.amount = -1;
  return m;
}
function updatePreview() {
  const single = $('#m-mode').value === 'single';
  $$('[data-mode]').forEach(el => (el.hidden = (el.dataset.mode === 'single') !== single));
  const map = currentMap(), target = $('#m-acc').value, prov = $('#m-prov').checked;
  const { items, errors, skipped } = CSV.toTransactions(IMP.data, map, { invert: $('#m-invert').checked });
  IMP.skipped = skipped;
  items.forEach((t, i) => { t.idx = i; t.accountId = (t.accountName && findAccount(t.accountName)?.id) || target; });
  const byAcc = new Map(); items.forEach(t => byAcc.set(t.accountId, [...(byAcc.get(t.accountId) || []), t]));
  const out = [];
  for (const [acc, group] of byAcc) CSV.markDuplicates(group, S.transactions.filter(t => t.accountId === acc), { reconcile: !prov }).forEach(t => (out[t.idx] = t));
  IMP.preview = out.filter(Boolean).map(t => ({ ...t, include: !t.duplicate, categoryId: guessCategory(t.description, t.amount, t.categoryName) }));
  const nNew = IMP.preview.filter(t => !t.duplicate).length, nMatch = IMP.preview.filter(t => t.matchId).length;
  const nDup = IMP.preview.length - nNew - nMatch;
  const why = {}; skipped.forEach(s => (why[s.reason] = (why[s.reason] || 0) + 1));
  const head = `<p class="small"><b>${IMP.preview.length}</b> movimenti letti · <span class="badge">${nNew} nuovi</span> <span class="badge dup">${nDup} già presenti</span>`
    + (nMatch ? ` <span class="badge">${nMatch} confermano movimenti già registrati</span>` : '')
    + (errors.length ? ` · ${errors.length} righe ignorate (data o importo non validi)` : '')
    + Object.entries(why).map(([r, n]) => ` · ${n} saltati (${r})`).join('') + '</p>';
  const rows = IMP.preview.slice(0, 300).map((t, i) => {
    const m = t.matchId && S.transactions.find(x => x.id === t.matchId), c = catById(t.categoryId);
    const badge = m ? `<span class="badge" title="${esc(m.description)} del ${itDate(m.date)}">già registrato: ${esc(m.description).slice(0, 20)}</span>`
      : t.duplicate ? '<span class="badge dup">duplicato</span>' : '<span class="badge">nuovo</span>';
    return `<tr class="${t.duplicate ? 'dup' : ''}"><td><input type="checkbox" data-i="${i}" ${t.include ? 'checked' : ''} aria-label="Includi"></td>
    <td>${itDate(t.date)}</td><td>${esc(t.description).slice(0, 70)}</td><td class="num ${t.amount >= 0 ? 'pos' : 'neg'}">${fmt(t.amount)}</td>
    <td>${catIco(c, 22)}${esc(c?.name)}</td><td>${esc(accById(t.accountId)?.name)}</td><td>${badge}</td></tr>`;
  }).join('');
  $('#imp-preview').innerHTML = head + (IMP.preview.length ? `<div class="preview"><table><thead><tr><th></th><th>Data</th><th>Descrizione</th><th>Importo</th><th>Categoria</th><th>Conto</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
    + (IMP.preview.length > 300 ? `<p class="small muted">Anteprima limitata a 300 righe; verranno importate tutte quelle selezionate.</p>` : '')
    : '<p class="neg small">Nessun movimento valido: controlla separatore, riga di intestazione e colonne.</p>');
  updateImportButton();
}
function updateImportButton() { $('#imp-confirm').textContent = `Importa ${IMP.preview.filter(t => t.include).length} movimenti`; }
async function confirmImport() {
  const prov = $('#m-prov').checked, importId = uid(), now = Date.now();
  const sel = IMP.preview.filter(t => t.include);
  const txs = sel.map((t, i) => ({ id: uid(), accountId: t.accountId, date: t.date, amount: t.amount, description: t.description, categoryId: t.categoryId,
    note: '', source: prov ? 'auto' : 'csv', reconciled: prov ? false : undefined, keys: [t.key], importId, createdAt: now + i }));
  if (txs.length) { S.transactions.push(...txs); await save('transactions', txs); }
  const recon = IMP.preview.filter(t => t.matchId && !t.include).map(t => {
    const m = S.transactions.find(x => x.id === t.matchId); if (!m) return null;
    m.reconciled = true; m.keys = [...(m.keys || []), t.key]; m.bankDescription = t.description;
    if (m.source === 'auto') m.date = t.date;
    return m;
  }).filter(Boolean);
  await save('transactions', recon);
  const profile = { ...(IMP.profile || { id: uid() }), name: $('#m-name').value.trim() || 'Profilo', signature: CSV.signature(IMP.headers),
    delimiter: impDelim(), headerRow: +$('#m-header').value, map: currentMap(), invert: $('#m-invert').checked,
    provisional: prov, accountId: $('#m-acc').value, lastUsed: now };
  S.profiles = S.profiles.filter(p => p.id !== profile.id).concat(profile);
  await save('profiles', profile);
  toast(`Importati ${txs.length} movimenti${recon.length ? `, ${recon.length} confermati` : ''} (${IMP.preview.length - sel.length - recon.length} duplicati saltati)`, null, 5000);
  cancelImport();
  if (txs.length) { $('#list-month').value = txs.map(t => t.date).sort().pop().slice(0, 7); showTab('list'); }
}
function cancelImport() { $('#imp-step2').hidden = true; $('#imp-file').value = ''; IMP.preview = []; IMP.ba = null; }

/* ---------- Import dalle esportazioni Excel dell'app "Budget e finanze" (fogli Spese / Entrate / Bonifici) ---------- */
const BA_STYLE = { uscite: ['coffee', '#fb8c00'], gasolio: ['fuel', '#546e7a'], carburante: ['fuel', '#546e7a'], regali: ['gift', '#d81b60'], regalo: ['gift', '#d81b60'],
  mutuo: ['bank', '#5e35b1'], affitto: ['home', '#6d4c41'], internet: ['wifi', '#039be5'], telefono: ['phone', '#039be5'], vestiario: ['shirt', '#d81b60'],
  concerti: ['music', '#8e24aa'], gioia: ['star', '#c0a000'], prestito: ['coins', '#00897b'], animali: ['paw', '#6d4c41'], sport: ['dumbbell', '#1e88e5'],
  istruzione: ['school', '#3949ab'], welfare: ['gift', '#00897b'] };
function isBudgetAppExport(sheets) {
  return sheets.some(s => ['spese', 'entrate'].includes(CSV.norm(s.name)) && s.rows.some(r => CSV.norm(r[0]) === 'data e ora'));
}
function parseBudgetApp(sheets) {
  const out = [];
  for (const sh of sheets) {
    const n = CSV.norm(sh.name), hi = sh.rows.findIndex(r => CSV.norm(r[0]) === 'data e ora');
    if (hi < 0) continue;
    for (const r of sh.rows.slice(hi + 1)) {
      const date = CSV.parseDate(r[0]); if (!date) continue;
      if (n === 'bonifici') {
        const a = Math.abs(CSV.parseAmount(r[3]) || CSV.parseAmount(r[5]) || 0);
        if (a && r[1] && r[2]) out.push({ kind: 'transfer', date, amount: a, acc: r[1], acc2: r[2], desc: (r[7] || '').trim() });
      } else if (n === 'spese' || n === 'entrate') {
        const a = Math.abs(CSV.parseAmount(r[3]) || CSV.parseAmount(r[5]) || 0);
        if (a) out.push({ kind: n === 'spese' ? 'out' : 'in', date, amount: a, cat: (r[1] || 'Altro').trim(), acc: (r[2] || '').trim(), desc: (r[10] || '').trim() });
      }
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
function prepareBudgetApp(sheets, nFiles) {
  const items = parseBudgetApp(sheets);
  const catMap = {}, accMap = {};
  for (const it of items) {
    if (it.kind !== 'transfer') {
      const k = `${it.kind}|${it.cat}`;
      if (!(k in catMap)) {
        const same = S.categories.find(c => c.kind === it.kind && CSV.norm(c.name) === CSV.norm(it.cat));
        const altro = it.kind === 'in' && CSV.norm(it.cat) === 'altro' ? S.categories.find(c => c.name === 'Altre entrate') : null;
        catMap[k] = (same || altro)?.id || 'new';
      }
    }
    for (const a of [it.acc, it.acc2]) if (a && !(a in accMap)) accMap[a] = findAccount(a)?.id || 'new';
  }
  IMP.ba = { items, catMap, accMap, nFiles };
  $('#imp-generic').hidden = true; $('#imp-ba').hidden = false; $('#imp-step2').hidden = false;
  renderBudgetApp();
  $('#imp-step2').scrollIntoView({ behavior: 'smooth' });
}
const baKey = it => CSV.dedupKey({ date: it.date, amount: it.kind === 'in' ? it.amount : -it.amount, description: it.desc || it.cat || 'trasferimento' });
function baDuplicates() {
  const { items, accMap } = IMP.ba;
  const have = new Map();
  S.transactions.forEach(t => (t.keys || []).forEach(k => have.set(`${t.accountId}#${k}`, (have.get(`${t.accountId}#${k}`) || 0) + 1)));
  const seen = new Map();
  return items.map(it => {
    const acc = accMap[it.acc]; if (!acc || acc === 'new') return false;
    const k = `${acc}#${baKey(it)}`, n = (seen.get(k) || 0) + 1; seen.set(k, n);
    return n <= (have.get(k) || 0);
  });
}
function renderBudgetApp() {
  const { items, catMap, accMap, nFiles } = IMP.ba;
  const dup = baDuplicates(), nDup = dup.filter(Boolean).length;
  const count = k => items.filter(i => i.kind === k).length;
  const dates = items.map(i => i.date);
  const catRows = Object.keys(catMap).sort().map(k => {
    const [kind, name] = k.split('|'), n = items.filter(i => i.kind === kind && i.cat === name).length;
    const opts = `<option value="new"${catMap[k] === 'new' ? ' selected' : ''}>➕ Crea "${esc(name)}"</option>`
      + S.categories.filter(c => c.kind === kind).map(c => `<option value="${c.id}"${catMap[k] === c.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
    const st = BA_STYLE[CSV.norm(name)] || ['tag', '#757575'];
    const c = catMap[k] !== 'new' ? catById(catMap[k]) : { icon: st[0], color: st[1] };
    return `<li>${catIco(c, 30)}<span class="grow">${esc(name)} <span class="small muted">· ${kind === 'out' ? 'spesa' : 'entrata'} · ${n}</span></span>
      <select data-bacat="${esc(k)}" aria-label="Categoria per ${esc(name)}">${opts}</select></li>`;
  }).join('');
  const accRows = Object.keys(accMap).sort().map(a => {
    const opts = `<option value="new"${accMap[a] === 'new' ? ' selected' : ''}>➕ Crea "${esc(a)}"</option>`
      + S.accounts.map(x => `<option value="${x.id}"${accMap[a] === x.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
    return `<li>${accIco(accMap[a] !== 'new' ? accById(accMap[a]) : null, 30)}<span class="grow">${esc(a)}</span><select data-baacc="${esc(a)}" aria-label="Conto per ${esc(a)}">${opts}</select></li>`;
  }).join('');
  $('#imp-ba').innerHTML = `<h2>Import da "Budget e finanze"</h2>
    <p class="small">${nFiles} file · <b>${count('out')}</b> spese · <b>${count('in')}</b> entrate · <b>${count('transfer')}</b> trasferimenti
      · dal ${itDate(dates[0] || today())} al ${itDate(dates[dates.length - 1] || today())}${nDup ? ` · <span class="badge dup">${nDup} già importati, verranno saltati</span>` : ''}</p>
    <h3>Conti</h3><ul class="plain">${accRows}</ul>
    <h3>Categorie</h3><p class="small muted">Di default tengo le tue categorie: quelle che non esistono vengono create. Puoi anche farle confluire in una categoria esistente.</p>
    <ul class="plain">${catRows}</ul>`;
  $('#imp-confirm').textContent = `Importa ${items.length - nDup} movimenti`;
}
async function confirmBudgetApp() {
  const ba = IMP.ba; if (!ba) return;
  // crea conti e categorie mancanti
  for (const [name, v] of Object.entries(ba.accMap)) if (v === 'new') {
    const st = BA_STYLE[CSV.norm(name).split(' ')[0]] || [/contant/i.test(name) ? 'cash' : 'wallet', COLORS[(S.accounts.length * 5) % COLORS.length]];
    const a = { id: uid(), name, icon: st[0], color: st[1], order: S.accounts.length, balanceRef: null };
    S.accounts.push(a); await save('accounts', a); ba.accMap[name] = a.id;
  }
  for (const [k, v] of Object.entries(ba.catMap)) if (v === 'new') {
    const [kind, name] = k.split('|');
    const st = BA_STYLE[CSV.norm(name)] || ['tag', COLORS[(S.categories.length * 3) % COLORS.length]];
    const c = { id: uid(), name, icon: st[0], color: st[1], kind, order: S.categories.length };
    S.categories.push(c); await save('categories', c); ba.catMap[k] = c.id;
  }
  const dup = baDuplicates(), importId = uid(), now = Date.now(), txs = [];
  ba.items.forEach((it, i) => {
    if (dup[i]) return;
    const key = baKey(it), base = { date: it.date, note: '', source: 'manual', importId, createdAt: now + i };
    if (it.kind === 'transfer') {
      const tid = uid(), desc = it.desc || `Trasferimento ${it.acc} → ${it.acc2}`;
      txs.push({ ...base, id: uid(), accountId: ba.accMap[it.acc], amount: -it.amount, description: desc, categoryId: transferCat()?.id, transferId: tid, keys: [key] });
      txs.push({ ...base, id: uid(), accountId: ba.accMap[it.acc2], amount: it.amount, description: desc, categoryId: transferCat()?.id, transferId: tid, keys: [] });
    } else {
      txs.push({ ...base, id: uid(), accountId: ba.accMap[it.acc] || S.accounts[0].id, amount: it.kind === 'in' ? it.amount : -it.amount,
        description: it.desc || it.cat, categoryId: ba.catMap[`${it.kind}|${it.cat}`], keys: [key] });
    }
  });
  S.transactions.push(...txs); await save('transactions', txs);
  toast(`Importati ${txs.length} movimenti dallo storico`, null, 5000);
  cancelImport(); renderAccFilter();
  UI.period = 'year'; UI.anchor = ba.items.length ? ba.items[ba.items.length - 1].date : today(); showTab('home');
}

/* ---------- Aggiunta rapida da URL (automazione notifiche) ---------- */
// #/nuovo?auto=1&conto=<nome conto>&testo=<testo notifica>   oppure   &importo=-12,50&descrizione=Bar
async function handleHash() {
  const h = location.hash;
  if (!/^#\/?nuovo/.test(h)) return;
  const p = new URLSearchParams(h.split('?')[1] || '');
  history.replaceState(null, '', location.pathname + location.search);
  let amount = null, description = p.get('descrizione') || '';
  const parsed = p.get('testo') ? CSV.parseNotification(p.get('testo')) : null;
  if (p.get('importo')) amount = CSV.parseAmount(p.get('importo'));
  else if (parsed) amount = parsed.amount;
  if (!description && parsed) description = parsed.description;
  if (amount != null) {
    const tipo = (p.get('tipo') || '').toLowerCase();
    if (tipo.startsWith('entr')) amount = Math.abs(amount);
    else if (tipo.startsWith('usc') || tipo.startsWith('spes')) amount = -Math.abs(amount);
    else if (p.get('importo') && !p.get('importo').trim().startsWith('+')) amount = -Math.abs(amount);
  }
  const acc = findAccount(p.get('conto'))?.id || ls.get('autoAcc') || S.accounts[0].id;
  const date = CSV.parseDate(p.get('data')) || today();
  const cat = (p.get('categoria') && S.categories.find(c => CSV.norm(c.name) === CSV.norm(p.get('categoria')))?.id) || guessCategory(description, amount || -1);
  if (p.get('auto') === '1' && amount) {
    const dup = S.transactions.find(t => t.source === 'auto' && t.accountId === acc && t.amount === amount
      && CSV.norm(t.description) === CSV.norm(description) && Date.now() - (t.createdAt || 0) < 3 * 60000);
    if (dup) { toast('Movimento già registrato poco fa'); return; }
    const t = { id: uid(), accountId: acc, date, amount, description, categoryId: cat, note: '', source: 'auto', reconciled: false, keys: [], createdAt: Date.now() };
    S.transactions.push(t); await save('transactions', t);
    UI.anchor = date; $('#list-month').value = date.slice(0, 7); showTab('list');
    toast(`Registrato ${fmt(amount)} · ${description || '—'} (${accById(acc).name})`, { label: 'Modifica', fn: () => editTx(t.id) });
    return;
  }
  openAdd(amount > 0 ? 'in' : 'out');
  if (amount) $('#f-amount').value = centsToInput(amount);
  $('#f-desc').value = description; $('#f-date').value = date; $('#f-acc').value = acc; setCat(cat); renderAccChips(); renderDateChips();
}
function autoUrl() {
  const a = accById($('#auto-acc').value);
  return `${location.origin}${location.pathname}#/nuovo?auto=1&conto=${encodeURIComponent(a?.name || '')}&testo=[testo]`;
}

/* ---------- Cifratura backup (AES-GCM + PBKDF2, WebCrypto) ---------- */
const b64 = u8 => btoa(String.fromCharCode(...u8));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
function b64big(u8) { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); }
async function deriveKey(pass, salt, iter) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encrypt(obj, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12)), iter = 310000;
  const key = await deriveKey(pass, salt, iter);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj))));
  return { app: 'finanze', enc: 'AES-GCM-256/PBKDF2-SHA256', iter, salt: b64(salt), iv: b64(iv), data: b64big(ct) };
}
async function decrypt(file, pass) {
  const key = await deriveKey(pass, unb64(file.salt), file.iter);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(file.iv) }, key, unb64(file.data));
  return JSON.parse(new TextDecoder().decode(pt));
}
function askPassword(title, text, confirmTwice) {
  $('#pw-title').textContent = title; $('#pw-text').textContent = text;
  $('#pw-1').value = $('#pw-2').value = ''; $('#pw-2-wrap').hidden = !confirmTwice; $('#pw-err').hidden = true;
  const err = m => { $('#pw-err').textContent = m; $('#pw-err').hidden = false; return false; };
  const validate = () => {
    if (!$('#pw-1').value) return err('Inserisci la frase segreta');
    if (confirmTwice && $('#pw-1').value !== $('#pw-2').value) return err('Le due frasi non coincidono');
    if (confirmTwice && $('#pw-1').value.length < 8) return err('Usa almeno 8 caratteri');
    return true;
  };
  return runDialog($('#pw-dialog'), v => (v === 'ok' ? $('#pw-1').value : null), () => $('#pw-1').focus(), validate);
}

/* ---------- Backup e sincronizzazione ---------- */
function download(name, content, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([content], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function snapshot() {
  const data = {}; [...SYNC_STORES, 'deleted'].forEach(s => (data[s] = S[s]));
  return { app: 'finanze', version: 3, exportedAt: new Date().toISOString(), data };
}
async function exportBackup() {
  if (!crypto.subtle) { toast('La cifratura richiede HTTPS o localhost'); return; }
  const pass = await askPassword('Esporta backup cifrato', 'Scegli una frase segreta: servirà per aprire il file sull\'altro dispositivo. Se la dimentichi il backup non è recuperabile.', true);
  if (!pass) return;
  download(`finanze-${today()}.json`, JSON.stringify(await encrypt(snapshot(), pass)), 'application/json');
  ls.set('lastBackup', new Date().toISOString()); renderBackupStatus();
}
async function readBackup(f) {
  let d;
  try { d = JSON.parse(await f.text()); } catch { throw new Error('File non valido'); }
  if (d.app !== 'finanze') throw new Error('Non è un backup di questa app');
  if (d.enc) {
    const pass = await askPassword('Apri backup', 'Inserisci la frase segreta usata per esportarlo.', false);
    if (!pass) return null;
    try { d = await decrypt(d, pass); } catch { throw new Error('Frase segreta errata o file danneggiato'); }
  }
  if (!d.data) d = { ...d, data: Object.fromEntries(SYNC_STORES.map(s => [s, d[s] || []])) };
  d.data.deleted = d.data.deleted || [];
  return d;
}
async function mergeBackup(f) {
  try {
    const d = await readBackup(f); if (!d) return;
    let added = 0, updated = 0, removed = 0;
    const tombs = new Map(S.deleted.map(t => [t.id, t]));
    d.data.deleted.forEach(t => { const cur = tombs.get(t.id); if (!cur || cur.at < t.at) tombs.set(t.id, t); });
    for (const s of SYNC_STORES) {
      const local = new Map(S[s].map(x => [x.id, x])), toPut = [];
      for (const item of d.data[s] || []) {
        const tomb = tombs.get(`${s}:${item.id}`);
        if (tomb && tomb.at >= (item.updatedAt || 0)) continue;
        const cur = local.get(item.id);
        if (!cur) { toPut.push(item); added++; } else if ((item.updatedAt || 0) > (cur.updatedAt || 0)) { toPut.push(item); updated++; }
      }
      if (toPut.length) await DB.put(s, toPut);
      const toDel = [...local.values()].filter(x => { const t = tombs.get(`${s}:${x.id}`); return t && t.at >= (x.updatedAt || 0); }).map(x => x.id);
      if (toDel.length) { await DB.del(s, toDel); removed += toDel.length; }
    }
    await DB.put('deleted', [...tombs.values()]);
    await load(); ls.set('lastSync', new Date().toISOString());
    toast(`Unione completata: ${added} nuovi, ${updated} aggiornati, ${removed} eliminati`, null, 6000);
    rerender(); renderBackupStatus();
  } catch (err) { toast(err.message, null, 5000); }
}
async function restoreBackup(f) {
  try {
    const d = await readBackup(f); if (!d) return;
    if (!confirm(`Sostituire TUTTI i dati di questo dispositivo con il backup del ${d.exportedAt?.slice(0, 10)} (${d.data.transactions.length} movimenti)?`)) return;
    for (const s of DB.STORES) { await DB.clear(s); if (d.data[s]?.length) await DB.put(s, d.data[s]); }
    await load(); toast('Backup ripristinato'); rerender();
  } catch (err) { toast(err.message, null, 5000); }
}
function exportCSV() {
  const q = s => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const lines = ['Data;Conto;Descrizione;Importo;Categoria;Note'].concat(S.transactions.slice().sort((a, b) => a.date.localeCompare(b.date))
    .map(t => [itDate(t.date), q(accById(t.accountId)?.name), q(t.description), (t.amount / 100).toFixed(2).replace('.', ','), q(catById(t.categoryId)?.name), q(t.note)].join(';')));
  download(`movimenti-${today()}.csv`, '﻿' + lines.join('\r\n'), 'text/csv');
}
function renderBackupStatus() {
  const f = v => (v ? new Date(v).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }) : 'mai');
  $('#bk-status').textContent = `Ultimo backup esportato: ${f(ls.get('lastBackup'))} · ultima unione: ${f(ls.get('lastSync'))}`;
}
async function wipe() {
  if (!confirm('Cancellare TUTTI i movimenti, conti, categorie, regole e profili da questo dispositivo? Non è reversibile: esporta prima un backup.')) return;
  for (const s of DB.STORES) await DB.clear(s);
  await load(); toast('Dati cancellati'); rerender();
}

/* ---------- Impostazioni ---------- */
function renderSettings() {
  $('#acc-list').innerHTML = S.accounts.map(a => {
    const n = S.transactions.filter(t => t.accountId === a.id).length;
    const ref = a.balanceRef ? ` · saldo ${fmt(a.balanceRef.amount)} al ${itDate(a.balanceRef.date)}` : '';
    return `<li data-id="${a.id}">${accIco(a, 36)}<span class="grow">${esc(a.name)} <b>${fmt(balanceOf(a.id))}</b><br><span class="small muted">${n} movimenti${ref}</span></span>
      <button class="icon" data-act="bal-acc" aria-label="Imposta saldo ${esc(a.name)}" title="Imposta saldo">${glyph('scale')}</button>
      <button class="icon" data-act="edit-acc" aria-label="Modifica ${esc(a.name)}" title="Modifica">${glyph('edit')}</button></li>`;
  }).join('');
  for (const k of ['out', 'in', 'transfer']) {
    $(`#cat-grid-${k}`).innerHTML = S.categories.filter(c => c.kind === k).map(c =>
      `<button type="button" class="icon-tile" data-edit-cat="${c.id}">${catIco(c, 44)}<span>${esc(c.name)}</span></button>`).join('')
      + (k !== 'transfer' ? `<button type="button" class="icon-tile add" data-new-cat="${k}">${ico('plus', 'transparent', 44)}<span>Nuova</span></button>` : '');
  }
  $('#rule-cat').innerHTML = catOptions();
  $('#rule-list').innerHTML = S.rules.slice().sort((a, b) => a.keyword.localeCompare(b.keyword)).map(r => `<li data-id="${r.id}">${catIco(catById(r.categoryId), 28)}
    <span class="grow">"${esc(r.keyword)}" → ${esc(catById(r.categoryId)?.name || '?')}</span>
    <button class="icon" data-act="del-rule" aria-label="Elimina regola">${glyph('trash')}</button></li>`).join('') || '<li class="muted small">Nessuna regola</li>';
  $('#prof-list').innerHTML = S.profiles.map(p => `<li data-id="${p.id}"><span class="grow">${esc(p.name)} <span class="small muted">· ${p.delimiter === 'xlsx' ? 'Excel' : 'CSV'} → ${esc(accById(p.accountId)?.name || '?')}${p.provisional ? ' · provvisori' : ''}</span></span>
    <button class="icon" data-act="del-prof" aria-label="Elimina profilo">${glyph('trash')}</button></li>`).join('') || '<li class="muted small">Nessun profilo: verrà creato al primo import.</li>';
  const aa = ls.get('autoAcc') || S.accounts[1]?.id || S.accounts[0]?.id;
  $('#auto-acc').innerHTML = accOptions(aa); $('#auto-url').value = autoUrl();
  renderBackupStatus();
}
async function settingsClick(e) {
  const ec = e.target.closest('[data-edit-cat]'); if (ec) { await editCategory(ec.dataset.editCat); renderSettings(); return; }
  const nc = e.target.closest('[data-new-cat]'); if (nc) { await editCategory(null, nc.dataset.newCat); renderSettings(); return; }
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const id = b.closest('li').dataset.id, act = b.dataset.act;
  if (act === 'del-rule') await remove('rules', id);
  else if (act === 'del-prof') await remove('profiles', id);
  else if (act === 'edit-acc') return editAccount(id);
  else if (act === 'bal-acc') {
    const a = accById(id);
    const v = prompt(`Saldo reale di "${a.name}" (es. 1.234,56)`, ((a.balanceRef?.amount ?? balanceOf(id)) / 100).toFixed(2).replace('.', ','));
    if (v == null) return;
    const cents = CSV.parseAmount(v); if (cents == null) return toast('Importo non valido');
    const d = CSV.parseDate(prompt('Alla data (gg/mm/aaaa), includendo i movimenti di quel giorno', itDate(today())) || '');
    if (!d) return toast('Data non valida');
    a.balanceRef = { date: d, amount: cents }; await save('accounts', a);
  }
  renderAccFilter(); renderSettings();
}

/* ---------- Avvio ---------- */
function bind() {
  const navIcons = { home: ['chart', 'Home'], list: ['list', 'Movimenti'], imp: ['download', 'Importa'], set: ['sliders', 'Impostazioni'] };
  $$('.tabbar button').forEach(b => { const [g, l] = navIcons[b.dataset.tab]; b.innerHTML = `${glyph(g)}<span>${l}</span>`; b.addEventListener('click', () => showTab(b.dataset.tab)); });
  $('#fab').innerHTML = glyph('plus');
  $('#fab').addEventListener('click', () => openAdd(UI.mode === 'in' ? 'in' : 'out'));
  $('#p-prev').innerHTML = glyph('chevL'); $('#p-next').innerHTML = glyph('chevR');
  $('#p-prev').addEventListener('click', () => shiftPeriod(-1));
  $('#p-next').addEventListener('click', () => shiftPeriod(1));
  $$('.periods button').forEach(b => b.addEventListener('click', () => { UI.period = b.dataset.p; UI.openCat = null; ls.set('period', UI.period); renderHome(); }));
  $('#hero-tabs').addEventListener('click', e => { const b = e.target.closest('[data-mode]'); if (b) { UI.mode = b.dataset.mode; UI.openCat = null; renderHome(); } });
  const toggleCat = id => { UI.openCat = UI.openCat === id ? null : id; renderHome(); };
  $('#cat-sum').addEventListener('click', e => { const t = e.target.closest('[data-tx]'); if (t) return editTx(t.dataset.tx); const r = e.target.closest('.cat-row'); if (r) toggleCat(r.dataset.cat); });
  $('#cat-sum').addEventListener('keydown', e => { const r = e.target.closest('.cat-row'); if (r && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleCat(r.dataset.cat); } });
  $('#donut').addEventListener('click', e => { const s = e.target.closest('[data-cat]'); if (s) toggleCat(s.dataset.cat); });
  $('#sum-trend').addEventListener('click', e => { const m = e.target.closest('.m'); if (m) { UI.period = 'month'; UI.anchor = m.dataset.m + '-01'; renderHome(); } });
  $('#acc-filter').addEventListener('change', () => { ls.set('accFilter', curAcc()); rerender(); });
  $('#acc-cards').addEventListener('click', e => { const c = e.target.closest('.acc-card'); if (c) { $('#acc-filter').value = c.dataset.acc; ls.set('accFilter', c.dataset.acc); renderList(); } });
  ['#list-month', '#list-cat', '#list-q'].forEach(s => $(s).addEventListener('input', renderList));
  $('#tx-list').addEventListener('click', e => { const li = e.target.closest('.tx'); if (li) editTx(li.dataset.id); });
  $('#tx-list').addEventListener('keydown', e => { const li = e.target.closest('.tx'); if (li && e.key === 'Enter') editTx(li.dataset.id); });
  // modulo
  $('#tx-form').addEventListener('submit', saveForm);
  $$('input[name=kind]').forEach(r => r.addEventListener('change', () => { $('#f-cat').value = ''; applyKindUI(); renderCatGrid(); }));
  $('#f-cat-grid').addEventListener('click', async e => {
    const n = e.target.closest('[data-new]'); if (n) { const id = await editCategory(null, n.dataset.new); if (id) setCat(id); return; }
    const b = e.target.closest('[data-cat]'); if (b) setCat(b.dataset.cat);
  });
  $('#f-acc-chips').addEventListener('click', e => { const b = e.target.closest('[data-acc]'); if (b) { $('#f-acc').value = b.dataset.acc; renderAccChips(); } });
  $('#f-acc2-chips').addEventListener('click', e => { const b = e.target.closest('[data-acc]'); if (b) { $('#f-acc2').value = b.dataset.acc; renderAccChips(); } });
  $('#f-date-chips').addEventListener('click', e => { const b = e.target.closest('[data-d]'); if (b) { $('#f-date').value = addDays(today(), +b.dataset.d); renderDateChips(); } });
  $('#f-date').addEventListener('change', renderDateChips);
  $('#f-desc').addEventListener('change', () => {
    if ($('#f-id').value) return;
    const d = $('#f-desc').value; if (!d) return;
    const last = S.transactions.filter(t => CSV.norm(t.description) === CSV.norm(d)).sort((a, b) => b.date.localeCompare(a.date))[0];
    const id = (!$('#f-cat').value && (last?.categoryId || ruleCategory(d))) || null;
    if (id && catById(id)?.kind === formKind()) setCat(id);
    if (last && !$('#f-amount').value) $('#f-amount').value = centsToInput(last.amount);
  });
  $('#f-cancel').addEventListener('click', () => { $('#f-id').value = ''; showTab('list'); });
  $('#f-delete').addEventListener('click', async () => {
    const id = $('#f-id').value; if (!id) return;
    $('#f-id').value = ''; await deleteTx(id); showTab('list');
  });
  // import
  $('#imp-file').addEventListener('change', e => onFiles(e.target.files));
  $('#imp-ba').addEventListener('change', e => {
    const s = e.target; if (!IMP.ba) return;
    if (s.dataset.bacat) IMP.ba.catMap[s.dataset.bacat] = s.value;
    if (s.dataset.baacc) IMP.ba.accMap[s.dataset.baacc] = s.value;
    renderBudgetApp();
  });
  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', e => onFiles(e.dataTransfer.files));
  $('#m-delim').addEventListener('change', () => reparse(true));
  $('#m-header').addEventListener('change', () => { IMP.headless = +$('#m-header').value === 0; reparse(false); });
  ['#m-mode', '#m-invert', '#m-prov', '#m-acc', ...CSV.FIELDS.map(f => `#m-${f}`)].forEach(s => $(s).addEventListener('change', updatePreview));
  $('#imp-preview').addEventListener('change', e => { const i = e.target.dataset.i; if (i != null) { IMP.preview[i].include = e.target.checked; updateImportButton(); } });
  $('#imp-confirm').addEventListener('click', () => (IMP.ba ? confirmBudgetApp() : confirmImport()));
  $('#imp-cancel').addEventListener('click', cancelImport);
  // impostazioni
  $('#tab-set').addEventListener('click', settingsClick);
  $('#acc-new').addEventListener('click', () => editAccount(null));
  $('#rule-form').addEventListener('submit', async e => {
    e.preventDefault();
    const r = { id: uid(), keyword: $('#rule-kw').value.trim().toLowerCase(), categoryId: $('#rule-cat').value };
    if (!r.keyword) return;
    S.rules.push(r); await save('rules', r); $('#rule-kw').value = ''; renderSettings(); toast('Regola aggiunta');
  });
  $('#rule-apply').addEventListener('click', async () => {
    const fb = new Set(S.categories.filter(c => c.name === 'Altro' || c.name === 'Altre entrate').map(c => c.id));
    const changed = S.transactions.filter(t => fb.has(t.categoryId)).filter(t => { const c = ruleCategory(t.description); if (c && c !== t.categoryId) { t.categoryId = c; return true; } return false; });
    await save('transactions', changed);
    toast(`${changed.length} movimenti ricategorizzati`); renderSettings();
  });
  $('#auto-acc').addEventListener('change', () => { ls.set('autoAcc', $('#auto-acc').value); $('#auto-url').value = autoUrl(); });
  $('#auto-url').addEventListener('focus', e => e.target.select());
  $('#auto-test').addEventListener('click', () => {
    location.hash = `#/nuovo?auto=1&conto=${encodeURIComponent(accById($('#auto-acc').value).name)}&testo=${encodeURIComponent('Hai pagato 4,50 € presso BAR CENTRALE con carta *1234')}`;
  });
  $('#bk-export').addEventListener('click', exportBackup);
  $('#bk-csv').addEventListener('click', exportCSV);
  $('#bk-merge').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; f && mergeBackup(f); });
  $('#bk-import').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; f && restoreBackup(f); });
  $('#bk-wipe').addEventListener('click', wipe);
  window.addEventListener('hashchange', handleHash);
}

(async function init() {
  try {
    await DB.open(); await load();
  } catch (err) {
    document.body.insertAdjacentHTML('afterbegin', `<p class="card neg">Impossibile aprire l'archivio locale (${esc(err?.message || err)}). Il browser potrebbe essere in modalità privata.</p>`);
    return;
  }
  UI.anchor = today(); UI.period = ls.get('period') || 'month';
  $('#list-month').value = thisMonth();
  bind(); showTab('home');
  await handleHash();
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  if (location.protocol.startsWith('http') && 'serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
