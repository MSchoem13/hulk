import * as E from './engine.js';
import { github } from './github.js';
const { fmt } = E, $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const nice = (s, o = { weekday: 'short', day: 'numeric', month: 'short' }) => new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });
const num = v => { const t = String(v).trim().replace(',', '.'); return t === '' || !Number.isFinite(+t) || +t < 0 ? null : +t; };
const known = v => v !== null && v !== undefined;
const DAYNAMES = E.DAYS.map(d => d[0]), OFF = Object.fromEntries(E.DAYS);

/* ---------- Storage: this device first, then the shared database ----------
   Nothing logged is ever deleted because another copy lacks it. Copies are merged set by set. */
const KEY = 'hulk.v1';
let D = { plan: null, gaps: null, sessions: {}, checkins: {}, nutrition: null, gear: null, events: null, shop: null, food: {}, dirty: {}, draft: {}, ui: null };
try { D = { ...D, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch {}
let db = null, sync = 'Connecting…', localOk = true, saveT, flushing = false, retry = 2000, ended = false;
let downloads = null;
const COLLS = ['sessions', 'checkins', 'food'], SINGLES = ['plan', 'gaps', 'nutrition', 'gear', 'events', 'shop'];
const heard = {}; // collections whose stored copy has been read: nothing is uploaded before that
function saveLocal() { clearTimeout(saveT); saveT = null; if (D.plan) D.ui = { tab: UI.tab, week: UI.week, day: UI.day, open: UI.open, active: UI.active, restEnd: UI.restEnd, rang: UI.rang, on: today() }; try { localStorage.setItem(KEY, JSON.stringify(D)); localOk = true; } catch { localOk = false; } }
const saveSoon = () => { saveT ??= setTimeout(saveLocal, 250); };
addEventListener('pagehide', saveLocal);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { saveLocal(); if (HOME && Object.keys(D.dirty).length) flush(); return; }
  retry = 2000; flush(); drawRest();
  if (UI.on !== today()) { UI.on = today(); UI.foodDate = null; if (UI.tab === 'food') soft(); if (!D.sessions[sid()]?.sets.length || D.sessions[sid()].done) { goToday(); soft(); } }
});
/* Home Screen version: no Claude around the page, so the shared copy lives in a private GitHub repository. */
const HOME = 'home' in document.documentElement.dataset, KEYNAME = 'hulk.key', DATA_REPO = 'hulk-data';
const owner = () => location.hostname.split('.')[0];
let gh = null, ghState = '', others = {}; // others: parts of the stored file this version doesn't know, kept as they are
const allPaths = () => [...SINGLES.filter(k => D[k]).map(k => `settings/${k}`), ...COLLS.flatMap(c => Object.keys(D[c]).map(id => `${c}/${id}`))];
const copyAll = () => Object.fromEntries([...SINGLES, ...COLLS].filter(k => D[k]).map(k => [k, D[k]]));
async function ghSync() {
  if (!gh || flushing) return;
  flushing = true; clearTimeout(put.t);
  try {
    for (let go = 0; go < 4; go++) {
      const far = await gh.read(); let changed = false;
      if (far === null) { if (D.plan) for (const p of allPaths()) D.dirty[p] ??= 1; }
      else if (far) {
        if (!far.plan?.blocks || !far.sessions) throw Object.assign(new Error(), { kind: 'damaged' });
        const seen = new Set(), take = (p, v) => { if (v) { seen.add(p); changed = absorb(p, v) || changed; } };
        for (const k of SINGLES) take(`settings/${k}`, far[k]);
        others = Object.fromEntries(Object.entries(far).filter(([k]) => ![...SINGLES, ...COLLS].includes(k)));
        for (const c of COLLS) for (const [id, v] of Object.entries(far[c] ?? {})) take(`${c}/${id}`, v);
        for (const p of allPaths()) if (!seen.has(p)) D.dirty[p] ??= 1;
      }
      const more = D.plan ? await gh.handover() : null, bring = (p, v) => { if (v && absorb(p, v, false)) { D.dirty[p] = (D.dirty[p] ?? 0) + 1; changed = true; } };
      if (more) { bring('settings/nutrition', more.nutrition); bring('settings/gear', more.gear); bring('settings/events', more.events); bring('settings/shop', more.shop); for (const c of ['food', 'checkins']) for (const [id, v] of Object.entries(more[c] ?? {})) bring(`${c}/${id}`, v); }
      if (changed) { saveLocal(); soft(); }
      const sent = { ...D.dirty };
      if (!Object.keys(sent).length || !D.plan) break;
      if (await gh.write({ ...others, app: 'hulk', ...copyAll() }, `Update ${Object.keys(sent).slice(0, 3).join(', ')}`)) { for (const p of Object.keys(sent)) if (D.dirty[p] === sent[p]) delete D.dirty[p]; break; }
    }
    ghState = 'ok'; retry = 2000;
  } catch (e) { ghState = e.kind ?? 'offline'; retry = Math.min(retry * 2, 120000); }
  flushing = false; saveLocal(); setSync(); clearTimeout(put.t);
  if (Object.keys(D.dirty).length && ghState !== 'key' && ghState !== 'access') put.t = setTimeout(flush, ghState === 'ok' ? 4000 : retry);
}
const GH_WHY = { key: 'GitHub didn’t accept that key. It may have expired.', access: `That key can’t reach a repository called ${DATA_REPO}. Check it has Contents access, read and write.`, damaged: 'The copy on GitHub can’t be read, so nothing was changed.', offline: 'No connection to GitHub right now.', busy: 'GitHub asked to wait a little. It will retry by itself.' };
const keyBox = () => `<section class="card"><h3>${gh ? 'GitHub backup' : 'Connect your training log'}</h3><p class="why" style="margin:4px 0 12px">${gh ? (ghState === 'ok' ? `Backing up to your private ${DATA_REPO} repository.` : esc(GH_WHY[ghState] ?? 'Connecting…')) : `Paste the GitHub key for your private ${DATA_REPO} repository. It stays on this phone.`}</p>
  <label>${gh ? 'Replace the key' : 'GitHub key'}<input type="password" id="ghkey" autocomplete="off" autocapitalize="off" spellcheck="false"></label><div class="chips">${btn('ghconnect', 'Connect', { class: 'go' })}</div><p class="ask" id="ghmsg" role="status" style="margin-top:8px"></p></section>`;
const setup = () => `${!navigator.standalone && /iPhone|iPad/.test(navigator.userAgent) ? '<section class="card"><h3>Add it to your Home Screen first</h3><p class="why" style="margin-top:4px">Tap Share, then Add to Home Screen, and open it from the new icon. The icon keeps its own copy of your log, so connect it there.</p></section>' : ''}${keyBox()}<section class="card">${restoreBox()}</section>`;
const read = path => { const [c, id] = path.split('/'); return c === 'settings' ? D[id] : D[c][id]; };
const write = (path, v) => { const [c, id] = path.split('/'); if (c === 'settings') D[id] = v; else D[c][id] = v; };
function dirty(path) { D.dirty[path] = (D.dirty[path] ?? 0) + 1; clearTimeout(put.t); put.t = setTimeout(flush, gh ? 4000 : 500); }
function put(path) { const doc = read(path); doc.at = Math.max(Date.now(), (doc.at ?? 0) + 1); dirty(path); saveLocal(); setSync(); }
async function flush() {
  if (HOME) return ghSync();
  if (!db || flushing) return;
  flushing = true; let failed = false;
  for (const path of Object.keys(D.dirty)) {
    const v = D.dirty[path], doc = read(path);
    if (!heard[path.split('/')[0]]) continue;
    try {
      if (doc) await Promise.race([db.doc(path).set(JSON.parse(JSON.stringify(doc))), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 15000))]);
      if (D.dirty[path] === v) delete D.dirty[path];
    } catch { failed = true; }
  }
  flushing = false; retry = failed ? Math.min(retry * 2, 60000) : 2000; saveLocal(); setSync();
  if (Object.keys(D.dirty).length) { clearTimeout(put.t); put.t = setTimeout(flush, retry); }
}
addEventListener('online', () => { retry = 2000; flush(); });
function setSync() {
  const n = Object.keys(D.dirty).length;
  sync = HOME ? (!localOk ? 'Not saving: this browser is blocking storage' : !gh ? 'Saved on this phone only' : ghState === 'key' || ghState === 'access' ? 'Saved on this phone. Check your GitHub key in Export' : n ? 'Saved on this phone, waiting to back up' : ghState === 'ok' ? 'Saved and backed up' : 'Saved on this phone')
    : !db ? (!localOk ? 'Not saving: this browser is blocking storage' : ended ? 'Saved on this phone. Reopen the app to sync' : 'Saved on this phone only for now')
    : n ? (localOk ? 'Saved on this phone, waiting to sync' : 'Not synced yet, so keep this page open') : 'Saved';
  const el = $('#syncnow'); if (el) el.textContent = sync;
}
/** Bring in another copy of a document. Returns true if anything on screen may change. */
function absorb(path, theirs, toUpload = true) {
  const mine = read(path), c = path.split('/')[0];
  const byItem = c === 'food' || path === 'settings/nutrition' || path === 'settings/events' || path === 'settings/shop';
  if (!theirs || (c === 'sessions' && !Array.isArray(theirs.sets)) || (byItem && typeof theirs.items !== 'object')) return false;
  const out = !mine ? theirs : byItem ? E.mergeFood(theirs, mine) : c === 'sessions' ? (D.dirty[path] ? E.mergeSession(mine, theirs) : E.mergeSession(theirs, mine)) : D.dirty[path] ? E.newer(mine, theirs) : E.newer(theirs, mine);
  const text = E.stable(out), changed = !mine || text !== E.stable(mine);
  if (changed) write(path, structuredClone(out));
  if (toUpload && text !== E.stable(theirs) && !D.dirty[path]) dirty(path);
  return changed;
}
function receive(coll) {
  return snap => {
    let changed = false; const seen = new Set();
    for (const d of snap.docs) if (coll !== 'settings' || SINGLES.includes(d.id)) { seen.add(d.id); changed = absorb(`${coll}/${d.id}`, d.data(), !snap.metadata.fromCache) || changed; }
    if (!snap.metadata.fromCache) {
      heard[coll] = true;
      if (coll !== 'settings') for (const id of Object.keys(D[coll])) if (!seen.has(id) && !D.dirty[`${coll}/${id}`]) dirty(`${coll}/${id}`);
      if (Object.keys(D.dirty).length) { clearTimeout(put.t); put.t = setTimeout(flush, 500); }
    }
    saveSoon(); setSync(); if (changed) soft();
  };
}
/* The same app open in a second tab on this device. */
addEventListener('storage', e => {
  if (e.key !== KEY || !e.newValue) return;
  try {
    const o = JSON.parse(e.newValue); let changed = false;
    for (const k of ['plan', 'nutrition', 'gear', 'events', 'shop']) if (o[k]) changed = absorb(`settings/${k}`, o[k], false) || changed;
    for (const c of COLLS) for (const id of Object.keys(o[c] ?? {})) changed = absorb(`${c}/${id}`, o[c][id], false) || changed;
    for (const k of Object.keys(o.dirty ?? {})) if (!D.dirty[k]) dirty(k);
    if (changed) soft();
  } catch {}
});
const listen = c => db?.collection(c).onSnapshot(receive(c), err => {
  if (err?.code === 'revoked') { db = null; ended = true; setSync(); } else setTimeout(() => listen(c), 30000);
});
/* A new version installs itself in the background. It is used straight away if nothing is being done here, else when the app is next opened or the Update button is tapped. Everything logged is on the phone before the page reloads. */
let updateReady = false, touched = false;
const quiet = () => !typing() && !Object.keys(UI.form).length;
function useUpdate() { saveLocal(); if (localOk) location.reload(); }
function keepUpdated() {
  const sw = navigator.serviceWorker; if (!sw) return;
  let had = !!sw.controller; addEventListener('pointerdown', () => { touched = true; }, { once: true, capture: true });
  sw.addEventListener('controllerchange', () => { if (!had) { had = true; return; } updateReady = true; if (!touched && quiet()) useUpdate(); else drawUpdate(); });
  sw.register('sw.js', { updateViaCache: 'none' }).then(reg => { document.addEventListener('visibilitychange', () => { if (document.hidden) return; if (updateReady && quiet()) useUpdate(); else reg.update().catch(() => {}); }); }).catch(() => {});
}
function drawUpdate() { const el = $('#update'); if (el) { el.hidden = !updateReady; el.innerHTML = updateReady ? `<span>A new version is ready</span>${btn('update', 'Update')}` : ''; } }
function connectHome() {
  document.body.insertAdjacentHTML('beforeend', '<div id="update" role="status" hidden></div>'); drawUpdate();
  let token = null; try { token = localStorage.getItem(KEYNAME); } catch {}
  if (token) gh = github({ token, owner: owner(), repo: DATA_REPO });
  downloads = { async save({ filename, data }) {
    const f = new File([data], filename, { type: filename.endsWith('json') ? 'application/json' : 'text/plain' });
    if (navigator.canShare?.({ files: [f] })) return navigator.share({ files: [f] });
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } };
  navigator.storage?.persist?.().catch(() => {});
  keepUpdated();
  if (!D.plan) $('#main').innerHTML = gh ? '<p class="empty">Fetching your training log…</p>' : setup();
  setSync();
  if (gh) ghSync().then(() => { if (!D.plan) $('#main').innerHTML = `<p class="ask" style="margin:20px 8px">${esc(GH_WHY[ghState] ?? 'There is no training log in that repository yet.')}</p>${setup()}`; });
  setInterval(() => { if (!document.hidden && ghState !== 'key' && ghState !== 'access') flush(); }, 120000);
}
async function connect() {
  if (HOME) return connectHome();
  const slow = setTimeout(() => { setSync(); if (!D.plan) $('#main').innerHTML = '<p class="empty">Your training log can’t be reached yet. Check your signal and it will load by itself.</p>'; }, 10000);
  try { db = await (window.claude?.use('db') ?? null); } catch { db = null; }
  setSync();
  if (!db) { clearTimeout(slow); if (!D.plan) $('#main').innerHTML = '<p class="empty">Your training log isn’t available here. Open this page signed in to the account that owns it, or load a backup in the box below.</p>' + restoreBox(); return; }
  for (const c of ['settings', ...COLLS]) listen(c);
}

/* ---------- State helpers ---------- */
const UI = { tab: 'train', week: null, day: null, lift: 'bench_press', volWeek: null, foodDate: null, month: null, calDay: null, tplBlock: null, tplDay: 'Push', scope: 'this', ciDate: null, form: {}, on: null };
const ex = id => D.plan.exercises[id] ?? { id, name: id, muscles: [], inc: 2.5, load: 'machine', tier: 'accessory' };
const weeks = () => E.weeksOf(D.plan), weekOf = id => weeks().find(w => w.id === id);
const sid = () => `${UI.week}-${UI.day}`;
function goToday() {
  const t = E.toDay(today()), ws = weeks();
  for (const w of ws) for (const [d, o] of E.DAYS) if (E.toDay(w.start) + o >= t) { UI.week = w.id; UI.day = d; return; }
  UI.week = ws.at(-1).id; UI.day = 'Lower';
}
function session() {
  return D.sessions[sid()] ??= { id: sid(), week: UI.week, day: UI.day, date: today(), done: false, sets: [] };
}
const saveSession = s => put(`sessions/${s.id}`), savePlan = () => put('settings/plan');
const find = (s, e, role, n) => s?.sets.find(x => x.ex === e && x.role === role && x.n === n);
const now = () => Date.now();
const field = (id, stored) => UI.form[id] ?? stored ?? '';
const draftOf = k => D.draft[`${sid()}|${k}`] ?? {};
const kg = v => known(v) ? fmt(v) : '';
const loadText = (e, w) => !known(w) ? 'your choice' : ex(e).load === 'bodyweight' ? (w ? `+${fmt(w)} kg` : 'bodyweight') : ex(e).load === 'bodyweight_plus' ? (w ? `+${fmt(w)} kg` : 'bodyweight') : ex(e).load === 'dumbbell_each' ? `${fmt(w)}s` : `${fmt(w)} kg`;
const repText = i => `${i.lo === i.hi ? i.lo : `${i.lo} to ${i.hi}`}${i.unit === 'm' ? ' m' : ''}`;
const setText = s => `${kg(s.w) || '?'}×${s.reps}${s.unit === 'm' ? 'm' : ''}${known(s.rir) ? ` [${s.rir}]` : ''}`;
const btn = (a, text, o = {}) => `<button data-a="${a}"${Object.entries(o).map(([k, v]) => v === undefined ? '' : ` ${k}="${esc(v)}"`).join('')}>${text}</button>`;
const ICONS = { left: 'M14.5 5l-7 7 7 7', right: 'M9.5 5l7 7-7 7', check: 'M5.5 12.5l4.3 4.3L18.5 7.5', dots: 'M5 12h.01M12 12h.01M19 12h.01',
  train: 'M2.5 12h2M19.5 12h2M8 12h8M6.2 7.5v9M17.8 7.5v9M4.5 9.5v5M19.5 9.5v5M8 6v12M16 6v12', progress: 'M4 19.5h16M6 16l4-5 3.5 3L19 6.5M19 6.5h-4M19 6.5v4',
  food: 'M7.5 3.5v17M4.5 3.5v4.5a3 3 0 006 0V3.5M17 20.5v-7M17 13.5h-2.8V8c0-2.6 1.2-4.2 2.8-4.5z',
  plan: 'M5.5 5.5h13a2 2 0 012 2v11a2 2 0 01-2 2h-13a2 2 0 01-2-2v-11a2 2 0 012-2zM3.5 10h17M8 3.5v3.5M16 3.5v3.5M8 14h3', body: 'M12 20s-7.5-4.6-7.5-10.2A4.1 4.1 0 0112 7.6a4.1 4.1 0 017.5 2.2C19.5 15.4 12 20 12 20z',
  export: 'M12 14.5V3.5M8 7l4-3.8L16 7M7.5 10.5H6a1.5 1.5 0 00-1.5 1.5v7A1.5 1.5 0 006 20.5h12a1.5 1.5 0 001.5-1.5v-7a1.5 1.5 0 00-1.5-1.5h-1.5' };
const icon = n => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"${n === 'dots' ? ' style="stroke-width:3.4"' : ''}><path d="${ICONS[n]}"/></svg>`;
const opts = (list, cur) => list.map(([v, t]) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(t)}</option>`).join('');
const exOpts = (cur, ok = () => true) => opts(Object.values(D.plan.exercises).filter(e => ok(e.id)).map(e => [e.id, e.name]).sort((a, b) => a[1].localeCompare(b[1])), cur);

/* ---------- Train ---------- */
function view() {
  const built = E.buildSession(D.plan, D.sessions, UI.week, UI.day), own = D.sessions[sid()];
  let items = built.items;
  if (own) {
    const g = E.groups(own).filter(x => x.role !== 'warmup' && x.role !== 'test');
    const extra = g.filter(x => !items.some(i => i.ex === x.ex && i.role === x.role)).map(x => ({ ex: x.ex, planned: x.ex, role: x.role, key: `log:${x.key}`, sets: x.sets.length,
      lo: Math.min(...x.sets.map(s => s.reps)), hi: Math.max(...x.sets.map(s => s.reps)), unit: x.sets[0].unit, logged: true,
      target: { action: 'log', weight: Math.max(...x.sets.map(s => s.w ?? 0)) || null, reason: '' } }));
    if (own.done) items = items.filter(i => own.sets.some(s => s.ex === i.ex && s.role === i.role)).map(i => ({ ...i, sets: Math.max(...own.sets.filter(s => s.ex === i.ex && s.role === i.role).map(s => s.n)) }));
    items = [...items, ...extra];
    if (!built.items.length) items = g.map(x => extra.find(e => e.key === `log:${x.key}`));
    if (own.done) items = [...E.groups(own).filter(x => x.role === 'warmup' && !own.sets.some(s => s.ex === x.ex && s.role !== 'warmup')).map(x => ({ ex: x.ex, role: 'warmonly', key: `warm:${x.key}` })), ...items];
  }
  return { ...built, items, own };
}
const askChips = (t, key) => !t.ask ? '' : t.ask.kind === 'fast'
  ? `<div class="chips">${btn('ansFast', 'It moved fast', { 'data-k': key, 'data-v': 1 })}${btn('ansFast', 'It ground', { 'data-k': key, 'data-v': 0 })}</div>`
  : `<div class="chips" role="group" aria-label="Reps left on the blank sets last time">${[0, 1, 2, 3, 4, 5].map(n => btn('ansRir', n === 5 ? '5+' : n, { 'data-k': key, 'data-v': n })).join('')}</div>`;
const reason = (t, key) => !t.reason ? '' : `<p class="${t.action === 'ask' ? 'ask' : 'why'}">${esc(t.reason)}${t.ask?.kind === 'rir' ? '. How many were left?' : ''}</p>${askChips(t, key)}`;

function defaults(i, n, own) {
  const d = draftOf(`${i.key}|${n}`), prevSet = find(own, i.ex, i.role, n - 1), last = i.prev?.sets.find(s => s.n === n) ?? i.prev?.sets.at(-1);
  const w = d.w !== undefined ? d.w : kg(prevSet ? prevSet.w : i.target.weight);
  const same = last && last.w === i.target.weight && last.reps >= i.lo && last.reps <= i.hi;
  return { w, reps: d.reps !== undefined ? d.reps : same ? last.reps : i.lo, last };
}
const bestText = r => r.kind === 'weight' ? `Heaviest yet, up from ${loadText(r.ex, r.was)}` : r.kind === 'max' ? `Best estimated max yet: ${Math.round(r.now)} kg, up from ${Math.round(r.was)}` : `Most reps yet at ${loadText(r.ex, r.set.w)}, up from ${r.was}`;
/** One line per exercise and kind: the last best of a session replaces the ones it beat on the way. */
const bestList = rs => [...new Map(rs.map(r => [`${r.id}|${r.ex}|${r.kind}`, r])).values()];
const bestRow = r => `<div class="next"><span>${esc(ex(r.ex).name)}<br><span class="why">${esc(bestText(r))}</span></span><b>${esc(setText(r.set))}</b></div>`;
const gear = () => ({ bar: 20, plates: E.PLATES, bars: {}, ...D.gear }), barOf = e => gear().bars[e] ?? gear().bar;
function setGear(o) { D.gear = { ...gear(), ...o }; put('settings/gear'); }
function platesText(e, w) {
  if (ex(e).load !== 'barbell' || !known(w)) return '';
  const l = E.plateLoad(w, barOf(e), gear().plates); if (!l) return `Lighter than the ${fmt(barOf(e))} kg bar`;
  const each = [...new Set(l.side)].map(p => { const n = l.side.filter(x => x === p).length; return `${n > 1 ? `${n}×` : ''}${fmt(p)}`; }).join(' + ');
  return `${l.side.length ? `${each} a side` : 'Just the bar'}${l.exact ? '' : `, which makes ${fmt(l.total)} kg. Your plates can’t make ${fmt(w)}`}`;
}
const nextSet = (i, own) => { const n = i.sets + (own?.extra?.[i.key] ?? 0); for (let x = 1; x <= n; x++) if (!find(own, i.ex, i.role, x)) return x; return null; };
/** The set that gets the one-tap buttons: the next one in the exercise being done, else in the next unfinished exercise. */
function upNext(items, own) {
  if (own?.done || UI.open || !(own?.sets.length || (E.toDay(today()) - E.toDay(weekOf(UI.week).start)) >= 0 && (E.toDay(today()) - E.toDay(weekOf(UI.week).start)) < 7)) return null;
  const can = i => !i.logged && i.unit !== 'm' && i.role !== 'test' && i.role !== 'warmonly' && nextSet(i, own), at = items.findIndex(i => i.key === UI.active);
  const i = [...items.slice(Math.max(0, at)), ...items.slice(0, Math.max(0, at))].find(can); return i ? `${i.key}|${nextSet(i, own)}` : null;
}
function setRow(i, n, own) {
  const s = find(own, i.ex, i.role, n), d = defaults(i, n, own), id = `${i.key}|${n}`, a = { 'data-k': i.key, 'data-n': n };
  const w = s ? kg(s.w) : d.w, reps = s ? s.reps : d.reps;
  let q = '';
  if (s && UI.open === id) q = `<div class="q"><p>Reps left on set ${n}?</p><div class="chips">${[0, 1, 2, 3, 4, 5].map(v => btn('rir', v === 5 ? '5+' : v, { ...a, 'data-v': v, 'aria-pressed': s.rir === v })).join('')}</div></div>`;
  else if (s && i.role === 'top' && s.reps === 1 && known(s.rir) && view.type === 'peak') q = `<div class="q"><p>Did the bar move fast?</p><div class="chips">${btn('fast', 'Yes, fast', { ...a, 'data-v': 1, 'aria-pressed': s.fast === true })}${btn('fast', 'No, it ground', { ...a, 'data-v': 0, 'aria-pressed': s.fast === false })}</div></div>`;
  else if (!s && view.next === id) q = `<div class="q quick"><p>Set ${n}: tap your reps left to log it</p><div class="chips">${[0, 1, 2, 3, 4, 5].map(v => btn('quick', v === 5 ? '5+' : v, { ...a, 'data-v': v, 'aria-label': `Log set ${n} with ${v === 5 ? '5 or more' : v} reps left` })).join('')}</div></div>`;
  const rec = s && view.best?.get(s); if (rec) q = `<p class="best">${esc(bestText(rec))}</p>${q}`;
  const pw = num(w), before = n > 1 ? num((find(own, i.ex, i.role, n - 1) ? kg(find(own, i.ex, i.role, n - 1).w) : defaults(i, n - 1, own).w)) : null, load = own?.done || i.logged || (n > 1 && pw === before) ? '' : platesText(i.ex, pw);
  if (ex(i.ex).load === 'barbell' && !own?.done && !i.logged) q = `<p class="plates" id="pl|${esc(id)}"${load ? '' : ' hidden'}>${esc(load)}</p>${q}`;
  return `<div class="set${s ? ' on' : ''}"><div><b>${n}</b><small>${d.last && i.prev?.sets.some(x => x.n === n) ? esc(setText(d.last)) : ''}</small></div>
    <input id="w|${esc(id)}" data-i="w" data-k="${esc(i.key)}" data-n="${n}" inputmode="decimal" autocomplete="off" aria-label="Set ${n} weight in kg" value="${esc(w)}">
    <input id="r|${esc(id)}" data-i="reps" data-k="${esc(i.key)}" data-n="${n}" inputmode="numeric" autocomplete="off" aria-label="Set ${n} ${i.unit === 'm' ? 'metres' : 'reps'}" value="${esc(reps)}">
    ${btn('left', s && known(s.rir) ? (s.rir >= 5 ? (s.rir === 5 ? '5+' : s.rir) : s.rir) : '–', { ...a, class: 'left', id: `l|${id}`, 'aria-label': `Set ${n} reps left`, disabled: s ? undefined : '' })}
    ${btn('tick', icon('check'), { ...a, class: now() - (UI.ticked?.[id] ?? 0) < 250 ? 'tick pop' : 'tick', id: `t|${id}`, 'aria-label': `Log set ${n}`, 'aria-pressed': !!s })}${q}</div>`;
}
function warmups(i, own) {
  const list = ss => ss.map(s => `${kg(s.w) || '?'}×${s.reps}${known(s.rir) ? ` [${s.rir}]` : ''}`).join(', ');
  const warm = (s, e) => (s?.sets ?? []).filter(x => x.ex === e && x.role === 'warmup').sort((a, b) => a.n - b.n);
  if (own?.done) { const w = i.role === 'backoff' && own.sets.some(s => s.ex === i.ex && s.role === 'top') ? [] : warm(own, i.ex); return w.length ? `<p class="mute" style="margin-top:10px">Warm-up: ${esc(list(w))}</p>` : ''; }
  if (!i.warm?.length) return '';
  const last = warm(D.sessions[i.prev?.id], i.ex);
  return `<p class="mute" style="margin-top:10px">Warm-up</p><div class="chips">${i.warm.map(([w, r], x) => btn('warm', `${fmt(w)}×${r}`, { 'data-k': i.key, 'data-n': x + 1, 'aria-pressed': !!find(own, i.ex, 'warmup', x + 1) })).join('')}</div>${(() => { const x = own?.sets.some(s => s.ex === i.ex && s.role !== 'warmup') ? -1 : i.warm.findIndex((_, x) => !find(own, i.ex, 'warmup', x + 1)), t = x < 0 ? '' : platesText(i.ex, i.warm[x][0]); return t ? `<p class="plates">${fmt(i.warm[x][0])} kg: ${esc(t.charAt(0).toLowerCase() + t.slice(1))}</p>` : ''; })()}${last.length ? `<p class="mute" style="margin-top:6px">Last time: ${esc(list(last))}</p>` : ''}`;
}
function card(i, own) {
  const e = ex(i.ex), log = own?.sets.filter(s => s.ex === i.ex && s.role === i.role) ?? [];
  if (i.role === 'test') return testCard(i, own);
  if (i.role === 'warmonly') return `<section class="card"><h3>${esc(e.name)}</h3><p class="why">Only the warm-up was logged.</p>${warmups(i, own)}${[...new Set(own.sets.filter(s => s.ex === i.ex).map(s => s.note).filter(Boolean))].map(t => `<p class="mute">Note: ${esc(t)}</p>`).join('')}</section>`;
  const n = Math.max(i.sets + (own?.extra?.[i.key] ?? 0), ...log.map(s => s.n)), blank = log.some(s => !known(s.rir)) && i.unit !== 'm';
  const label = { top: i.hi === 1 ? 'Single' : 'Top set', backoff: 'Back-offs' }[i.role];
  const notes = [...new Set([...log, ...(own?.done && i.role !== 'backoff' ? own.sets.filter(s => s.ex === i.ex && s.role === 'warmup') : [])].map(s => s.note).filter(Boolean))];
  return `<section class="card"><div class="head2"><h3>${esc(e.name)}${label ? ` <span class="badge">${label}</span>` : ''}</h3>${i.logged || own?.done ? '' : btn('more', icon('dots'), { 'data-k': i.key, class: 'dots', 'aria-label': `Options for ${e.name}`, 'aria-expanded': UI.more === i.key })}</div>
    ${i.logged || own?.done ? '' : `<p class="tgt"><b>${esc(loadText(i.ex, i.target.weight))}</b><span>${i.sets} × ${repText(i)}${i.unit === 'm' ? '' : i.hi === 1 ? ' rep' : ' reps'}</span></p>`}
    ${i.role === 'top' && view.type === 'peak' && !own?.done ? '<p class="why">Aim for 1 left</p>' : ''}${own?.done ? '' : reason(i.target, i.key)}
    ${i.cut && !own?.done ? '<p class="ask">Sets cut 40% this week for fatigue. Keep the weight.</p>' : ''}${warmups(i, own)}
    <div class="set hd"><span>Last time</span><span>${e.load === 'dumbbell_each' ? 'kg each' : e.load.startsWith('bodyweight') ? '+ kg' : 'kg'}</span><span>${i.unit === 'm' ? 'metres' : 'reps'}</span><span>left</span><span></span></div>
    ${Array.from({ length: n }, (_, x) => setRow(i, x + 1, own)).join('')}
    ${blank && !UI.open?.startsWith(i.key + '|') ? '<p class="ask" style="margin-top:8px">Log reps left to unlock progression.</p>' : ''}
    ${notes.map(t => `<p class="mute" style="margin-top:8px">Note: ${esc(t)}</p>`).join('')}
    <div class="chips">${btn('copy', 'Copy last set', { 'data-k': i.key, disabled: log.length && log.length < n ? undefined : '' })}${btn('addset', 'Add a set', { 'data-k': i.key })}</div>
    ${i.logged || own?.done || UI.more !== i.key ? '' : `<div class="panel">
      <label>Swap for today<select data-c="swap" data-k="${esc(i.key)}">${exOpts(i.ex, x => x === i.ex || x === i.planned || !view.used.has(`${x}|${i.role}`))}</select></label>
      <label>Target weight this week (blank lets the rules decide)<input data-c="pin" data-k="${esc(i.key)}" inputmode="decimal" value="${i.target.action === 'plan' ? kg(i.target.weight) : ''}"></label>
      ${e.load === 'barbell' ? `<label>Bar weight in kg for this lift<input data-c="bar" data-k="${esc(i.ex)}" inputmode="decimal" value="${fmt(barOf(i.ex))}"></label>` : ''}
      <label>Note on this exercise<input data-c="note" data-k="${esc(i.key)}" value="${esc(own?.exNotes?.[i.key])}"></label></div>`}
    ${own?.exNotes?.[i.key] ? `<p class="mute">Note: ${esc(own.exNotes[i.key])}</p>` : ''}</section>`;
}
function testCard(i, own) {
  const res = [1, 2, 3, 4].map(n => find(own, i.ex, 'test', n));
  let shown = '';
  const rows = i.attempts.map((a, x) => {
    const s = res[x], st = E.attemptState(res, x), d = draftOf(`${i.key}|${x + 1}`), k = { 'data-k': i.key, 'data-n': x + 1 };
    const why = !st.open && !s && st.why && !shown ? (shown = `<p class="ask" style="grid-column:1/-1">${st.why}</p>`) : '';
    const q = s?.reps && x === 2 ? `<div class="q"><p>Did attempt 3 move fast?</p><div class="chips">${btn('fast', 'Yes, fast', { ...k, 'data-v': 1, 'aria-pressed': s.fast === true })}${btn('fast', 'No, it ground', { ...k, 'data-v': 0, 'aria-pressed': s.fast === false })}</div></div>` : '';
    return `<div class="set att${s ? ' on' : ''}">${why}<b>${x + 1}</b><input id="w|${esc(i.key)}|${x + 1}" data-i="w" ${`data-k="${esc(i.key)}" data-n="${x + 1}"`} inputmode="decimal" aria-label="Attempt ${x + 1} weight in kg" value="${esc(s ? kg(s.w) : d.w ?? kg(a))}">
      ${btn('made', 'Made', { ...k, 'aria-pressed': s?.reps === 1, disabled: s || st.open ? undefined : '' })}${btn('miss', 'Missed', { ...k, 'aria-pressed': s?.reps === 0, disabled: s || st.open ? undefined : '' })}${q}</div>`;
  }).join('');
  return `<section class="card"><h3>${esc(ex(i.ex).name)} test</h3><p class="tgt"><b>${fmt(i.attempts[2])} kg</b><span>goal on attempt 3</span></p><p class="why">Rest 3 to 5 minutes between attempts.</p>${warmups(i, own)}${rows}</section>`;
}
function trainHead() {
  const w = weekOf(UI.week), date = E.fromDay(E.toDay(w.start) + OFF[UI.day]), t = today();
  const { done, all } = view.prog, C = 2 * Math.PI * 34, part = all ? Math.min(1, done / all) : 0;
  return `<div class="bar"><div class="glass">${btn('week', icon('left'), { 'data-v': -1, 'aria-label': 'Previous week' })}${btn('week', icon('right'), { 'data-v': 1, 'aria-label': 'Next week' })}${btn('calendar', icon('plan'), { 'aria-label': 'Calendar' })}</div><div class="glass">${btn('today', 'Today')}${exportBtn()}</div></div>
    <div class="top"><div class="now"><div><p class="eyebrow">${esc(w.label)}, ${date === t ? 'today' : nice(date)}</p><h1>${UI.day}</h1><p id="syncnow">${sync}</p></div>
    ${all ? `<div class="ring" role="img" aria-label="${done} of ${all} sets done"><svg viewBox="0 0 76 76"><circle cx="38" cy="38" r="34"/>${part ? `<circle cx="38" cy="38" r="34" stroke-dasharray="${C * part} ${C}"/>` : ''}</svg><span>${done}/${all}</span></div>` : ''}</div>
    <div class="days">${E.DAYS.map(([d, o]) => btn('day', `${d}<small>${D.sessions[`${w.id}-${d}`]?.done ? '<span class="ok">✓</span> ' : ''}${nice(E.fromDay(E.toDay(w.start) + o), { day: 'numeric', month: 'short' })}</small>`, { 'data-v': d, 'aria-current': d === UI.day })).join('')}</div></div>`;
}
function train() {
  const v = view(), own = v.own; view.type = v.week.type; view.used = new Set(v.items.map(i => `${i.ex}|${i.role}`));
  const gated = v.items.filter(i => i.gate), has = i => own?.sets.some(s => s.ex === i.ex && s.role === i.role), items = own?.twinge && !own.done ? v.items.filter(i => !i.gate || has(i)) : v.items;
  const done = own?.sets.filter(s => s.role !== 'warmup').length ?? 0; view.prog = { done, all: own?.done ? done : Math.max(done, items.reduce((a, i) => a + i.sets + (own?.extra?.[i.key] ?? 0), 0)) };
  view.next = upNext(items, own); const bests = own?.sets.length ? E.records(D.plan, D.sessions).filter(r => r.id === sid()) : []; view.best = new Map(bests.map(r => [r.set, r]));
  let h = '';
  if (gated.length && !own?.done) h += `<section class="card"><h3>How’s your back?</h3><p class="why">${UI.day === 'Lower' ? 'Decide after the 60, 90 and 120 warm-ups.' : 'If anything twinges, skip the speed deadlift.'}</p>
    <div class="chips">${btn('back', 'Fine', { 'data-v': 0, 'aria-pressed': own?.twinge === false })}${btn('back', 'It twinged', { 'data-v': 1, 'aria-pressed': own?.twinge === true })}</div>
    ${own?.twinge ? `<p class="ask" style="margin-top:8px">Skipped today: ${esc([...new Set(gated.filter(i => !has(i)).map(i => ex(i.ex).name))].join(', '))}.</p>` : ''}</section>`;
  if (v.cut) h += '<p class="ask" style="margin:0 4px 12px">Two rough sessions in a row, so this week has 40% fewer sets at the same weights.</p>';
  const gaps = (D.gaps?.list ?? []).filter(g => g.week === UI.week && g.day === UI.day);
  h += items.map(i => card(i, own)).join('') || (gaps.length ? '' : '<p class="empty">Nothing planned or logged for this day.</p>');
  if (gaps.length) h += `<section class="card"><h3>Not in the log</h3>${gaps.map(g => `<p style="margin-top:6px">${esc(g.item)}: ${esc(g.text.charAt(0).toLowerCase() + g.text.slice(1))}</p>`).join('')}</section>`;
  if (own?.done) {
    if (bests.length) h += `<section class="card"><h3>New bests</h3>${bestList(bests).map(bestRow).join('')}</section>`;
    const shown = new Set(items.map(i => i.key)), lines = [own.date && `Trained ${nice(own.date)}`, own.twinge && 'Your back twinged, so the gated lifts were skipped', own.fatigue && 'Bar speed dropped or joints ached',
      ...Object.entries(own.exNotes ?? {}).filter(([k, t]) => t && !shown.has(k)).map(([k, t]) => `${ex(k.split('|')[0]).name}: ${t}`), own.notes].filter(Boolean);
    if (lines.length) h += `<section class="card"><h3>About this session</h3>${lines.map(t => `<p style="margin-top:6px;white-space:pre-line">${esc(t)}</p>`).join('')}</section>`;
    h += nextUp() + `<div class="chips">${btn('reopen', 'Reopen this session')}</div>`;
  } else if (items.length) h += `<section class="card"><h3>Finish up</h3>${own ? `<label style="margin-top:8px">Date trained<input type="date" data-c="sdate" id="sdate" value="${esc(own.date)}" max="${today()}"></label>` : ''}<label style="margin-top:8px">Session note<textarea data-c="notes" id="notes">${esc(own?.notes)}</textarea></label>
    <label class="row" style="margin:16px 0;flex-wrap:nowrap;font-size:16px"><span>Bar speed dropped or joints ached</span><input type="checkbox" id="fat" data-c="fatigue"${own?.fatigue ? ' checked' : ''}></label>
    ${btn('finish', 'Finish session', { class: 'go', style: 'width:100%', disabled: own?.sets.length ? undefined : '' })}</section>`;
  return h;
}
function nextUp() {
  const ws = weeks(), at = ws.findIndex(w => w.id === UI.week), w = ws[at + 1];
  if (!w || D.sessions[`${w.id}-${UI.day}`]?.done) return '';
  const b = E.buildSession(D.plan, D.sessions, w.id, UI.day);
  return `<section class="card"><h3>Next ${UI.day}: ${esc(w.label)}</h3><p class="why" style="margin-bottom:8px">${nice(E.fromDay(E.toDay(w.start) + OFF[UI.day]))}</p>${b.items.map(i => i.role === 'test'
    ? `<div class="next"><span>${esc(ex(i.ex).name)} attempts</span><b>${i.attempts.map(fmt).join(' / ')}</b></div>`
    : `<div class="next"><span>${esc(ex(i.ex).name)}${i.role === 'top' && i.hi === 1 ? ' single' : i.role === 'backoff' ? ' back-offs' : ''}</span><b>${i.sets}×${i.lo === i.hi ? i.lo : `${i.lo}-${i.hi}`} at ${esc(loadText(i.ex, i.target.weight))}</b>${reason(i.target, `${w.id}~${i.key}`)}</div>`).join('')}</section>`;
}

/* ---------- Progress ---------- */
const MAINS = ['bench_press', 'back_squat', 'overhead_press', 'deadlift'], SHORT = { bench_press: 'Bench', back_squat: 'Squat', overhead_press: 'OHP', deadlift: 'Deadlift' };
const charts = {};
function progress() {
  const l = UI.lift, tr = E.maxTrend(D.plan, D.sessions, l), cur = tr.at(-1), goal = D.plan.test[l][2];
  const ws = weeks().filter(w => Object.values(D.sessions).some(s => s.week === w.id && s.sets.length)), vw = weekOf(UI.volWeek) ?? ws.at(-1);
  const vol = vw ? Object.entries(E.volume(D.plan, D.sessions, vw.id)).sort((a, b) => b[1] - a[1]) : [], max = Math.max(1, ...vol.map(v => v[1])), rt = E.rirTrend(D.plan, D.sessions);
  charts.max = { pts: tr.map(p => ({ x: p.week, y: p.v, t: `${p.week.label}: ${Math.round(p.v)} kg, from ${setText(p.set)}` })), goal, unit: 'kg' };
  charts.rir = { pts: rt.filter(p => known(p.avg)).map(p => ({ x: p.week, y: p.avg, t: `${p.week.label}: ${p.avg.toFixed(1)} left on average, ${p.blank} sets blank` })), min: 0, unit: '' };
  const gap = cur ? goal - cur.v : null;
  const tw = weeks().find(w => w.type === 'test' && E.toDay(w.start) + 6 >= E.toDay(today())), away = tw && E.toDay(tw.start) - E.toDay(today()), recent = bestList(E.records(D.plan, D.sessions)).slice(-8).reverse();
  return `<section class="card"><h3>Road to test week</h3><p class="why">${!tw ? 'No test week ahead in your plan.' : away > 0 ? `Starts ${nice(tw.start, { day: 'numeric', month: 'long' })}, in ${away} ${away === 1 ? 'day' : 'days'}.` : 'This is test week.'}</p>
      ${MAINS.map(m => { const c = E.maxTrend(D.plan, D.sessions, m).at(-1), g = D.plan.test[m][2], left = c ? g - c.v : null; return `<div class="goalrow"><span>${esc(ex(m).name)}</span><b>${c ? Math.round(c.v) : '?'} <small>/ ${fmt(g)} kg</small></b><span class="barline"><i style="width:${c ? Math.min(100, c.v / g * 100) : 0}%"></i></span><p class="why">${!c ? 'Log a set with reps left to get an estimate.' : left > .5 ? `${Math.round(left) || 1} kg to go` : 'At your goal on paper'}</p></div>`; }).join('')}
      <p class="why" style="margin-top:12px">These are your latest estimated maxes, which run about 2 kg high on singles.</p></section>
    <section class="card"><h3>Latest bests</h3>${recent.map(r => bestRow(r).replace('<br>', `<br><span class="why">${esc(r.date ? nice(r.date, { day: 'numeric', month: 'short' }) : r.week.label)}. </span>`)).join('') || '<p class="why">They show up here as you beat your earlier sessions.</p>'}<p class="why" style="margin-top:8px">Sets with reps left blank can’t count towards an estimated max.</p></section>
    <h2>Each lift</h2><div class="pick">${MAINS.map(m => btn('lift', SHORT[m], { 'data-v': m, 'aria-pressed': m === l })).join('')}</div>
    <section class="card"><h3>${esc(ex(l).name)} estimated max</h3>${cur ? `<p class="big">${Math.round(cur.v)} kg</p><p class="why">${gap > 0.5 ? `${Math.round(gap)} kg short of your ${fmt(goal)} goal` : `At your ${fmt(goal)} goal on paper`}. Estimates run about 2 kg high on singles.</p>` : '<p class="why">Log a set with reps left to get an estimate.</p>'}
    <svg data-chart="max" role="img" aria-label="Estimated max by week"></svg><p class="tip" data-tip="max"></p>
    <details><summary>See the numbers</summary><table><tr><th>Week</th><th>Set</th><th>Estimate</th></tr>${tr.map(p => `<tr><td>${esc(p.week.label)}</td><td>${esc(setText(p.set))}</td><td>${Math.round(p.v)} kg</td></tr>`).join('')}</table></details></section>
    <h2>Test week plan</h2><section class="card">${MAINS.map(m => { const c = E.maxTrend(D.plan, D.sessions, m).at(-1), a = D.plan.test[m]; return `<div class="next"><span>${esc(ex(m).name)}</span><b>${a.map(fmt).join(' / ')}</b><p class="why">Latest estimate ${c ? `${Math.round(c.v)} kg` : 'not known yet'}. Attempt 3 is the goal.</p>
      <label style="grid-column:1/-1">Goal in kg, which resets all four attempts<input data-c="goal" data-k="${m}" inputmode="decimal" value="${fmt(a[2])}"></label></div>`; }).join('')}
      <p class="why" style="margin-top:8px">Reset these after your last peak week. If a last single ground, lower that goal and keep the old one for attempt 4.</p></section>
    <h2>Hard sets per muscle</h2><section class="card"><label>Week<select data-c="volWeek">${opts(ws.map(w => [w.id, w.label]), vw?.id)}</select></label>
      ${vol.map(([m, v]) => `<div class="meter"><span>${esc(m.replace('_', ' '))}</span><span><i style="width:${v / max * 100}%"></i></span><span>${fmt(v)}</span></div>`).join('') || '<p class="why">Nothing logged.</p>'}
      <p class="why" style="margin-top:10px">The main muscle counts as 1 set and helpers as a half. Warm-ups and sets with more than 4 left don’t count.</p></section>
    <h2>Reps left on main lifts</h2><section class="card"><p class="why">Weekly average. Lower means closer to your limit.</p><svg data-chart="rir" role="img" aria-label="Average reps left by week"></svg><p class="tip" data-tip="rir"></p>
      <details><summary>See the numbers</summary><table><tr><th>Week</th><th>Average left</th><th>Blank sets</th></tr>${rt.map(p => `<tr><td>${esc(p.week.label)}</td><td>${known(p.avg) ? p.avg.toFixed(1) : 'none'}</td><td>${p.blank}</td></tr>`).join('')}</table></details></section>`;
}
function draw(svg) {
  const c = charts[svg.dataset.chart], W = svg.clientWidth, H = 230; if (!c || !W) return;
  if (!c.pts.length) { svg.innerHTML = ''; return; }
  const ys = [...c.pts.map(p => p.y), ...(c.goal ? [c.goal] : [])], span = Math.max(...ys) - Math.min(...ys) || 1, lo = c.min ?? Math.floor((Math.min(...ys) - span * .15) / 5) * 5, hi = c.goal ? Math.ceil((Math.max(...ys) + span * .12) / 5) * 5 : Math.ceil(Math.max(...ys));
  const L = 34, Rr = 40, T = 22, B = 28, x0 = E.toDay(c.pts[0].x.start), x1 = E.toDay(c.pts.at(-1).x.start), X = p => L + (x1 === x0 ? .5 : (E.toDay(p.x.start) - x0) / (x1 - x0)) * (W - L - Rr), Y = v => T + (hi - v) / (hi - lo || 1) * (H - T - B);
  const ticks = [lo, (lo + hi) / 2, hi], end = c.pts.at(-1);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = ticks.map(t => `<line x1="${L}" x2="${W - Rr}" y1="${Y(t)}" y2="${Y(t)}" class="grid"/><text x="0" y="${Y(t) + 4}">${fmt(t)}</text>`).join('')
    + (c.goal ? `<line x1="${L}" x2="${W - Rr}" y1="${Y(c.goal)}" y2="${Y(c.goal)}" class="goal"/><text x="${L + 4}" y="${Y(c.goal) - 6}" class="lab">Goal ${fmt(c.goal)}</text>` : '')
    + `<polygon class="area" points="${X(c.pts[0])},${Y(lo)} ${c.pts.map(p => `${X(p)},${Y(p.y)}`).join(' ')} ${X(end)},${Y(lo)}"/><polyline class="trend" points="${c.pts.map(p => `${X(p)},${Y(p.y)}`).join(' ')}"/>`
    + c.pts.map(p => `<circle cx="${X(p)}" cy="${Y(p.y)}" r="5" class="pt"/>`).join('')
    + `<text class="lab" x="${X(end) + 9}" y="${Y(end.y) + 5}">${c.min === 0 ? end.y.toFixed(1) : Math.round(end.y)}</text><text x="${L}" y="${H - 6}">${nice(c.pts[0].x.start, { day: 'numeric', month: 'short' })}</text>${x1 > x0 ? `<text x="${W - Rr}" y="${H - 6}" text-anchor="end">${nice(end.x.start, { day: 'numeric', month: 'short' })}</text>` : ''}`;
  const tip = document.querySelector(`[data-tip="${svg.dataset.chart}"]`);
  tip.textContent = end.t;
  svg.onpointermove = svg.onpointerdown = e => { const x = e.clientX - svg.getBoundingClientRect().left; tip.textContent = c.pts.reduce((a, p) => Math.abs(X(p) - x) < Math.abs(X(a) - x) ? p : a).t; };
}
const ro = new ResizeObserver(es => es.forEach(e => draw(e.target)));

/* ---------- Plan ---------- */
const TYPES = [['volume', 'Volume'], ['intensity', 'Intensity'], ['deload', 'Deload'], ['peak', 'Peak'], ['test', 'Test week'], ['size', 'Size'], ['strength', 'Strength']];
const usedWeeks = b => Math.max(0, ...weeks().filter(w => w.block === b && Object.values(D.sessions).some(s => s.week === w.id && s.sets.length)).map(w => w.idx + 1));
const EV = () => E.eaten(D.events), monthOf = d => d.slice(0, 7), span = e => e.start === e.end ? nice(e.start, { day: 'numeric', month: 'short' }) : `${nice(e.start, { day: 'numeric', month: 'short' })} to ${nice(e.end, { day: 'numeric', month: 'short' })}`;
function calendarView() {
  const t = today(), sel = UI.calDay ?? t, month = UI.month ?? monthOf(sel), days = E.monthDays(month), map = E.calendar(D.plan, D.sessions, days[0], days.at(-1), t), ws = weeks(), evs = EV();
  const first = monthOf([ws[0].start, t].sort()[0]), last = monthOf([E.fromDay(E.toDay(ws.at(-1).start) + 6), t].sort()[1]);
  const WORD = { done: 'done', about: 'done that week, exact day not recorded', part: 'started', planned: 'planned', missed: 'nothing logged' };
  let h = ''; days.forEach((d, n) => {
    if (n % 7 === 0) { const w = ws.filter(w => w.start === d), end = E.fromDay(E.toDay(d) + 6), ev = evs.filter(e => e.start <= end && e.end >= d); h += `<p class="wk${w.some(x => x.type === 'test') ? ' test' : ''}"><span>${esc(w.map(x => x.label).join(', '))}</span><span class="trip">${esc(ev.map(e => e.name).join(', '))}</span></p>`; }
    const l = map.get(d) ?? [], e = evs.filter(e => e.start <= d && e.end >= d), out = monthOf(d) !== month;
    h += btn('calday', `<b>${+d.slice(8)}</b>${l.map(x => `<small class="${x.state}${x.week.type === 'test' ? ' test' : ''}">${x.day}</small>`).join('')}${e.length ? `<i class="${d === e[0].start || n % 7 === 0 ? 'a' : ''}${d === e[0].end || n % 7 === 6 ? ' z' : ''}"></i>` : ''}`, { 'data-v': d, class: `day ${l[0]?.state ?? ''}${out ? ' far' : ''}${d === t ? ' now' : ''}`, 'aria-pressed': d === sel, 'aria-label': [nice(d), ...l.map(x => `${x.day}, ${WORD[x.state]}`), ...e.map(x => x.name)].join(', ') });
  });
  const has = k => [...map.values()].flat().some(x => x.state === k);
  return `<section class="card cal"><div class="head2"><h3>${nice(`${month}-01`, { month: 'long', year: 'numeric' })}</h3><div class="nav">${btn('calmonth', icon('left'), { 'data-v': -1, 'aria-label': 'Previous month', disabled: month <= first ? '' : undefined })}${btn('caltoday', 'Today')}${btn('calmonth', icon('right'), { 'data-v': 1, 'aria-label': 'Next month', disabled: month >= last ? '' : undefined })}</div></div>
    <div class="month"><div class="dow" aria-hidden="true">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(x => `<span>${x}</span>`).join('')}</div>${h}</div>
    ${has('about') ? '<p class="why" style="margin-top:12px">Dashed days were done that week, but the exact day wasn’t recorded.</p>' : ''}</section>${dayCard(sel, evs)}`;
}
function dayCard(d, evs) {
  const list = E.calendar(D.plan, D.sessions, d, d, today()).get(d) ?? [], w = weeks().find(w => w.start <= d && E.fromDay(E.toDay(w.start) + 6) >= d), e = evs.filter(e => e.start <= d && e.end >= d), kcal = E.dayTotal(D.food[d]).kcal, c = D.checkins[d];
  const SAY = { done: 'Done', about: 'Done this week. The exact day wasn’t recorded.', part: 'Started, not finished', planned: d === today() ? 'Planned for today' : 'Planned', missed: 'Nothing logged' };
  const lines = x => { const own = D.sessions[x.id]; if (x.state === 'done' || x.state === 'about') { const g = E.groups(own).filter(g => g.role !== 'warmup'), m = g.filter(g => g.role !== 'accessory'); return (m.length ? m : g.slice(0, 3)).map(g => [ex(g.ex).name, g.sets.map(setText).slice(0, 2).join(', ') + (g.sets.length > 2 ? ` +${g.sets.length - 2}` : '')]); }
    const it = E.buildSession(D.plan, D.sessions, x.week.id, x.day).items, mains = it.filter(i => i.role !== 'accessory'), m = mains.length ? mains : it.slice(0, 4), more = it.length - m.length; return [...m.map(i => i.role === 'test' ? [`${ex(i.ex).name} test`, i.attempts.map(fmt).join(' / ')] : [ex(i.ex).name, `${i.sets}×${i.lo === i.hi ? i.lo : `${i.lo}-${i.hi}`} at ${loadText(i.ex, i.target.weight)}`]), ...(more ? [[mains.length ? `${more} ${more === 1 ? 'accessory' : 'accessories'}` : `${more} more`, '']] : [])]; };
  return `<section class="card"><p class="eyebrow">${esc(w?.label ?? 'Outside your plan')}</p><h3>${nice(d, { weekday: 'long', day: 'numeric', month: 'long' })}</h3>
    ${e.map(x => `<div class="next" style="margin-top:10px"><span><span class="trip">${esc(x.name)}</span><br><span class="why">${span(x)}</span></span>${btn('evdel', UI.sure === x.id ? 'Tap again to remove' : 'Remove', { 'data-k': x.id })}</div>`).join('')}
    ${list.map(x => `<div style="margin-top:12px"><div class="head2" style="align-items:center;margin-bottom:10px"><div><b style="font-weight:600">${x.day}</b><p class="why">${SAY[x.state]}</p></div>${btn('calopen', 'Open', { 'data-v': x.week.id, 'data-k': x.day, class: 'openit' })}</div>${lines(x).map(([a, b]) => `<div class="next"><span>${esc(a)}</span><b>${esc(b)}</b></div>`).join('')}</div>`).join('') || (e.length ? '' : `<p class="why" style="margin-top:6px">${w ? 'No training planned.' : ''}</p>`)}
    ${kcal ? `<div class="next"><span>Food</span><b>${whole(kcal)} kcal</b></div>` : ''}${c?.kg && !c.gone ? `<div class="next"><span>Bodyweight</span><b>${fmt(c.kg)} kg</b></div>` : ''}
    <div class="chips">${btn('evadd', UI.evForm ? 'Cancel' : 'Add a trip or event', { 'aria-expanded': !!UI.evForm })}</div>
    ${UI.evForm ? `<div class="panel"><label>Name<input id="ev-name" data-form autocomplete="off" value="${esc(field('ev-name'))}"></label><div class="two"><label>From<input type="date" id="ev-from" data-form value="${esc(field('ev-from', d))}"></label><label>To<input type="date" id="ev-to" data-form value="${esc(field('ev-to', d))}"></label></div><p class="ask" id="evmsg" role="status"></p>${btn('evsave', 'Save', { class: 'go' })}</div>` : ''}</section>`;
}
function planView() {
  const P = D.plan, withT = P.blocks.filter(b => P.templates[b.id]);
  const b = withT.find(x => x.id === UI.tplBlock) ?? withT.find(x => x.id === weekOf(UI.week)?.block.id) ?? withT[0]; UI.tplBlock = b?.id;
  const items = P.templates[b?.id]?.[UI.tplDay] ?? [], bl = [...P.blocks].sort((x, y) => x.start.localeCompare(y.start));
  return `${calendarView()}<h2>Blocks</h2><section class="card"><label class="row" style="flex-wrap:nowrap;font-size:16px;padding-bottom:14px"><span>Moving a block moves the later ones too</span><input type="checkbox" id="shift"${UI.shift === false ? '' : ' checked'} data-c="shift"></label>
    ${bl.map((x, n) => { const end = E.fromDay(E.toDay(x.start) + 7 * x.weeks - 1), nx = bl[n + 1], clash = nx && nx.start <= end; return `<details class="item"${UI.blk === x.id ? ' open' : ''} data-blk="${esc(x.id)}"><summary><span><b>${esc(x.name)}</b><br>${nice(x.start, { day: 'numeric', month: 'short', year: 'numeric' })} to ${nice(end, { day: 'numeric', month: 'short' })}${x.note ? `<br>${esc(x.note)}` : ''}${clash ? '<br><span class="ask">Overlaps the next block</span>' : ''}</span></summary>
      <div class="row"><label>Name<input data-c="bname" data-k="${esc(x.id)}" value="${esc(x.name)}"></label><label>Type<select data-c="btype" data-k="${esc(x.id)}"${usedWeeks(x) ? ' disabled' : ''}>${opts(TYPES, x.type)}</select></label></div>
      <div class="row"><label>Starts (Monday)<input type="date" data-c="bstart" data-k="${esc(x.id)}" value="${x.start}"></label><label>Weeks<input inputmode="numeric" data-c="bweeks" data-k="${esc(x.id)}" value="${x.weeks}"></label></div>
      <label>Note<input data-c="bnote" data-k="${esc(x.id)}" value="${esc(x.note)}"></label>${usedWeeks(x) ? '' : btn('bdel', UI.sure === x.id ? 'Tap again to remove' : 'Remove block', { 'data-k': x.id })}</details>`; }).join('')}
    <div style="margin-top:10px">${btn('badd', 'Add a block at the end')}</div></section>
    <h2>Sessions</h2><section class="card"><label>Block<select data-c="tplBlock">${opts(withT.map(x => [x.id, x.name]), b?.id)}</select></label>
      <div class="chips">${DAYNAMES.map(d => btn('tplDay', d, { 'data-v': d, 'aria-pressed': d === UI.tplDay })).join('')}</div>
      <p class="why" style="margin-top:10px">${b?.type === 'peak' ? 'Back-off sets run 3, 2, 1 across the peak weeks by themselves. ' : ''}Weights come from your results, so set them only on the session itself.</p>
      ${items.map((i, n) => i.role === 'test' ? `<div class="item">${esc(ex(i.ex).name)} test attempts</div>` : `<div class="item"><label>${{ top: 'Main lift, top set', backoff: 'Main lift, back-offs', support: 'Support lift', accessory: 'Accessory' }[i.role]}<select data-c="tex" data-n="${n}">${exOpts(i.ex)}</select></label>
        <div class="nums">${[['sets', 'Sets'], ['lo', i.unit === 'm' ? 'Metres from' : 'Reps from'], ['hi', 'to']].map(([f, t]) => `<label>${t}<input data-c="tnum" data-f="${f}" data-n="${n}" inputmode="numeric" value="${i[f]}"></label>`).join('')}</div>
        <div class="chips">${btn('tup', 'Move up', { 'data-n': n, disabled: n ? undefined : '' })}${btn('tdel', UI.sure === `t${n}` ? 'Tap again to remove' : 'Remove', { 'data-n': n })}</div></div>`).join('')}
      <label style="margin-top:12px">Add an exercise<select data-c="tadd"><option value="">Choose…</option>${exOpts()}</select></label></section>
    <h2>Bar and plates</h2><section class="card"><label>Bar weight in kg<input data-c="bar" inputmode="decimal" value="${fmt(gear().bar)}"></label>
      <p class="why" style="margin-top:12px">Plates your gym has, in kg</p><div class="chips">${[...new Set([25, 15, 2, 1, .5, ...E.PLATES, ...gear().plates])].sort((x, y) => y - x).map(p => btn('plate', fmt(p), { 'data-v': p, 'aria-pressed': gear().plates.includes(p) })).join('')}</div>
      <p class="why" style="margin-top:10px">If one lift uses a different bar, set that in the lift’s own options on Train.</p></section>
    <h2>New exercise</h2><section class="card"><div class="row"><label>Name<input id="nx-name" data-form value="${esc(field('nx-name'))}"></label><label>Main muscle<select id="nx-muscle">${opts([...new Set(Object.values(P.exercises).flatMap(e => e.muscles))].sort().map(m => [m, m.replace('_', ' ')]))}</select></label></div>
      <div class="row" style="margin:8px 0"><label>Load<select id="nx-load">${opts([['machine', 'Machine or cable'], ['barbell', 'Barbell'], ['dumbbell_each', 'Dumbbells, per hand'], ['bodyweight_plus', 'Bodyweight plus']])}</select></label><label>Smallest jump in kg<input id="nx-inc" data-form inputmode="decimal" value="${esc(field('nx-inc', 2.5))}"></label></div>${btn('nxadd', 'Add to library')}</section>`;
}

/* ---------- Food ---------- */
const whole = v => known(v) ? Math.round(v).toLocaleString('en-GB') : 'none set', exportBtn = () => btn('tab', icon('export'), { 'data-v': 'export', 'aria-label': 'Export and backup' });
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const nutrition = () => D.nutrition ??= { items: {} };
const targets = () => ({ kcal: D.plan.kcal, protein: D.plan.protein, since: D.plan.kcalAt, ...D.nutrition?.targets });
function setTargets(o) { const { at, ...t } = targets(); nutrition().targets = { ...t, ...o, at: now() }; put('settings/nutrition'); }
const meals = () => E.eaten(D.nutrition), foodDate = () => UI.foodDate ?? today(), eatenOn = d => E.eaten(D.food[d]);
function addFood(date, v, x = 0) { const f = D.food[date] ??= { date, items: {} }; f.items[newId()] = { ...v, made: now() + x, at: now() }; put(`food/${date}`); }
/* Ingredient amounts: shown as inputs, added up as they are typed. */
const PER = { g: 'g', ml: 'ml' }, unitText = p => PER[p.unit] ?? p.unit ?? '';
const partsBox = (parts, q = {}) => `<div class="parts">${Object.entries(parts).map(([k, p]) => `<label for="p-${esc(k)}">${esc(p.name)}</label><input id="p-${esc(k)}" data-form data-part="${esc(k)}" inputmode="decimal" autocomplete="off" value="${esc(field(`p-${k}`, fmt(q[k] ?? p.q)))}"><span>${esc(unitText(p))}</span>`).join('')}</div><p class="why" id="ptotal" role="status" style="margin-top:10px">${partsText(E.partsTotal(parts, { ...q, ...typedParts() }))}</p>`;
const partsText = t => `${whole(t.kcal)} kcal, ${fmt(t.protein)} g protein, ${fmt(t.carbs)} g carbs, ${fmt(t.fat)} g fat`;
const typedParts = () => Object.fromEntries(Object.entries(UI.form).filter(([k, v]) => k.startsWith('p-') && num(v) !== null).map(([k, v]) => [k.slice(2), num(v)]));
function readParts() {
  const out = {}; for (const e of document.querySelectorAll('[data-part]')) { const v = num(e.value); if (v === null || v > 5000) { e.focus(); $('#ptotal').textContent = 'Enter an amount, or 0 to leave it out.'; return null; } out[e.dataset.part] = v; }
  return out;
}
const clearParts = () => { for (const k of Object.keys(UI.form)) if (k.startsWith('p-')) delete UI.form[k]; };
function clearFood() { UI.meal = null; UI.added = null; UI.foodMsg = null; clearParts(); for (const k of ['name', ...E.MACROS]) delete UI.form[`f-${k}`]; }
function readFood() {
  const bad = (k, t) => { document.getElementById(`f-${k}`).focus(); $('#foodmsg').textContent = t; return null; }, v = { name: $('#f-name').value.trim() };
  if (!v.name) return bad('name', 'Give it a name.');
  const parts = UI.meal && nutrition().items[UI.meal].parts && editParts();
  if (parts) { const q = readParts(); if (q && !Object.values(q).some(Boolean)) { $('#ptotal').textContent = 'Keep at least one ingredient.'; return null; } return q && { ...v, parts: Object.fromEntries(Object.entries(parts).filter(([k]) => q[k]).map(([k, p]) => [k, { ...p, q: q[k] }])), ...E.partsTotal(parts, q) }; }
  for (const k of E.MACROS) { const raw = document.getElementById(`f-${k}`).value.trim(), n = num(raw); if (raw && n === null) return bad(k, 'Enter a number.'); if (n > (k === 'kcal' ? 10000 : 1000)) return bad(k, 'That looks too high. Check the number.'); v[k] = n; }
  if (v.kcal === null) { if (!E.MACROS.some(k => v[k])) return bad('kcal', 'Enter the calories, or the protein, carbs and fat.'); v.kcal = Math.round(E.macroKcal(v)); }
  return v;
}
/** The 200 kcal nudge, worked out from weigh-ins since the target last changed. */
function adjust() {
  const t = targets(), { kcal } = E.bodyweight(Object.values(D.checkins).filter(x => !x.gone && (!t.since || x.date >= t.since)).sort((a, b) => a.date.localeCompare(b.date)));
  if (!kcal || !t.kcal) return '';
  const cut = E.toDay(today()) - 28, ws = E.intake(D.food, today(), targets().kcal).filter(w => w.d >= cut), days = ws.reduce((a, w) => a + w.n, 0), avg = days ? ws.reduce((a, w) => a + w.kcal * w.n, 0) / days : null, off = days > 6 ? avg - t.kcal : 0;
  return `<p class="ask" style="margin:10px 0">${kcal < 0 ? 'Gaining too fast' : 'Gaining too slowly'} for 3 weeks. ${kcal < 0 ? 'Cut' : 'Add'} about 200 kcal${kcal < 0 ? '' : ', such as 55 g more dry rice'}.</p>${(kcal > 0 && off < -200) || (kcal < 0 && off > 200) ? `<p class="why" style="margin:0 0 10px">Your logged days average ${whole(avg)} kcal, so try hitting your ${whole(t.kcal)} target before changing it.</p>` : ''}${btn('kcal', `Set target to ${whole(t.kcal + kcal)} kcal`, { 'data-v': kcal })}`;
}
const portion = n => ({ 0.5: '½', 1: '1', 1.5: '1½', 2: '2', 3: '3' })[n] ?? fmt(n), grams = v => known(v) ? Math.round(v) : '?';
function foodHead() {
  if (UI.foodTab && UI.foodTab !== 'today') return `<div class="top" style="padding-top:22px"><div class="now"><h1>${UI.foodTab === 'shop' ? 'Shopping' : 'Recipes'}</h1><div class="glass solo">${exportBtn()}</div></div><p id="syncnow">${sync}</p></div>`;
  const d = foodDate(), t = targets().kcal, k = E.dayTotal(D.food[d]).kcal, C = 2 * Math.PI * 34, part = t ? Math.min(1, k / t) : 0;
  return `<div class="bar"><div class="glass">${btn('foodday', icon('left'), { 'data-v': -1, 'aria-label': 'Previous day' })}${btn('foodday', icon('right'), { 'data-v': 1, 'aria-label': 'Next day', disabled: d >= today() ? '' : undefined })}</div><div class="glass">${btn('foodtoday', 'Today')}${exportBtn()}</div></div>
    <div class="top"><div class="now"><div><p class="eyebrow">${d === today() ? `Today, ${nice(d)}` : nice(d)}</p><h1>Food</h1><p id="syncnow">${sync}</p></div>
    ${t ? `<div class="ring" role="img" aria-label="${Math.round(k / t * 100)}% of your calories"><svg viewBox="0 0 76 76"><circle cx="38" cy="38" r="34"/>${part ? `<circle cx="38" cy="38" r="34" stroke-dasharray="${C * part} ${C}"/>` : ''}</svg><span>${Math.round(k / t * 100)}%</span></div>` : ''}</div></div>`;
}
const pantry = () => D.shop?.items ?? {}, how = id => pantry()[`how:${id}`] ?? {}, counts = () => Object.fromEntries(meals().map(m => [m.id, how(m.id).n ?? 0]));
const money = v => `${D.shop?.cur ?? ''}${v.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const amount = (q, unit) => unit === 'g' ? (q >= 1000 ? `${fmt(q / 1000)} kg` : `${fmt(Math.round(q * 10) / 10)} g`) : unit === 'ml' ? (q >= 1000 ? `${fmt(q / 1000)} litres` : `${fmt(Math.round(q * 10) / 10)} ml`) : `${fmt(Math.round(q * 10) / 10)}${unit === 'whole' || !unit ? '' : ` ${unit}${q > 1 && !unit.endsWith('s') ? 's' : ''}`}`;
const packText = x => !known(x.packs) ? amount(x.q, x.unit) : pantry()[x.k].pack === 1 ? fmt(x.packs) : `${x.packs} × ${amount(pantry()[x.k].pack, x.unit)}`;
const foodPick = () => `<div class="pick">${[['today', 'Log'], ['recipes', 'Recipes'], ['shop', 'Shopping']].map(([v, t]) => btn('foodtab', t, { 'data-v': v, 'aria-pressed': (UI.foodTab ?? 'today') === v })).join('')}</div>`;
const foodView = () => foodPick() + (UI.foodTab === 'recipes' ? recipesView() : UI.foodTab === 'shop' ? shopView() : foodDay());
function recipesView() {
  const ms = meals().filter(m => m.parts), n = UI.scale ?? 1, all = ms.reduce((t, m) => ({ kcal: t.kcal + m.kcal, protein: t.protein + m.protein, cost: t.cost + E.mealCost(m.parts, pantry()) }), { kcal: 0, protein: 0, cost: 0 });
  if (!ms.length) return '<p class="empty">Meals with ingredients show up here as recipes.</p>';
  return `<section class="card"><h3>One of each</h3><p class="why">${whole(all.kcal)} kcal, ${whole(all.protein)} g protein${all.cost ? `, ${money(all.cost)} of food` : ''}</p><p class="why" style="margin-top:12px">Show amounts for</p><div class="chips" style="margin-top:6px">${[1, 3, 7].map(v => btn('scale', `${v} ${v === 1 ? 'portion' : 'portions'}`, { 'data-v': v, 'aria-pressed': v === n })).join('')}</div></section>
    ${ms.map(m => { const h = how(m.id), cost = E.mealCost(m.parts, pantry()); return `<section class="card"><details data-keep="${esc(m.id)}"${UI.recipe === m.id ? ' open' : ''}><summary class="rec"><span><b>${esc(m.name)}</b><small>${whole(m.kcal)} kcal, ${grams(m.protein)} g protein${cost ? `, ${money(cost)}` : ''}</small></span></summary>
      ${Object.entries(m.parts).map(([, p]) => `<div class="next"><span>${esc(p.name)}</span><b>${esc(amount(p.q * n, p.unit))}</b></div>`).join('')}
      <p class="why">${partsText(E.partsTotal(Object.fromEntries(Object.entries(m.parts).map(([k, p]) => [k, { ...p, q: p.q * n }]))))}${n > 1 ? ` for ${n} portions` : ''}</p>
      ${h.method?.length ? `<h3>Method</h3><ol>${h.method.map(t => `<li>${esc(t)}</li>`).join('')}</ol>` : ''}${h.tip ? `<p class="tipbox">${esc(h.tip)}</p>` : ''}
      <div class="chips">${btn('recedit', 'Change ingredients', { 'data-k': m.id })}${btn('reccopy', 'Copy ingredients', { 'data-k': m.id })}</div><p class="tip" data-copied="${esc(m.id)}" role="status"></p></details></section>`; }).join('')}
    ${(D.shop?.notes ?? []).map(x => `<section class="card"><details><summary><span>${esc(x.title)}</span></summary><p>${esc(x.text)}</p></details></section>`).join('')}`;
}
const shopList = () => E.shopping(meals(), counts(), pantry());
function shopView() {
  const ms = meals().filter(m => m.parts), c = counts(), list = shopList(), have = x => pantry()[x.k]?.have, pay = list.reduce((t, x) => t + (have(x) ? 0 : x.cost ?? 0), 0), eat = ms.reduce((t, m) => t + c[m.id] * E.mealCost(m.parts, pantry()), 0);
  if (!ms.length) return '<p class="empty">Save meals with ingredients first, and their shopping list shows up here.</p>';
  return `<section class="card"><p class="why">To pay at the till</p><p class="big">${money(pay)}</p><p class="why">${money(eat)} worth of food you’ll eat. Packs are rounded up.</p>
      <p class="why" style="margin-top:12px">Shop for</p><div class="chips" style="margin-top:6px">${[7, 14, 30].map(v => btn('shopdays', `${v} days`, { 'data-v': v, 'aria-pressed': ms.every(m => c[m.id] === v) })).join('')}</div>
      <details data-keep="portions"${UI.recipe === 'portions' ? ' open' : ''}><summary><span>Portions of each meal</span></summary>${ms.map(m => `<div class="step"><span>${esc(m.name)}</span>${btn('por', '−', { 'data-k': m.id, 'data-v': -1, 'aria-label': `Fewer portions of ${m.name}`, disabled: c[m.id] ? undefined : '' })}<b>${c[m.id]}</b>${btn('por', '+', { 'data-k': m.id, 'data-v': 1, 'aria-label': `More portions of ${m.name}` })}</div>`).join('')}</details></section>
    <section class="card"><div class="head2"><h3>Shopping list</h3>${list.some(have) ? btn('untick', 'Untick all', { class: 'plain' }) : ''}</div><p class="why">Tick what you already have to take it off the bill.</p>
      ${list.map(x => { const i = pantry()[x.k] ?? {}, link = /^https:\/\//.test(i.compare ?? '') ? i.compare : null; return `<div class="buy${have(x) ? ' have' : ''}">${btn('have', icon('check'), { 'data-k': x.k, class: 'tick', 'aria-pressed': !!have(x), 'aria-label': `I have ${x.name}`, disabled: pantry()[x.k] ? undefined : '' })}
        ${btn('buyopen', `<b>${esc(x.name)}</b><small>${esc(packText(x))}</small>`, { 'data-k': x.k, class: 'line2', 'aria-expanded': UI.buy === x.k })}<span class="cost">${have(x) ? 'Have it' : known(x.cost) ? money(x.cost) : ''}</span>
        ${UI.buy === x.k ? `<div class="q"><p>You need ${esc(amount(x.q, x.unit))}.${i.note ? ` Price: ${esc(i.note)}.` : ''}</p>${i.pack ? `<label style="margin-top:8px">Price for ${esc(i.pack === 1 ? 'one' : amount(i.pack, x.unit))}<input data-c="price" data-k="${esc(x.k)}" inputmode="decimal" autocomplete="off" value="${known(i.price) ? fmt(i.price) : ''}"></label>` : ''}
          <label style="margin-top:8px">Use something else in every meal<select data-c="instead" data-k="${esc(x.k)}">${opts([['', 'Keep this'], ...foods().filter(f => f.id !== x.k && f.unit === x.unit).map(f => [f.id, f.name])], '')}</select></label>${link ? `<p style="margin-top:10px"><a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Compare shops</a></p>` : ''}</div>` : ''}</div>`; }).join('') || '<p class="why" style="margin-top:10px">Your list is empty. Choose how many days to shop for.</p>'}
      <div class="chips">${btn('copyshop', 'Copy shopping list', { class: 'go', disabled: list.length ? undefined : '' })}</div><p class="tip" id="xmsg" role="status"></p></section>`;
}
const foods = () => E.eaten(D.shop).filter(v => !v.id.startsWith('how:')).sort((a, b) => a.name.localeCompare(b.name)), asPart = (f, q) => ({ name: f.name, unit: f.unit, q, ...Object.fromEntries(E.MACROS.map(k => [k, f[k] ?? 0])) });
function setShop(id, o) { const s = D.shop ??= { items: {} }; s.items[id] = { made: now(), ...s.items[id], ...o, gone: undefined, at: now() }; put('settings/shop'); }
const editParts = () => ({ ...D.nutrition.items[UI.meal].parts, ...UI.added });
function foodDay() {
  const d = foodDate(), T = targets(), sum = E.dayTotal(D.food[d]), list = eatenOn(d), ms = meals(), a = { 'data-d': d }, left = known(T.kcal) ? T.kcal - sum.kcal : null;
  const before = Object.values(D.food).filter(f => f.date < d && E.eaten(f).length).map(f => f.date).sort().at(-1), parts = E.macroKcal(T), full = [T.protein, T.carbs, T.fat].every(known), gap = parts - T.kcal, clash = full && T.kcal && Math.abs(gap) > T.kcal * .03;
  const iw = E.intake(D.food, today(), targets().kcal), bw = E.bodyweight(Object.values(D.checkins).filter(x => !x.gone)).weeks, wk = [...new Set([...iw, ...bw].map(w => w.d))].sort((x, y) => y - x).slice(0, 8);
  const inputs = [['kcal', 'Calories'], ['protein', 'Protein in g'], ['carbs', 'Carbs in g'], ['fat', 'Fat in g']], had = id => list.filter(v => v.meal === id).reduce((n, v) => n + v.n, 0);
  return `<section class="card"><p class="big">${whole(sum.kcal)}</p><p class="why">${left === null ? 'kcal eaten' : `of ${whole(T.kcal)} kcal, ${left >= 0 ? `${whole(left)} to go` : `${whole(-left)} over`}`}</p>
      ${[['protein', 'Protein'], ['carbs', 'Carbs'], ['fat', 'Fat']].map(([k, n]) => `<div class="meter food"><span>${n}</span><span><i style="width:${T[k] ? Math.min(100, sum[k] / T[k] * 100) : 0}%"></i></span><span>${Math.round(sum[k])}${T[k] ? ` / ${fmt(T[k])}` : ''} g</span></div>`).join('')}
      ${clash ? `<p class="ask" style="margin-top:12px">Your targets don’t add up. The protein, carbs and fat come to ${whole(parts)} kcal, ${whole(Math.abs(gap))} ${gap < 0 ? 'under' : 'over'} your calorie target.</p>` : !full ? '<p class="why" style="margin-top:12px">Some targets aren’t set yet.</p>' : ''}
      <div class="chips">${btn('edittargets', UI.editTargets ? 'Done' : 'Edit targets', { 'aria-expanded': !!UI.editTargets })}</div>
      ${UI.editTargets ? `<div class="panel"><div class="two">${inputs.map(([k, n]) => `<label>${n}<input id="t-${k}" data-c="target" data-k="${k}" inputmode="decimal" autocomplete="off" value="${known(T[k]) ? fmt(T[k]) : ''}"></label>`).join('')}</div><p class="why">Protein and carbs count 4 kcal a gram, fat counts 9.</p></div>` : ''}</section>
    <section class="card"><div class="head2"><h3>Your meals</h3>${ms.length ? btn('editmeals', UI.editMeals ? 'Done' : 'Edit', { class: 'plain' }) : ''}</div>
      ${!list.length && before && !UI.editMeals ? `<div class="chips" style="margin-bottom:12px">${btn('again', `Log the same as ${before === E.fromDay(E.toDay(d) - 1) ? (d === today() ? 'yesterday' : 'the day before') : nice(before)}`, { ...a, 'data-v': before })}</div>` : ''}
      ${UI.foodMsg ? `<p class="why" role="status">${esc(UI.foodMsg)}</p>` : ''}
      ${ms.length ? ms.map(m => { const n = had(m.id), info = `<span><b>${esc(m.name)}</b><small>${whole(m.kcal)} kcal, ${grams(m.protein)} g protein</small></span>`; return UI.editMeals ? `<div class="meal still">${info}<div class="chips">${btn('mealedit', 'Edit', { 'data-k': m.id })}${btn('mealdel', UI.sure === m.id ? 'Tap again to remove' : 'Remove', { 'data-k': m.id })}</div></div>`
        : btn('eat', `${info}<i class="${n ? 'n' : 'plus'}">${n ? `×${portion(n)}` : '+'}</i>`, { ...a, 'data-k': m.id, class: 'meal', 'aria-label': `Log ${m.name}${n ? `, logged ${fmt(n)} so far` : ''}` }); }).join('') : '<p class="why">Save each regular meal once below, then log it here with one tap.</p>'}</section>
    ${list.length ? `<section class="card"><h3>${d === today() ? 'Eaten today' : 'Eaten'}</h3>${list.map(v => `<div class="ate">${btn('entry', `<span>${esc(v.name)}${v.n === 1 ? '' : ` <span class="badge">×${portion(v.n)}</span>`}</span><b>${whole((v.kcal ?? 0) * v.n)}</b>`, { 'data-k': v.id, class: 'line', 'aria-expanded': UI.entry === v.id })}${UI.entry === v.id ? `<div class="q"><p>How many portions?</p><div class="chips">${[.5, 1, 1.5, 2, 3].map(n => btn('portion', portion(n), { ...a, 'data-k': v.id, 'data-v': n, 'aria-pressed': v.n === n })).join('')}</div>${v.q && D.nutrition?.items[v.meal]?.parts ? `<p style="margin-top:12px">Amounts in one portion</p>${partsBox(D.nutrition.items[v.meal].parts, v.q)}` : ''}<div class="chips">${v.q && D.nutrition?.items[v.meal]?.parts ? btn('amounts', 'Save amounts', { ...a, 'data-k': v.id }) : ''}${btn('uneat', 'Remove', { ...a, 'data-k': v.id })}</div></div>` : ''}</div>`).join('')}</section>` : ''}
    <section class="card"><h3>${UI.meal ? 'Change this meal' : ms.length ? 'Something else' : 'Add a meal'}</h3><label style="margin-top:8px">Name<input id="f-name" data-form autocomplete="off" value="${esc(field('f-name'))}"></label>
      ${UI.meal && D.nutrition.items[UI.meal].parts ? partsBox(editParts()) + (foods().length ? `<label style="margin-top:12px">Add an ingredient<select data-c="partadd">${opts([['', 'Choose…'], ...foods().filter(f => !editParts()[f.id]).map(f => [f.id, f.name])], '')}</select></label><p class="why" style="margin-top:8px">Set an amount to 0 to take that ingredient out.</p>` : '') : `<div class="two" style="margin-top:8px">${inputs.map(([k, n]) => `<label>${n}<input id="f-${k}" data-form inputmode="decimal" autocomplete="off" value="${esc(field(`f-${k}`))}"></label>`).join('')}</div>`}
      <p class="why" style="margin-top:8px">${UI.meal ? 'Days you already logged keep the old numbers.' : 'Leave calories blank to work them out from the rest.'}</p><p class="ask" id="foodmsg" role="status"></p>
      <div class="chips">${UI.meal ? btn('mealsave', 'Save changes', { class: 'go' }) + btn('mealcancel', 'Cancel') : btn('mealsave', 'Save as a meal', { class: 'go' }) + btn('foodlog', 'Log it once', a)}</div></section>
    <section class="card"><h3>Weekly weight and intake</h3><p class="why">Your target gain is 0.25 to 0.5 kg a week.</p>${adjust()}
      ${wk.length ? `<table style="margin-top:12px"><tr><th>Week of</th><th>Eaten a day</th><th>Gain</th></tr>${wk.map(x => { const i = iw.find(w => w.d === x), b = bw.find(w => w.d === x); return `<tr><td>${nice(E.fromDay(x), { day: 'numeric', month: 'short' })}</td><td>${i ? `${whole(i.kcal)} kcal` : ''}</td><td>${b && known(b.gain) ? `${b.gain >= 0 ? '+' : '−'}${Math.abs(b.gain).toFixed(2)} kg` : ''}</td></tr>`; }).join('')}</table><p class="why" style="margin-top:8px">Today and days under half your target are left out of the averages.</p>` : '<p class="why" style="margin-top:8px">This fills in as you log food and morning weigh-ins.</p>'}
      <div class="chips">${btn('tab', 'Log a weigh-in', { 'data-v': 'body' })}</div></section>`;
}

/* ---------- Check-in and export ---------- */
function checkin() {
  const list = Object.values(D.checkins).filter(x => !x.gone).sort((a, b) => b.date.localeCompare(a.date)), d = UI.ciDate ?? today(), c = list.find(x => x.date === d) ?? {};
  const all = E.bodyweight(list).weeks, last = all.at(-1);
  return `<section class="card"><h3>Morning check-in</h3><p class="why">Three mornings a week is enough.</p><div class="row" style="margin:10px 0"><label>Date<input type="date" id="ci-date" data-c="ciDate" value="${d}" max="${today()}"></label><label>Bodyweight in kg<input id="ci-kg" data-form inputmode="decimal" value="${esc(field('ci-kg', c.kg))}"></label><label>Sleep in hours<input id="ci-sleep" data-form inputmode="decimal" value="${esc(field('ci-sleep', c.sleep))}"></label></div>
    <label>Note<input id="ci-notes" data-form value="${esc(field('ci-notes', c.notes))}"></label><div style="margin-top:12px">${btn('cisave', c.date ? 'Update check-in' : 'Save check-in', { class: 'go', style: 'width:100%' })}</div><p class="ask" id="ci-msg" role="status"></p></section>
    <section class="card"><h3>Weekly gain</h3>${last && known(last.gain) ? `<p class="big">${last.gain >= 0 ? '+' : '−'}${Math.abs(last.gain).toFixed(2)} kg</p>` : '<p class="why">Needs check-ins in two different weeks.</p>'}<p class="why">Your target is 0.25 to 0.5 kg a week, on ${whole(targets().kcal)} kcal and ${whole(targets().protein)} g protein a day.</p>
      ${adjust()}
      ${all.length ? `<table style="margin-top:12px"><tr><th>Week of</th><th>Average</th><th>Change</th></tr>${all.slice(-8).reverse().map(x => `<tr><td>${nice(x.start, { day: 'numeric', month: 'short' })}</td><td>${x.avg.toFixed(1)} kg</td><td>${known(x.gain) ? (x.gain >= 0 ? '+' : '−') + Math.abs(x.gain).toFixed(2) : ''}</td></tr>`).join('')}</table>` : ''}</section>
    ${list.length ? `<section class="card"><h3>Past check-ins</h3>${list.slice(0, 30).map(x => `<div class="next"><span>${nice(x.date)}${x.sleep ? `, ${fmt(x.sleep)} h sleep` : ''}${x.notes ? `<br><span class="why">${esc(x.notes)}</span>` : ''}</span><b>${x.kg ? `${fmt(x.kg)} kg` : ''}</b><div class="chips" style="margin:0">${btn('ciedit', 'Edit', { 'data-v': x.date })}${btn('cidel', UI.sure === x.date ? 'Tap again to delete' : 'Delete', { 'data-v': x.date })}</div></div>`).join('')}</section>` : ''}`;
}
function scopeWeeks() {
  const ws = weeks(), t = today(), i = Math.max(0, ws.findLastIndex(w => w.start <= t));
  return UI.scope === 'this' ? [ws[i].id] : UI.scope === 'last' ? [ws[Math.max(0, i - 1)].id] : UI.scope === 'block' ? ws.filter(w => w.block === ws[i].block).map(w => w.id) : ws.map(w => w.id);
}
const backupText = () => JSON.stringify({ app: 'hulk', saved: new Date().toISOString(), ...copyAll() });
const restoreBox = () => '<label>Load a backup file<input type="file" id="restore" accept=".json,application/json"></label><p class="tip" id="rmsg" role="status"></p>';
async function restore(file) {
  let msg;
  try {
    const o = JSON.parse(await file.text()); if (o.app !== 'hulk' || !o.plan?.blocks || !o.sessions) throw 0;
    const had = Object.values(D.sessions).reduce((a, s) => a + s.sets.length, 0), bring = (p, v) => { if (v && absorb(p, v, false)) dirty(p); };
    for (const k of SINGLES) bring(`settings/${k}`, o[k]); for (const c of COLLS) for (const [id, v] of Object.entries(o[c] ?? {})) bring(`${c}/${id}`, v);
    saveLocal(); msg = `Backup loaded. ${Object.values(D.sessions).reduce((a, s) => a + s.sets.length, 0) - had} sets added.`;
  } catch { msg = 'That file isn’t a backup from this app. Nothing changed.'; }
  render(); const e = $('#rmsg'); if (e) e.textContent = msg;
}
function foodText() {
  const ids = new Set(scopeWeeks().map(id => weekOf(id).start)), ws = E.intake(D.food, today(), targets().kcal).filter(w => ids.has(w.start)), t = targets(); if (!ws.length) return '';
  const row = f => `${whole(f.kcal)} kcal, protein ${whole(f.protein)} g, carbs ${whole(f.carbs)} g, fat ${whole(f.fat)} g`;
  return `\n\n## Food, average per fully logged day\n\n- Target: ${row(t)}\n${ws.map(w => `- Week of ${w.start}: ${row(w)} (${w.n} ${w.n === 1 ? 'day' : 'days'} logged)`).join('\n')}\n`;
}
const exportText = csv => csv ? E.toCsv(D.plan, D.sessions, scopeWeeks()) : E.toMarkdown(D.plan, D.sessions, Object.values(D.checkins).filter(x => !x.gone).sort((a, b) => a.date.localeCompare(b.date)), scopeWeeks()).trimEnd() + foodText();
function exportView() {
  return `<section class="card"><h3>Export for Claude to review</h3><div class="pick" style="margin-top:12px">${[['this', 'This week'], ['last', 'Last week'], ['block', 'Block'], ['all', 'All']].map(([v, t]) => btn('scope', t, { 'data-v': v, 'aria-pressed': UI.scope === v })).join('')}</div>
    <div class="chips" style="margin-bottom:12px">${btn('copymd', 'Copy as text', { class: 'go' })}${downloads ? btn('dl', 'Download .md', { 'data-v': 'md' }) + btn('dl', 'Download .csv', { 'data-v': 'csv' }) : btn('copycsv', 'Copy as CSV')}</div><p class="tip" id="xmsg" role="status"></p>
    <textarea class="out" readonly aria-label="Export preview">${esc(exportText())}</textarea></section>
    <section class="card"><h3>Backup</h3><p class="why">A full copy of your plan, sessions, check-ins and food. Loading one adds what’s missing and never removes sets.</p>
    <div class="chips" style="margin-bottom:10px">${downloads ? btn('backup', 'Download backup') : btn('copybackup', 'Copy backup')}</div>${restoreBox()}</section>${HOME ? keyBox() : ''}`;
}

/* ---------- Render ---------- */
/* A retired copy of the app: it still sends anything left unsynced on this device, but nothing new can be logged. */
const MOVED = document.documentElement.dataset.moved;
function renderMoved() {
  $('#head').innerHTML = '<div class="top" style="padding-top:22px"><h1>This is the old app</h1></div>'; $('#tabs').innerHTML = ''; UI.restEnd = null; drawRest();
  $('#main').innerHTML = `<section class="card"><h3>Your log has moved</h3><p style="margin:8px 0">Log from the Hulk icon on your iPhone’s Home Screen. Nothing can be logged here any more, so your log stays in one place.</p><p><a href="${esc(MOVED)}">Open the new app</a></p><p class="why" id="syncnow" style="margin-top:12px">${sync}</p></section>
    <section class="card"><h3>Old copy</h3><p class="why" style="margin:4px 0 10px">Everything logged here up to the move is still kept.</p>${btn('copybackup', 'Copy backup')}<p class="tip" id="xmsg" role="status"></p></section>`;
}
const TABS = [['train', 'Train', train], ['food', 'Food', foodView], ['progress', 'Progress', progress], ['plan', 'Plan', planView], ['body', 'Check-in', checkin], ['export', 'Export', exportView]];
function render(top) {
  if (!D.plan) return;
  if (MOVED) return renderMoved();
  if (!UI.week || !weekOf(UI.week)) goToday();
  const y = scrollY, fid = document.activeElement?.id, t = TABS.find(t => t[0] === UI.tab);
  try { $('#main').innerHTML = t[2](); } catch (err) { console.error(err); $('#main').innerHTML = `<section class="card"><h3>This screen couldn’t load</h3><p style="margin:8px 0">Your log is safe. Try another tab, or copy a backup and send it to Claude.</p>${btn('copybackup', 'Copy backup')}<p class="tip" id="xmsg" role="status"></p></section>`; }
  $('#head').innerHTML = UI.tab === 'train' ? trainHead() : UI.tab === 'food' ? foodHead() : `<div class="top" style="padding-top:22px"><div class="now"><h1>${t[1]}</h1>${UI.tab === 'export' ? '' : `<div class="glass solo">${exportBtn()}</div>`}</div><p id="syncnow">${sync}</p></div>`;
  $('#tabs').innerHTML = TABS.filter(([v]) => v !== 'export').map(([v, n]) => btn('tab', `${icon(v)}<span>${n}</span>`, { 'data-v': v, ...(v === UI.tab ? { 'aria-current': 'page' } : {}) })).join('');
  ro.disconnect(); document.querySelectorAll('[data-chart]').forEach(s => { draw(s); ro.observe(s); });
  scrollTo(0, top ? 0 : y);
  if (fid && !top) document.getElementById(fid)?.focus({ preventScroll: true });
}
/* Redrawing mid-tap would swallow the tap, and redrawing mid-typing would drop the keyboard, so wait for both. */
let pending = false, pressing = false;
const typing = () => /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName ?? '') && !/checkbox|file/.test(document.activeElement.type);
const settle = () => { if (pending && !pressing && !typing()) { pending = false; render(); } };
function soft() { pending = true; setTimeout(settle, 0); }
addEventListener('pointerdown', () => { pressing = true; }, true);
for (const e of ['pointerup', 'pointercancel']) addEventListener(e, () => setTimeout(() => { pressing = false; settle(); }, 400), true);
addEventListener('focusout', () => setTimeout(settle, 0));

/* ---------- Rest timer ---------- */
let restT, audio;
let awake; const keepAwake = async () => { try { awake ??= await navigator.wakeLock?.request('screen'); awake?.addEventListener('release', () => { awake = null; }); } catch {} };
function startRest(sec) { keepAwake(); UI.restEnd = Date.now() + sec * 1000; UI.rang = false; try { audio ??= new AudioContext(); audio.resume(); } catch {} clearInterval(restT); restT = setInterval(drawRest, 500); drawRest(); }
function drawRest() {
  const el = $('#rest'); if (!UI.restEnd) { el.hidden = true; clearInterval(restT); try { awake?.release(); } catch {} awake = null; return; }
  const left = Math.ceil((UI.restEnd - Date.now()) / 1000), over = left <= 0;
  if (over && !UI.rang) { UI.rang = true; try { navigator.vibrate?.([200, 100, 200]); const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = 880; g.gain.value = .2; o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + .4); } catch {} }
  if (left < -300) { UI.restEnd = null; return drawRest(); }
  if (el.hidden || !el.firstChild) el.innerHTML = `<b role="timer"></b>${btn('rest30', '+30 s')}${btn('reststop', 'Stop')}`;
  el.hidden = false; el.className = over ? 'up' : ''; const a = Math.abs(left); el.firstChild.textContent = `${over ? 'Go +' : ''}${Math.floor(a / 60)}:${pad(a % 60)}`;
}

/* ---------- Actions ---------- */
const itemBy = k => view().items.find(i => i.key === k);
function record(i, n, o) {
  const s = session(), old = find(s, i.ex, i.role, n), id = `${s.id}|${i.key}|${n}`;
  if (old) Object.assign(old, o, { at: now() });
  else { s.sets.push({ ex: i.ex, role: i.role, n, w: null, reps: null, rir: null, lo: i.lo, ...(i.unit ? { unit: i.unit } : {}), ...D.draft[id]?.was, ...o, at: now() }); }
  delete D.draft[id]; saveSession(s); return s;
}
function drop(i, role, n) { const s = session(), x = find(s, i.ex, role, n); if (x) { E.removeSet(s, x, now()); saveSession(s); } }
function flag(el, msg) { el.setAttribute('aria-invalid', 'true'); el.focus(); let p = el.closest('.set')?.querySelector('.bad'); if (!p) { p = document.createElement('p'); p.className = 'ask bad'; p.style.gridColumn = '1/-1'; el.closest('.set')?.append(p); } p.textContent = msg; }
function target(key) { // An answer about an earlier session, from today's card or the next-week list.
  const [w, k] = key.includes('~') ? key.split('~') : [UI.week, key];
  return E.buildSession(D.plan, D.sessions, w, UI.day).items.find(i => i.key === k)?.target.ask;
}
function answer(key, f) { const a = target(key); if (!a) return; const s = D.sessions[a.id]; s.sets.filter(x => x.ex === a.ex && x.role === a.role).forEach(x => { f(x); x.at = now(); }); saveSession(s); }
const block = id => D.plan.blocks.find(b => b.id === id);
const tpl = () => D.plan.templates[UI.tplBlock][UI.tplDay];
const sure = id => { if (UI.sure === id) { UI.sure = null; return true; } UI.sure = id; return false; };

const A = {
  ghconnect() {
    const token = $('#ghkey').value.trim(), msg = $('#ghmsg'); if (!token) { $('#ghkey').focus(); return false; }
    msg.textContent = 'Connecting…'; const was = gh; gh = github({ token, owner: owner(), repo: DATA_REPO }); retry = 2000;
    ghSync().then(() => {
      if (ghState === 'key' || ghState === 'access') { const why = GH_WHY[ghState]; gh = was; msg.textContent = why; return; }
      try { localStorage.setItem(KEYNAME, token); } catch {}
      if (D.plan) { $('#ghkey') && ($('#ghkey').value = ''); render(); } else msg.textContent = GH_WHY[ghState] ?? 'Connected, but there is no training log in that repository yet.';
    });
    return false;
  },
  calendar: () => { const w = weekOf(UI.week); UI.calDay = E.fromDay(E.toDay(w.start) + OFF[UI.day]); UI.month = null; UI.tab = 'plan'; UI.sure = null; render(true); return false; },
  calday: d => { UI.calDay = d.v; UI.month = monthOf(d.v); UI.sure = null; }, caltoday: () => { UI.calDay = null; UI.month = null; },
  calmonth: d => { const [y, m] = (UI.month ?? monthOf(UI.calDay ?? today())).split('-').map(Number), x = new Date(Date.UTC(y, m - 1 + +d.v, 1)).toISOString().slice(0, 7); UI.month = x; },
  calopen: d => { UI.week = d.v; UI.day = d.k; UI.tab = 'train'; UI.open = null; render(true); return false; },
  evadd: () => { UI.evForm = !UI.evForm; for (const k of ['name', 'from', 'to']) delete UI.form[`ev-${k}`]; },
  evsave() {
    const name = $('#ev-name').value.trim(), start = $('#ev-from').value, end = $('#ev-to').value || start, msg = $('#evmsg'); if (!name) { $('#ev-name').focus(); msg.textContent = 'Give it a name.'; return false; } if (!start) { msg.textContent = 'Pick the first day.'; return false; } if (end < start) { msg.textContent = 'The last day is before the first.'; return false; }
    const ev = D.events ??= { items: {} }; ev.items[newId()] = { name, start, end, made: now(), at: now() }; put('settings/events'); UI.evForm = false; for (const k of ['name', 'from', 'to']) delete UI.form[`ev-${k}`]; UI.calDay = start; UI.month = monthOf(start);
  },
  evdel(d) { if (sure(d.k)) { Object.assign(D.events.items[d.k], { gone: true, at: now() }); put('settings/events'); } },
  update: () => { useUpdate(); return false; },
  tab: d => { UI.tab = d.v; UI.sure = null; UI.foodMsg = null; if (d.v === 'plan') { UI.calDay = null; UI.month = null; } if (d.v === 'food') { UI.foodTab = 'today'; UI.foodDate = null; UI.entry = null; } render(true); return false; },
  today: () => { goToday(); render(true); return false; },
  week: d => { const ws = weeks(), i = ws.findIndex(w => w.id === UI.week) + +d.v; if (ws[i]) UI.week = ws[i].id; UI.open = null; render(true); return false; },
  day: d => { UI.day = d.v; UI.open = null; render(true); return false; },
  quick(d) { if (now() - (UI.quickAt ?? 0) < 700) return false; const n = session().sets.length, out = A.tick({ ...d, rir: +d.v }); if (session().sets.length > n) UI.quickAt = now(); return out; }, // a double tap must not log the next set too
  plate(d) { const p = +d.v, l = gear().plates; if (l.length === 1 && l[0] === p) return; setGear({ plates: l.includes(p) ? l.filter(x => x !== p) : [...l, p].sort((x, y) => y - x) }); },
  tick(d) {
    const i = itemBy(d.k), n = +d.n, id = `${i.key}|${n}`, own = D.sessions[sid()], old = find(own, i.ex, i.role, n);
    if (old) { if (known(d.rir)) return false; if (now() - (UI.ticked?.[id] ?? 0) < 700) return false; const { w: _w, reps: _r, at: _a, ...was } = old; D.draft[`${sid()}|${id}`] = { w: kg(old.w), reps: String(old.reps), was }; drop(i, i.role, n); UI.open = null; return; }
    const wi = document.getElementById(`w|${id}`), ri = document.getElementById(`r|${id}`);
    let w = num(wi.value); const reps = num(ri.value);
    if (w === null && ex(i.ex).load.startsWith('bodyweight') && !wi.value.trim()) w = 0;
    if (w === null) { flag(wi, 'Enter the weight you used.'); return false; }
    if (reps === null || !Number.isInteger(reps)) { flag(ri, 'Enter a whole number.'); return false; }
    if (w > 600) { flag(wi, 'That looks too heavy. Check the weight.'); return false; }
    if (reps < 1 || reps > 200) { flag(ri, 'Check the number.'); return false; }
    record(i, n, { w, reps, ...(known(d.rir) ? { rir: d.rir } : {}) }); UI.active = i.key; UI.ticked = { [id]: now() }; UI.open = i.unit === 'm' || known(find(session(), i.ex, i.role, n).rir) ? null : id;
    if (!own?.done) startRest(i.role === 'top' ? 240 : i.role === 'backoff' ? 180 : i.role === 'accessory' ? 90 : 150);
  },
  more: d => { UI.more = UI.more === d.k ? null : d.k; },
  left: d => { const id = `${d.k}|${d.n}`; UI.open = UI.open === id ? null : id; },
  rir: d => { const i = itemBy(d.k), s = find(session(), i.ex, i.role, +d.n); record(i, +d.n, { rir: s?.rir === +d.v ? null : +d.v }); UI.open = null; },
  fast: d => { record(itemBy(d.k), +d.n, { fast: d.v === '1' }); },
  copy(d) { const i = itemBy(d.k), ss = session().sets.filter(s => s.ex === i.ex && s.role === i.role).sort((a, b) => a.n - b.n), l = ss.at(-1); let n = 1; while (ss.some(s => s.n === n)) n++; record(i, n, { w: l.w, reps: l.reps, rir: l.rir }); UI.open = null; UI.active = i.key; if (!session().done) startRest(i.role === 'accessory' ? 90 : 180); },
  addset(d) { const s = session(), i = itemBy(d.k); if (s.done) { const n = i.sets + (s.extra?.[d.k] ?? 0) + 1, l = s.sets.filter(x => x.ex === i.ex && x.role === i.role).at(-1); record(i, n, { w: l.w, reps: l.reps }); UI.open = `${i.key}|${n}`; } else { s.extra = { ...s.extra, [d.k]: (s.extra?.[d.k] ?? 0) + 1 }; saveSession(s); } },
  warm(d) { const i = itemBy(d.k), n = +d.n; if (find(D.sessions[sid()], i.ex, 'warmup', n)) return drop(i, 'warmup', n); const [w, reps] = i.warm[n - 1], s = session(); s.sets.push({ ex: i.ex, role: 'warmup', n, w, reps, rir: null, at: now() }); saveSession(s); },
  made: d => attempt(d, 1), miss: d => attempt(d, 0),
  back(d) { const s = session(); s.twinge = d.v === '1'; saveSession(s); },
  finish() { const s = session(); s.done = true; for (const k of Object.keys(D.draft)) if (k.startsWith(`${s.id}|`)) delete D.draft[k]; UI.restEnd = null; drawRest(); UI.open = null; saveSession(s); render(); $('.next')?.closest('.card').scrollIntoView({ block: 'start' }); return false; },
  reopen() { const s = session(); s.done = false; saveSession(s); render(true); return false; },
  ansFast: d => answer(d.k, s => { s.fast = d.v === '1'; }), ansRir: d => answer(d.k, s => { if (!known(s.rir)) s.rir = +d.v; }),
  rest30: () => { UI.restEnd = Math.max(UI.restEnd, Date.now()) + 30000; UI.rang = false; saveSoon(); drawRest(); return false; }, reststop: () => { UI.restEnd = null; saveSoon(); drawRest(); return false; },
  lift: d => { UI.lift = d.v; }, scope: d => { UI.scope = d.v; }, tplDay: d => { UI.tplDay = d.v; UI.sure = null; },
  bdel(d) { if (sure(d.k)) { D.plan.blocks = D.plan.blocks.filter(b => b.id !== d.k); savePlan(); } },
  badd() { const l = weeks().at(-1), id = `b${Date.now().toString(36)}`, src = D.plan.templates.str; D.plan.blocks.push({ id, name: 'New block', type: 'strength', start: E.fromDay(E.toDay(l.start) + 7), weeks: 4 }); D.plan.templates[id] = structuredClone(src); UI.blk = id; UI.tplBlock = id; savePlan(); },
  tup(d) { const t = tpl(), n = +d.n; [t[n - 1], t[n]] = [t[n], t[n - 1]]; savePlan(); }, tdel(d) { if (sure(`t${d.n}`)) { tpl().splice(+d.n, 1); savePlan(); } },
  nxadd() { const name = $('#nx-name').value.trim(), inc = num($('#nx-inc').value); if (!name || !inc) { $(name ? '#nx-inc' : '#nx-name').focus(); return false; } const m = $('#nx-muscle').value; let id = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'exercise'; while (D.plan.exercises[id]) id += '_2'; D.plan.exercises[id] = { id, name, tier: 'accessory', load: $('#nx-load').value, muscles: [m], inc, region: ['quads', 'hamstrings', 'glutes', 'calves'].includes(m) ? 'lower' : 'upper' }; UI.form = {}; savePlan(); },
  cisave() { const date = $('#ci-date').value, k = num($('#ci-kg').value), sl = num($('#ci-sleep').value), notes = $('#ci-notes').value.trim(); if (!date || (!k && !sl && !notes)) { $('#ci-kg').focus(); return false; } if (k && (k < 30 || k > 300)) { $('#ci-kg').focus(); $('#ci-msg').textContent = 'Check the bodyweight.'; return false; } if (sl > 24) { $('#ci-sleep').focus(); $('#ci-msg').textContent = 'Check the hours.'; return false; } D.checkins[date] = { ...D.checkins[date], date, kg: k, sleep: sl, notes, gone: undefined }; put(`checkins/${date}`); UI.ciDate = null; UI.form = {}; },
  ciedit: d => { UI.form = {}; UI.ciDate = d.v; render(true); return false; }, cidel(d) { if (sure(d.v)) { D.checkins[d.v].gone = true; put(`checkins/${d.v}`); } },
  kcal(d) { const t = targets(); setTargets({ kcal: t.kcal + +d.v, ...(t.carbs ? { carbs: Math.max(0, t.carbs + d.v / 4) } : {}), since: today() }); },
  foodday: d => { const n = E.fromDay(E.toDay(foodDate()) + +d.v); clearParts(); UI.foodDate = n >= today() ? null : n; UI.entry = null; render(true); return false; }, foodtoday: () => { UI.foodDate = null; UI.entry = null; render(true); return false; },
  eat(d) {
    const m = meals().find(x => x.id === d.k); if (!m || now() - (UI.ate?.[m.id] ?? 0) < 700) return false; // a double tap is one meal
    UI.ate = { [m.id]: now() }; addFood(d.d, { ...Object.fromEntries(['name', ...E.MACROS].map(k => [k, m[k]])), meal: m.id, n: 1, ...(m.parts ? { q: Object.fromEntries(Object.entries(m.parts).map(([k, p]) => [k, p.q])) } : {}) });
  },
  again(d) { const t = eatenOn(d.v); if (eatenOn(d.d).length) return; t.forEach((v, x) => { const { id, at, made, ...rest } = v; addFood(d.d, rest, x); }); },
  entry: d => { UI.entry = UI.entry === d.k ? null : d.k; clearParts(); if (UI.meal) clearFood(); },
  amounts(d) { const f = D.food[d.d], v = f.items[d.k], q = readParts(); if (!q) return false; Object.assign(v, E.partsTotal(D.nutrition.items[v.meal].parts, q), { q, at: now() }); put(`food/${d.d}`); UI.entry = null; clearParts(); },
  portion(d) { const f = D.food[d.d]; Object.assign(f.items[d.k], { n: +d.v, at: now() }); put(`food/${d.d}`); UI.entry = null; clearParts(); },
  uneat(d) { const f = D.food[d.d]; Object.assign(f.items[d.k], { gone: true, at: now() }); put(`food/${d.d}`); UI.entry = null; clearParts(); },
  foodlog(d) { const v = readFood(); if (!v) return false; addFood(d.d, { ...v, n: 1 }); clearFood(); },
  mealsave() {
    const v = readFood(); if (!v) return false; const n = nutrition(), id = UI.meal ?? newId();
    n.items[id] = { made: now(), ...n.items[id], ...v, at: now() }; put('settings/nutrition'); clearFood(); UI.foodMsg = `${v.name} is saved. Tap it to log it.`;
  },
  mealedit(d) { const m = nutrition().items[d.k]; clearFood(); UI.entry = null; UI.meal = d.k; for (const k of ['name', ...E.MACROS]) UI.form[`f-${k}`] = String(m[k] ?? ''); UI.sure = null; render(); document.getElementById('f-name').closest('.card').scrollIntoView({ block: 'start' }); return false; },
  mealcancel: () => clearFood(),
  mealdel(d) { if (sure(d.k)) { Object.assign(nutrition().items[d.k], { gone: true, at: now() }); put('settings/nutrition'); if (UI.meal === d.k) clearFood(); } },
  foodtab: d => { UI.foodTab = d.v; UI.buy = null; UI.entry = null; if (UI.meal) clearFood(); clearParts(); render(true); return false; }, scale: d => { UI.scale = +d.v; }, buyopen: d => { UI.buy = UI.buy === d.k ? null : d.k; },
  recedit: d => { UI.foodTab = 'today'; A.mealedit(d); return false; },
  reccopy(d) { const m = nutrition().items[d.k], n = UI.scale ?? 1, el = document.querySelector(`[data-copied="${CSS.escape(d.k)}"]`); navigator.clipboard.writeText(`${m.name}\n${Object.values(m.parts).map(p => `${p.name}: ${amount(p.q * n, p.unit)}`).join('\n')}`).then(() => { el.textContent = 'Copied.'; }, () => { el.textContent = 'Copying was blocked.'; }); return false; },
  shopdays: d => { for (const m of meals()) if (m.parts) setShop(`how:${m.id}`, { n: +d.v }); }, por: d => { setShop(`how:${d.k}`, { n: Math.max(0, (how(d.k).n ?? 0) + +d.v) }); },
  have: d => { setShop(d.k, { have: !pantry()[d.k].have }); }, untick: () => { for (const f of foods()) if (f.have) setShop(f.id, { have: false }); },
  copyshop() { const l = shopList().filter(x => !pantry()[x.k]?.have); return copy(`${l.map(x => `${x.name}: ${packText(x)}${known(x.cost) ? `, ${money(x.cost)}` : ''}`).join('\n')}\nTotal: ${money(l.reduce((t, x) => t + (x.cost ?? 0), 0))}`); },
  editmeals: () => { UI.editMeals = !UI.editMeals; UI.sure = null; }, edittargets: () => { UI.editTargets = !UI.editTargets; },
  backup() { downloads.save({ filename: `hulk-backup-${today()}.json`, data: backupText() }).then(() => say('Backup saved.'), () => say('Not saved.')); return false; }, copybackup: () => copy(backupText()),
  copymd: () => copy(exportText()), copycsv: () => copy(exportText(true)),
  dl(d) { downloads.save({ filename: `training-${UI.scope}-${today()}.${d.v}`, data: exportText(d.v === 'csv') }).then(() => say('Saved.'), () => say('Not saved.')); return false; },
};
const say = t => { const e = $('#xmsg'); if (e) e.textContent = t; };
function copy(t) { navigator.clipboard.writeText(t).then(() => say('Copied.'), () => say('Copying was blocked. Select the text below instead.')); return false; }
function attempt(d, reps) {
  const i = itemBy(d.k), n = +d.n, old = find(D.sessions[sid()], i.ex, 'test', n);
  if (old?.reps === reps) { drop(i, 'test', n); return; }
  const el = document.getElementById(`w|${i.key}|${n}`), w = num(el.value); if (!w) { flag(el, 'Enter the weight.'); return false; }
  record(i, n, { w, reps, rir: null, test: true }); if (reps && n < 4) startRest(240);
}
document.addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (!b || b.disabled) return; if (/^(tick|quick|copy|finish|made|miss|cisave|evsave|foodlog|mealsave|amounts)$/.test(b.dataset.a) && typing()) { const f = document.activeElement; f.dispatchEvent(new Event('change', { bubbles: true })); f.blur(); } if (A[b.dataset.a](b.dataset) !== false) { pending = false; render(); saveSoon(); } });
document.addEventListener('toggle', e => { const t = e.target; if (t.dataset?.blk && t.open) UI.blk = t.dataset.blk; if (t.dataset?.keep) { if (t.open) UI.recipe = t.dataset.keep; else if (UI.recipe === t.dataset.keep) UI.recipe = null; } }, true);
document.addEventListener('focusin', e => { if (e.target.dataset?.i) { e.target.select(); if (e.target.dataset.k !== UI.active) { UI.active = e.target.dataset.k; soft(); } } });
document.addEventListener('input', e => {
  const { i: f, k, n } = e.target.dataset;
  if ('form' in e.target.dataset) { UI.form[e.target.id] = e.target.value; if (e.target.dataset.part) { const m = D.nutrition.items[UI.meal ?? D.food[foodDate()]?.items[UI.entry]?.meal]; $('#ptotal').textContent = partsText(E.partsTotal(UI.meal ? editParts() : m.parts, { ...(UI.meal ? {} : D.food[foodDate()].items[UI.entry].q), ...typedParts() })); } return; }
  if (e.target.id === 'notes') { const s = session(); s.notes = e.target.value; put(`sessions/${s.id}`); return; }
  if (!f) return;
  if (f === 'w') { const p = document.getElementById(`pl|${k}|${n}`), i = itemBy(k); if (p && i) { p.textContent = platesText(i.ex, num(e.target.value)); p.hidden = !p.textContent; } }
  const it = itemBy(k), s = it && find(D.sessions[sid()], it.ex, it.role, +n), v = num(e.target.value);
  if (s) { if (v !== null && (f === 'w' || Number.isInteger(v))) { s[f] = v; s.at = now(); saveSession(D.sessions[sid()]); } }
  else { const id = `${sid()}|${k}|${n}`; D.draft[id] = { ...D.draft[id], [f]: e.target.value }; saveSoon(); }
});
const C = {
  swap(el, k) { const s = session(); s.swaps = { ...s.swaps, [k]: el.value }; if (el.value === k.split('|')[0]) delete s.swaps[k]; for (const x of Object.keys(D.draft)) if (x.startsWith(`${s.id}|${k}|`)) delete D.draft[x]; saveSession(s); },
  pin(el, k) { const b = weekOf(UI.week).block, t = D.plan.templates[b.template ?? b.id]?.[UI.day]?.find(i => `${i.ex}|${i.role}` === k); if (!t) return; t.pins = { ...t.pins }; const v = num(el.value); if (v === null) delete t.pins[UI.week]; else t.pins[UI.week] = v; savePlan(); },
  note(el, k) { const s = session(); s.exNotes = { ...s.exNotes, [k]: el.value.trim() }; saveSession(s); },
  notes() { return false; }, fatigue(el) { const s = session(); s.fatigue = el.checked; saveSession(s); return false; },
  price(el, k) { const v = num(el.value); if (v === null || v > 100000) return; setShop(k, { price: v, note: 'yours' }); },
  partadd(el) { const f = foods().find(f => f.id === el.value); if (f) UI.added = { ...UI.added, [f.id]: asPart(f, f.unit === 'g' || f.unit === 'ml' ? 50 : 1) }; },
  instead(el, k) {
    const f = foods().find(f => f.id === el.value); if (!f) return;
    for (const m of meals()) if (m.parts?.[k]) { const parts = {}, q = m.parts[k].q; for (const [x, p] of Object.entries(m.parts)) { const id = x === k ? f.id : x; parts[id] = id === f.id ? asPart(f, (parts[id]?.q ?? 0) + (x === k ? q : p.q)) : p; } Object.assign(nutrition().items[m.id], { parts, ...E.partsTotal(parts), at: now() }); }
    UI.buy = null; put('settings/nutrition');
  },
  bar(el, k) { const v = num(el.value); if (v === null || v > 60) return; if (k) { const bars = { ...gear().bars, [k]: v }; if (v === gear().bar) delete bars[k]; setGear({ bars }); } else setGear({ bar: v }); },
  goal(el, k) { const v = num(el.value); if (v) { D.plan.test[k] = E.attemptsFor(v, ex(k).region); savePlan(); } },
  target(el, k) { const v = num(el.value); if (v === null && el.value.trim()) return false; if (v > (k === 'kcal' ? 15000 : 2000)) return false; setTargets({ [k]: v, ...(k === 'kcal' ? { since: today() } : {}) }); },
  volWeek(el) { UI.volWeek = el.value; }, tplBlock(el) { UI.tplBlock = el.value; }, ciDate(el) { UI.form = {}; UI.ciDate = el.value || null; }, sdate(el) { if (el.value) { const s = session(); s.date = el.value; saveSession(s); } return false; }, shift(el) { UI.shift = el.checked; return false; },
  bname(el, k) { if (el.value.trim()) block(k).name = el.value.trim(); savePlan(); }, bnote(el, k) { block(k).note = el.value.trim(); savePlan(); }, btype(el, k) { const b = block(k), P = D.plan, was = b.type; b.type = el.value; if (el.value === 'deload') { b.template = 'peak'; delete P.templates[k]; } else if (el.value === 'test' || was === 'test' || !P.templates[k]) { delete b.template; const src = P.templates[{ test: 'test', peak: 'peak', size: 'size' }[el.value] ?? 'str']; P.templates[k] = JSON.parse(JSON.stringify(src)); } if (UI.tplBlock === k && !P.templates[k]) UI.tplBlock = null; savePlan(); },
  bstart(el, k) { if (!el.value) return; const d = E.toDay(el.value); moveTo(block(k), d - ((d + 3) % 7) - E.toDay(block(k).start), true); },
  bweeks(el, k) { const b = block(k), v = num(el.value); if (!v || !Number.isInteger(v) || v > 52) return; const n = Math.max(v, usedWeeks(b), 1), by = (n - b.weeks) * 7; moveTo(b, by, false); b.weeks = n; savePlan(); },
  tex(el) { const i = tpl()[+el.dataset.n], from = i.ex, role = i.role; if (tpl().some(x => x !== i && x.ex === el.value && x.role === role)) return; for (const x of tpl()) if (x.ex === from && (x === i || (role !== 'accessory' && ['top', 'backoff'].includes(x.role) && ['top', 'backoff'].includes(role)))) { x.ex = el.value; delete x.pins; } savePlan(); },
  tnum(el) { const v = num(el.value), i = tpl()[+el.dataset.n]; if (v && Number.isInteger(v)) { i[el.dataset.f] = v; if (i.lo > i.hi) i[el.dataset.f === 'lo' ? 'hi' : 'lo'] = v; savePlan(); } },
  tadd(el) { if (el.value && !tpl().some(i => i.ex === el.value && i.role === 'accessory')) { tpl().push({ ex: el.value, role: 'accessory', sets: 3, lo: 10, hi: 12 }); savePlan(); } },
};
function moveTo(b, by, self) { if (!by) return; const from = b.start, shift = $('#shift')?.checked; for (const x of D.plan.blocks) if ((x === b && self) || (shift && x !== b && x.start > from)) x.start = E.fromDay(E.toDay(x.start) + by); savePlan(); }
document.addEventListener('change', e => { const f = C[e.target.dataset?.c]; if (e.target.id === 'restore' && e.target.files[0]) return void restore(e.target.files[0]); if (e.target.dataset.i) return soft(); if (!f || f(e.target, e.target.dataset.k) === false) return; if (e.target.tagName === 'SELECT') e.target.blur(); soft(); });

/* A new version reloads the page: keep the place and any running timer. */
const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ ui: UI }));
const start = d => { UI.on = today(); if (D.ui?.on === today()) { const { on, ...u } = D.ui; Object.assign(UI, u); } if (d?.ui) Object.assign(UI, d.ui); render(); if (UI.restEnd) { restT = setInterval(drawRest, 500); drawRest(); } };
if (hot?.ready) hot.ready(start); else start(hot?.data);
connect();
(async () => { if (HOME) return; try { downloads = await window.claude.use('downloads'); } catch {} if (downloads && UI.tab === 'export') render(); })();
