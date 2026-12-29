// Rules engine. Pure functions only: no DOM, no storage, no clock.
// Section numbers refer to the programme spec (CLAUDE.md).

export const DAYS = [['Push', 0], ['Pull', 1], ['Legs', 2], ['Upper', 4], ['Lower', 5]];
const OFFSET = Object.fromEntries(DAYS);
const DAY_MS = 864e5;

export const roundTo = (x, step) => Math.round((Math.round((x / step) * 1e6) / 1e6)) * step;
export const floorTo = (x, step) => Math.floor(x / step + 1e-6) * step;
export const fmt = n => String(Math.round(n * 100) / 100);
/** Smallest step a weight moves in. Bodyweight moves have no jump of their own. */
export const stepOf = ex => ex.step || ex.inc || 2.5;
const known = v => v !== null && v !== undefined;

/** Dates are 'YYYY-MM-DD' strings, handled in UTC so no clock change can shift them. */
export const toDay = s => Math.round(Date.parse(s + 'T00:00:00Z') / DAY_MS);
export const fromDay = n => new Date(n * DAY_MS).toISOString().slice(0, 10);

/** Section 5: estimated 1RM. Null when reps left is blank. */
export function e1rm(w, reps, rir) {
  if (!known(w) || !known(rir) || !reps) return null;
  return w * (1 + (reps + rir) / 30);
}
/** A made test attempt is a real max, so it counts as itself. */
export const setMax = s => (s.test ? (s.reps > 0 ? s.w : null) : e1rm(s.w, s.reps, s.rir));

/** Every programme week in order, derived from the editable blocks. */
export function weeksOf(plan) {
  const out = [];
  for (const b of [...plan.blocks].sort((a, c) => a.start.localeCompare(c.start)))
    for (let i = 0; i < b.weeks; i++)
      out.push({
        id: b.ids?.[i] ?? `${b.id}-${i + 1}`, block: b, idx: i, type: b.type,
        start: fromDay(toDay(b.start) + 7 * i),
        label: b.type === 'peak' ? `Peak ${i + 1}` : b.weeks > 1 ? `${b.name}, week ${i + 1}` : b.name,
      });
  return out;
}

/** Sessions in training order. Gaps are fine: order comes from the plan, not a count. */
export function ordered(plan, sessions) {
  const at = new Map(weeksOf(plan).map(w => [w.id, w]));
  return Object.values(sessions)
    .filter(s => at.has(s.week) && s.day in OFFSET)
    .map(s => ({ s, week: at.get(s.week), order: toDay(at.get(s.week).start) + OFFSET[s.day] }))
    .sort((a, b) => a.order - b.order);
}

const ROLE_ALT = { top: ['top', 'work'], backoff: ['backoff', 'work'], work: ['work', 'backoff'],
  support: ['support', 'work'], accessory: ['accessory'], test: ['test'] };

/** Past hard sessions of an exercise in a role, newest first. Deload and test weeks never set progression. */
export function pastSets(hist, ex, role, before) {
  const out = [];
  for (let i = hist.length - 1; i >= 0; i--) {
    const h = hist[i];
    if (h.order >= before || h.week.type === 'deload' || h.week.type === 'test') continue;
    for (const r of ROLE_ALT[role] ?? [role]) {
      const sets = h.s.sets.filter(x => x.ex === ex && x.role === r);
      if (sets.length) { out.push({ ...h, sets }); break; }
    }
  }
  return out;
}

const R = (action, weight, reason, ask) => ({ action, weight, reason, ask: ask ?? null });
const missed = s => s.reps === 0 || (known(s.lo) && known(s.reps) && s.reps < s.lo);
const hadMiss = p => p && p.sets.some(missed);

/** Section 5: main lifts in volume, intensity, size and strength blocks. */
export function mainRule(ex, item, past) {
  const last = past[0], w = Math.max(...last.sets.map(s => s.w));
  if (ex.id === 'speed_deadlift') return R('hold', w, 'Speed work holds. Move it fast');
  if (hadMiss(last) && hadMiss(past[1]))
    return R('drop', floorTo(w * 0.95, ex.inc), 'Missed two weeks in a row, so drop 5% and rebuild over 2 to 3 weeks');
  if (hadMiss(last)) return R('hold', w, 'Missed a rep last time, so repeat the weight');
  if (last.sets.some(s => !known(s.rir))) return R('ask', w, 'Reps left is blank, so the weight holds', 'rir');
  const min = Math.min(...last.sets.map(s => s.rir));
  if (min < 1) return R('hold', w, '0 left last time, so repeat the weight');
  if (min >= 3) {
    const add = ex.region === 'lower' && min >= 4 ? ex.inc * 2 : ex.inc;
    return R('add', w + add, `${min} left on ${last.sets.length > 1 ? 'every set' : 'the top set'}, so add ${fmt(add)} kg`);
  }
  if (item.hi > item.lo && last.sets.every(s => s.reps >= item.hi))
    return R('add', w + ex.inc, `Hit ${item.hi} reps with ${min} left, so add ${fmt(ex.inc)} kg`);
  return R('hold', w, `${min} left last time, so hold the weight`);
}

/** Section 5: the peak single. */
export function peakSingleRule(ex, past) {
  const last = past[0], s = last.sets[0], w = s.w;
  if (missed(s) && past[1]?.sets.some(missed)) return R('drop', floorTo(w * 0.95, ex.inc), 'Missed two weeks in a row, so drop 5%');
  if (missed(s)) return R('hold', w, 'Missed last time, so hold the weight');
  if (!known(s.rir)) return R('ask', w, 'Reps left is blank, so the weight holds', 'rir');
  if (s.rir < 1) return R('hold', w, '0 left last time, so hold the weight');
  if (!known(s.fast)) return R('ask', w, `${s.rir} left on ${fmt(w)}. It goes up ${fmt(ex.inc)} kg if the bar moved fast`, 'fast');
  if (!s.fast) return R('hold', w, 'It ground last time, so hold the weight');
  return R('add', w + ex.inc, `${s.rir} left and it moved fast, so add ${fmt(ex.inc)} kg`);
}

/** Section 5: peak back-offs follow the last back-off set. */
export function peakBackoffRule(ex, past) {
  const sets = past[0].sets, s = sets[sets.length - 1];
  if (sets.some(missed)) return R('hold', s.w, 'Missed a rep last time, so hold the weight');
  if (!known(s.rir)) return R('ask', s.w, 'Reps left is blank on the last back-off, so the weight holds', 'rir');
  return s.rir >= 2 ? R('add', s.w + ex.inc, `${s.rir} left on the last back-off, so add ${fmt(ex.inc)} kg`)
    : R('hold', s.w, `${s.rir} left on the last back-off, so hold the weight`);
}

/** Section 5: double progression. */
export function accessoryRule(ex, item, past) {
  const sets = past[0].sets, ws = sets.map(s => s.w).filter(known);
  if (!ws.length) return R('ask', null, 'No weight was logged last time');
  const w = Math.max(...ws), up = roundTo(w + (ex.inc || 0), stepOf(ex)), rirs = sets.map(s => s.rir).filter(known);
  if (item.unit === 'm') return R('hold', w, 'Carries hold unless you change the weight');
  if (!rirs.length) return R('ask', w, 'Reps left is blank, so the weight holds', 'rir');
  const min = Math.min(...rirs), top = sets.every(s => s.reps >= item.hi), clean = sets.every(s => s.reps >= item.lo);
  if (!ex.inc) return R('hold', w, top && min >= 1 ? `Every set hit ${item.hi} with ${min} left, so aim for a rep more` : `Build every set up to ${item.hi} reps`);
  const add = why => R('add', up, `${why}, so go up to ${fmt(up)}`);
  if (min >= 4) return add(`${min} left on every set`);
  if (ex.load === 'bodyweight_plus' && ex.inc) {
    if (clean && min >= 2) return add(`All sets clean with ${min} left`);
  } else if (top && min >= 1) return add(`Every set hit ${item.hi} with ${min} left`);
  if (min === 0) return R('hold', w, 'A set went to 0 left, so hold the weight');
  return R('hold', w, `Get every set to ${item.hi} reps before adding weight`);
}

/** Best recent estimate for a lift, from hard work in the ten weeks before `before`. */
export function bestMax(hist, ex, before) {
  let best = null;
  for (const h of hist) {
    if (h.order >= before || h.order < before - 70 || h.week.type === 'deload') continue;
    for (const s of h.s.sets) if (s.ex === ex && s.role !== 'warmup') {
      const v = setMax(s);
      if (v && (!best || v > best)) best = v;
    }
  }
  return best;
}

/** Section 5: two flagged sessions in a row cut the next seven days' volume by 40%. */
export function fatigueCut(hist, order) {
  const done = hist.filter(h => h.order < order && h.s.done);
  for (let i = done.length - 1; i > 0; i--) {
    if (order - done[i].order > 6) break;
    if (done[i].s.fatigue && done[i - 1].s.fatigue) return true;
  }
  return false;
}

/** Section 5: attempts from a goal. Opener lands at about 90 to 93%. */
export function attemptsFor(goal, region) {
  const r = x => roundTo(x, 2.5);
  return [r(goal * 0.92), r(goal * 0.965), goal, goal + (region === 'lower' ? 5 : 2.5)];
}
export const testWarmup = goal => [[0.4, 5], [0.6, 3], [0.75, 2], [0.85, 1]].map(([p, r]) => [roundTo(goal * p, 2.5), r]);

/** What an attempt's button may do, given the attempts before it. */
export function attemptState(results, i) {
  const prev = results.slice(0, i);
  if (prev.some(r => r && r.reps === 0)) return { open: false, why: 'You missed one. No chasing: stop here for today.' };
  if (prev.some(r => !r)) return { open: false, why: '' };
  if (i === 3 && results[2]?.fast !== true) return { open: false, why: 'Only if attempt 3 moved fast.' };
  return { open: true, why: '' };
}

/** The template for a week and day, with the deload cut applied. */
export function templateFor(plan, week, day) {
  const b = week.block;
  const src = plan.templates[b.template ?? b.id]?.[day] ?? [];
  if (week.type !== 'deload') return src.map(i => ({ ...i }));
  return src.map(i => i.role === 'top' && i.hi < 3 ? { ...i, sets: 1, lo: 3, hi: 3, warm: i.warm?.slice(0, 2) }
    : { ...i, sets: Math.max(1, Math.ceil(i.sets / 2)), warm: i.warm?.slice(0, 2) });
}

/** The whole session: every exercise with its target and the reason for it. Nothing here is stored. */
export function buildSession(plan, sessions, weekId, day) {
  const week = weeksOf(plan).find(w => w.id === weekId);
  if (!week) return null;
  const order = toDay(week.start) + OFFSET[day], hist = ordered(plan, sessions), cut = week.type !== 'deload' && week.type !== 'test' && fatigueCut(hist, order);
  const own = sessions[`${weekId}-${day}`];
  const items = templateFor(plan, week, day).map(it => {
    const planned = it.ex, exId = own?.swaps?.[`${it.ex}|${it.role}`] ?? it.ex, ex = plan.exercises[exId];
    const item = { ...it, planned, ex: exId, key: `${planned}|${it.role}` };
    if (week.type === 'peak' && it.role === 'backoff') item.sets = Math.max(1, 3 - week.idx);
    if (it.role === 'test') {
      const attempts = plan.test[exId];
      return { ...item, attempts, warm: testWarmup(attempts[2]), target: R('plan', attempts[2], 'Attempt 3 is the goal') };
    }
    const past = pastSets(hist, exId, it.role, order), last = past[0];
    item.prev = last ? { sets: last.sets, week: last.week.label, id: last.s.id } : null;
    let t;
    const pin = exId === planned ? it.pins?.[weekId] : undefined;
    if (known(pin)) t = R('plan', pin, 'Set in your plan');
    else if (!last) t = startFrom(hist, ex, item, order, 'No history for this yet');
    else if (week.type === 'deload' || it.light) {
      const w = Math.max(...last.sets.map(s => s.w ?? 0));
      t = R('deload', w ? roundTo(w * 0.7, stepOf(ex)) : last.sets[0].w, `About 70% of ${fmt(w)}`);
    } else {
      const avg = last.sets.reduce((a, s) => a + (s.reps ?? 0), 0) / last.sets.length;
      const newRange = last.week.block.id !== week.block.id && it.unit !== 'm' && !ex.load.startsWith('bodyweight') && (avg > it.hi * 1.25 || avg < it.lo * 0.75);
      const main = ex.tier === 'main';
      if (newRange) t = startFrom(hist, ex, item, order, 'New rep range');
      else if (week.type === 'peak' && main && it.role === 'top') t = peakSingleRule(ex, past);
      else if (week.type === 'peak' && main) t = peakBackoffRule(ex, past);
      else if (week.type === 'peak' && it.role !== 'accessory') t = R('hold', Math.max(...last.sets.map(s => s.w)), 'Support lifts hold while you peak');
      else if (main || it.role !== 'accessory') t = mainRule(ex, item, past);
      else t = accessoryRule(ex, item, past);
      if (t.ask) t.ask = { kind: t.ask, id: last.s.id, ex: exId, role: last.sets[0].role };
    }
    if (cut && it.role !== 'top') { item.sets = Math.max(1, Math.round(item.sets * 0.6)); item.cut = true; }
    if (it.warm && known(t.weight) && it.warmFor) {
      const k = t.weight / it.warmFor;
      item.warm = it.warm.map(([w, r]) => [Math.max(20, floorTo(w * k, 2.5)), r]);
    }
    return { ...item, target: t };
  });
  return { week, day, items, cut };
}

function startFrom(hist, ex, item, order, why) {
  const max = ex.load.startsWith('bodyweight') ? null : bestMax(hist, ex.id, order);
  if (max) {
    const w = floorTo(max / (1 + (item.hi + 2) / 30), stepOf(ex));
    return R('start', w, `${why}: ${item.hi} reps with 2 left from an estimated max of ${Math.round(max)}`);
  }
  return R('ask', ex.load === 'bodyweight' ? 0 : null, `${why}. Pick a weight that leaves 2 reps at ${item.hi}`);
}

/** Hard sets per muscle in a week: first muscle listed counts 1, the others a half. */
export function volume(plan, sessions, weekId) {
  const out = {};
  for (const s of Object.values(sessions)) if (s.week === weekId)
    for (const x of s.sets) {
      if (x.role === 'warmup' || x.unit === 'm' || !x.reps || (known(x.rir) && x.rir > 4)) continue;
      (plan.exercises[x.ex]?.muscles ?? []).forEach((m, i) => { out[m] = (out[m] ?? 0) + (i ? 0.5 : 1); });
    }
  return out;
}

/** Best estimate per week for a lift; weeks with nothing to go on are left out. */
export function maxTrend(plan, sessions, ex) {
  const by = new Map();
  for (const h of ordered(plan, sessions)) for (const s of h.s.sets) {
    if (s.ex !== ex || s.role === 'warmup') continue;
    const v = setMax(s);
    if (v && v > (by.get(h.week.id)?.v ?? 0)) by.set(h.week.id, { week: h.week, v, set: s });
  }
  return [...by.values()];
}

/** Average reps left per week on the four main lifts' working sets, plus how many sets were blank. */
export function rirTrend(plan, sessions) {
  const by = new Map();
  for (const h of ordered(plan, sessions)) for (const s of h.s.sets) {
    if (s.role === 'warmup' || s.test || plan.exercises[s.ex]?.tier !== 'main') continue;
    const e = by.get(h.week.id) ?? by.set(h.week.id, { week: h.week, sum: 0, n: 0, blank: 0 }).get(h.week.id);
    if (known(s.rir)) { e.sum += s.rir; e.n++; } else e.blank++;
  }
  return [...by.values()].map(e => ({ week: e.week, avg: e.n ? e.sum / e.n : null, n: e.n, blank: e.blank }));
}

/** Section 1: weekly bodyweight averages, and the 200 kcal prompt after three weeks outside 0.25 to 0.5 kg. */
export function bodyweight(checkins) {
  const by = new Map();
  for (const c of checkins) if (c.kg) {
    const d = toDay(c.date), wk = d - ((d + 3) % 7);
    (by.get(wk) ?? by.set(wk, []).get(wk)).push(c.kg);
  }
  const weeks = [...by].sort((a, b) => a[0] - b[0]).map(([d, v]) => ({ d, start: fromDay(d), avg: v.reduce((a, b) => a + b) / v.length, n: v.length }));
  weeks.forEach((w, i) => { const p = weeks[i - 1]; w.gain = p ? (w.avg - p.avg) / ((w.d - p.d) / 7) : null; });
  const last = weeks.slice(-3), full = last.length === 3 && last.every(w => w.gain !== null);
  const kcal = full && last.every(w => w.gain > 0.5) ? -200 : full && last.every(w => w.gain < 0.25) ? 200 : 0;
  return { weeks, kcal };
}

const setText = s => `${s.w === null ? '?' : fmt(s.w)}x${s.reps}${s.unit === 'm' ? 'm' : ''}${known(s.rir) ? ` [${s.rir}]` : s.role === 'warmup' ? '' : ' [blank]'}${s.fast === true ? ' fast' : s.fast === false ? ' slow' : ''}${s.test && !s.reps ? ' missed' : ''}`;
/** Group a session's sets by exercise and role, in the order logged. */
export function groups(session) {
  const g = new Map();
  for (const s of session.sets) { const k = `${s.ex}|${s.role}`; (g.get(k) ?? g.set(k, []).get(k)).push(s); }
  return [...g].map(([key, sets]) => ({ key, ex: sets[0].ex, role: sets[0].role, sets: sets.sort((a, b) => a.n - b.n) }));
}
export function toMarkdown(plan, sessions, checkins, weekIds) {
  const L = ['# Training log', '', 'Weights in kg. Reps left in [brackets].'];
  for (const w of weeksOf(plan)) if (weekIds.includes(w.id)) {
    L.push('', `## ${w.label} (from ${w.start})`);
    for (const h of ordered(plan, sessions)) if (h.week.id === w.id) {
      const s = h.s;
      L.push('', `### ${s.day}${s.date ? ` ${s.date}` : ''}`, '');
      if (s.twinge) L.push('- Back twinged, gated lifts skipped');
      if (s.fatigue) L.push('- Bar speed dropped or joints ached');
      const named = k => plan.exercises[k.split('|')[0]]?.name ?? k;
      for (const g of groups(s)) L.push(`- ${plan.exercises[g.ex]?.name ?? g.ex} (${g.role}): ${g.sets.map(setText).join(', ')}`);
      for (const t of new Set(s.sets.filter(x => x.note).map(x => `- Note on ${plan.exercises[x.ex]?.name ?? x.ex}: ${x.note}`))) L.push(t);
      for (const [k, t] of Object.entries(s.exNotes ?? {})) if (t) L.push(`- Note on ${named(k)}: ${t}`);
      if (s.notes) L.push('', `Notes: ${s.notes}`);
    }
    const end = fromDay(toDay(w.start) + 7), c = checkins.filter(c => c.date >= w.start && c.date < end);
    if (c.length) L.push('', 'Check-ins:', ...c.map(c => `- ${c.date}: ${c.kg ? `${c.kg} kg` : 'no weight'}${c.sleep ? `, ${c.sleep} h sleep` : ''}${c.notes ? `, ${c.notes}` : ''}`));
  }
  return L.join('\n') + '\n';
}
export function toCsv(plan, sessions, weekIds) {
  const q = v => { v = v ?? ''; if (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) v = `'${v}`; return /[",\n\r]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v; };
  const rows = [['week', 'day', 'date', 'exercise_id', 'exercise', 'role', 'set_no', 'weight_kg', 'reps', 'unit', 'reps_left', 'fast', 'note']];
  for (const h of ordered(plan, sessions)) if (weekIds.includes(h.week.id))
    for (const s of h.s.sets) rows.push([h.s.week, h.s.day, h.s.date, s.ex, plan.exercises[s.ex]?.name, s.role, s.n, s.w, s.reps, s.unit ?? 'reps', s.rir, s.fast, s.note]);
  return rows.map(r => r.map(q).join(',')).join('\n') + '\n';
}

/** Same text for the same data, whatever order the keys arrive in. */
export function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join()}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join()}}`;
  return JSON.stringify(v) ?? 'null';
}
const setKey = s => `${s.ex}|${s.role}|${s.n}`;
/**
 * Combine two copies of a session, such as a phone that was offline and a laptop.
 * Every set is kept: the newer edit of the same set wins, and a set only goes if it was removed after its last edit.
 * On a tie, `a` wins.
 */
export function mergeSession(a, b) {
  if (!a || !b) return a ?? b;
  const [hi, lo] = (b.at ?? 0) > (a.at ?? 0) ? [b, a] : [a, b], gone = { ...lo.gone }, sets = new Map();
  for (const [k, t] of Object.entries(hi.gone ?? {})) gone[k] = Math.max(t, gone[k] ?? 0);
  for (const s of [...hi.sets, ...lo.sets]) { const k = setKey(s), old = sets.get(k); if (!old || (s.at ?? 0) > (old.at ?? 0)) sets.set(k, s); }
  for (const [k, t] of Object.entries(gone)) if (sets.has(k)) { if ((sets.get(k).at ?? 0) <= t) sets.delete(k); else delete gone[k]; }
  const out = { ...lo, ...hi, sets: [...sets.values()] };
  if (Object.keys(gone).length) out.gone = gone; else delete out.gone;
  return out;
}
export const removeSet = (s, set, at) => { s.sets = s.sets.filter(x => x !== set); s.gone = { ...s.gone, [setKey(set)]: at }; };
/** The newer of two whole documents; `a` on a tie. */
export const newer = (a, b) => !a || !b ? a ?? b : (b.at ?? 0) > (a.at ?? 0) ? b : a;

/* ---------- Food ---------- */
/** Merge two copies of a food document entry by entry. Removed entries stay behind marked `gone`, so they can't come back. */
export function mergeFood(a, b) {
  if (!a || !b) return a ?? b;
  const [hi, lo] = (b.at ?? 0) > (a.at ?? 0) ? [b, a] : [a, b], items = { ...lo.items };
  for (const [k, v] of Object.entries(hi.items ?? {})) items[k] = newer(v, items[k]);
  const targets = newer(hi.targets, lo.targets);
  return { ...lo, ...hi, items, ...(targets ? { targets } : {}) };
}
export const MACROS = ['kcal', 'protein', 'carbs', 'fat'];
export const macroKcal = f => (f.protein ?? 0) * 4 + (f.carbs ?? 0) * 4 + (f.fat ?? 0) * 9;
export const eaten = day => Object.entries(day?.items ?? {}).map(([id, v]) => ({ id, ...v })).filter(v => !v.gone).sort((a, b) => a.made - b.made || a.id.localeCompare(b.id));
/** What a day adds up to. Each entry holds one portion's numbers and `n`, how many portions. */
export const dayTotal = day => Object.fromEntries(MACROS.map(m => [m, eaten(day).reduce((t, v) => t + (v[m] ?? 0) * (v.n ?? 1), 0)]));
const r1 = v => Math.round(v * 10) / 10;
/** What a meal's ingredients add up to. Each part holds numbers per gram, ml or piece and `q`, its amount; `amounts` can stand in for those. */
export const partsTotal = (parts, amounts = {}) => Object.fromEntries(MACROS.map(m => { const t = Object.entries(parts).reduce((a, [k, p]) => a + (p[m] ?? 0) * (amounts[k] ?? p.q), 0); return [m, m === 'kcal' ? Math.round(t) : r1(t)]; }));
/** Average intake per logged day for each Monday week, leaving out `skip` (today, which isn't finished) and days under half of `target`, which were only partly logged. */
export function intake(food, skip, target = 0) {
  const by = new Map();
  for (const f of Object.values(food)) if (f.date !== skip && eaten(f).length && dayTotal(f).kcal >= (target ?? 0) / 2) { const d = toDay(f.date), wk = d - ((d + 3) % 7); (by.get(wk) ?? by.set(wk, []).get(wk)).push(dayTotal(f)); }
  return [...by].sort((a, b) => a[0] - b[0]).map(([d, v]) => ({ d, start: fromDay(d), n: v.length, ...Object.fromEntries(MACROS.map(m => [m, v.reduce((t, x) => t + x[m], 0) / v.length])) }));
}

/* ---------- Plates ---------- */
export const PLATES = [20, 10, 5, 2.5, 1.25];
/** The plates for each side of a bar: the fewest that make the weight exactly, biggest first. If none do, the closest load below it. Null when the weight is under the bar. */
export function plateLoad(weight, bar = 20, plates = PLATES) {
  const U = 8, side = Math.floor((weight - bar) / 2 * U + 1e-6); if (!(side >= 0) || side > 4000) return null;
  const sizes = [...new Set(plates)].filter(p => p > 0 && Number.isInteger(p * U)).sort((a, b) => b - a), best = [0], from = [];
  for (let u = 1; u <= side; u++) { best[u] = Infinity; for (const p of sizes) if (p * U <= u && best[u - p * U] + 1 < best[u]) { best[u] = best[u - p * U] + 1; from[u] = p; } }
  let u = side; while (best[u] === Infinity) u--;
  const total = bar + u / U * 2, out = []; while (u) { out.push(from[u]); u -= from[u] * U; }
  return { side: out, total, exact: Math.abs(total - weight) < 1e-6 };
}

/* ---------- Calendar ---------- */
/** What happened or is planned on each date from `from` to `to`: Map(date -> [{id, week, day, state}]).
    done: logged, on a known date. about: logged that week, but the exact day wasn't recorded, so it sits on its planned day.
    part: started. planned: still to come. missed: its day has passed with nothing logged. */
export function calendar(plan, sessions, from, to, today) {
  const out = new Map(), add = (date, v) => { if (date >= from && date <= to) (out.get(date) ?? out.set(date, []).get(date)).push(v); };
  for (const w of weeksOf(plan)) for (const [day, o] of DAYS) {
    const id = `${w.id}-${day}`, s = sessions[id], on = fromDay(toDay(w.start) + o), v = { id, week: w, day };
    if (s?.sets.length) add(s.date ?? on, { ...v, state: s.done ? (s.date ? 'done' : 'about') : 'part' });
    else if (plan.templates[w.block.template ?? w.block.id]?.[day]?.length) add(on, { ...v, state: on < today ? 'missed' : 'planned' });
  }
  return out;
}
/** The dates shown for a month: whole Monday weeks. */
export function monthDays(month) {
  const a = toDay(`${month}-01`), [y, m] = month.split('-').map(Number), end = Math.round(Date.UTC(y, m, 1) / 864e5), out = [];
  for (let d = a - ((a + 3) % 7); d < end || out.length % 7; d++) out.push(fromDay(d));
  return out;
}

/* ---------- New bests ---------- */
/** Every set that beat all earlier sessions, in training order. An exercise's first session sets the mark, so it holds none.
    weight: heaviest yet. max: best estimated max yet (main lifts, sets with reps left only). reps: most reps yet at a weight used before. */
export function records(plan, sessions) {
  const best = new Map(), out = [];
  for (const h of ordered(plan, sessions)) {
    const met = new Set();
    for (const s of h.s.sets) {
      if (s.role === 'warmup' || !(s.reps > 0) || !known(s.w) || /speed/.test(s.ex)) continue;
      if (!best.has(s.ex)) { best.set(s.ex, { w: -1, max: 0, reps: new Map() }); met.add(s.ex); }
      const b = best.get(s.ex), v = plan.exercises[s.ex]?.tier === 'main' ? setMax(s) : null, atLeast = Math.max(0, ...[...b.reps].filter(([w]) => w >= s.w).map(([, r]) => r));
      const kind = met.has(s.ex) ? null : s.w > b.w ? 'weight' : v && b.max && v > b.max + .5 ? 'max' : s.unit !== 'm' && b.reps.has(s.w) && s.reps > atLeast ? 'reps' : null;
      if (kind) out.push({ id: h.s.id, week: h.week, day: h.s.day, date: h.s.date ?? null, set: s, ex: s.ex, kind, now: kind === 'weight' ? s.w : kind === 'max' ? v : s.reps, was: kind === 'weight' ? b.w : kind === 'max' ? b.max : atLeast });
      b.w = Math.max(b.w, s.w); b.max = Math.max(b.max, v ?? 0); b.reps.set(s.w, Math.max(b.reps.get(s.w) ?? 0, s.reps));
    }
  }
  return out;
}

/* ---------- Shopping ---------- */
/** What to buy for `counts` portions of each meal, in whole packs. Ingredients with no pack size are listed without a price. */
export function shopping(meals, counts, pantry) {
  const need = new Map();
  for (const m of meals) for (const [k, p] of Object.entries(m.parts ?? {})) if (counts[m.id] > 0 && p.q > 0) need.set(k, { k, p, q: (need.get(k)?.q ?? 0) + p.q * counts[m.id] });
  return [...need.values()].map(({ k, p, q }) => { const i = pantry[k], packs = i?.pack ? Math.ceil(q / i.pack - 1e-9) : null; return { k, name: i?.name ?? p.name, unit: p.unit, q, packs, cost: known(packs) && known(i.price) ? packs * i.price : null }; });
}
export const mealCost = (parts, pantry) => Object.entries(parts ?? {}).reduce((t, [k, p]) => t + (pantry[k]?.pack ? p.q * (pantry[k].price ?? 0) / pantry[k].pack : 0), 0);
