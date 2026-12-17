// Pure gym logic: no DOM. Loaded by index.html and by test.js.
const L = {};

L.uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
L.DEFAULT_REST = 165; // 2:45

L.round = (kg, step = 2.5) => Math.round(kg / step) * step;

// Does this set count toward PRs, "last time" and volume?
L.counted = (s, ex) => s.done && (s.tag !== 'warm' || !!ex.countWarm);
L.e1rm = s => s.kg * (1 + s.reps / 30); // Epley

// Finished sessions for one exercise, newest first.
L.history = (state, exId) => state.workouts
  .filter(w => w.end)
  .map(w => ({ w, e: w.entries.find(e => e.exId === exId) }))
  .filter(x => x.e)
  .sort((a, b) => b.w.start - a.w.start);

L.last = (state, exId) => (L.history(state, exId)[0] || {}).e || null;

L.records = (state, ex) => {
  let maxKg = 0, best = null;
  for (const { e } of L.history(state, ex.id))
    for (const s of e.sets) if (L.counted(s, ex) && s.reps > 0) {
      if (s.kg > maxKg) maxKg = s.kg;
      if (!best || L.e1rm(s) > L.e1rm(best)) best = s;
    }
  return { maxKg, best };
};

// A set is a PR if it beats every earlier counted set (history + earlier sets today).
L.isPR = (state, ex, entry, set) => {
  const r = L.records(state, ex);
  if (!r.best) return false; // first time doing it: nothing to beat
  let maxKg = r.maxKg, bestE = L.e1rm(r.best);
  for (const s of entry.sets) {
    if (s === set) break;
    if (L.counted(s, ex) && s.reps > 0) { maxKg = Math.max(maxKg, s.kg); bestE = Math.max(bestE, L.e1rm(s)); }
  }
  return L.counted(set, ex) && set.reps > 0 && (set.kg > maxKg || L.e1rm(set) > bestE + 1e-9);
};

// Re-mark the PR badges of one exercise across its history, oldest first, after a past set was corrected.
// Same rule as isPR: beat every earlier counted set; the first session has nothing to beat.
L.rePR = (state, ex) => {
  let maxKg = 0, bestE = 0, any = false;
  for (const { e } of L.history(state, ex.id).reverse()) {
    const first = !any;
    for (const s of e.sets) {
      const c = L.counted(s, ex) && s.reps > 0;
      s.pr = !first && c && (s.kg > maxKg || L.e1rm(s) > bestE + 1e-9);
      if (c) { maxKg = Math.max(maxKg, s.kg); bestE = Math.max(bestE, L.e1rm(s)); any = true; }
    }
  }
};

// After any change that can move a PR (tick, untick, set type, a fixed number, a deleted workout):
// re-mark the exercise's history, then every ticked set of it in today's workout.
L.markPRs = (state, ex) => {
  L.rePR(state, ex);
  if (state.active) for (const a of state.active.entries) if (a.exId === ex.id) for (const x of a.sets) x.pr = x.done && L.isPR(state, ex, a, x);
};

// The set to do next: the first open set in the exercise ticked last, else in the ones after it, then before it.
L.nextSet = (entries, from = 0) => {
  for (let k = 0; k < entries.length; k++) {
    const i = (from + k) % entries.length, e = entries[i];
    const j = e.cardio ? -1 : e.sets.findIndex(s => !s.done);
    if (j >= 0) return { i, j };
  }
  return null;
};

const isWork = s => s.tag === 'work' || s.tag === 'fail';

// Next weight: top of rep range on every working set -> + increment.
L.suggest = (state, item, ex) => {
  const last = L.last(state, item.exId);
  if (!last) return null;
  const work = last.sets.filter(s => s.done && isWork(s));
  if (!work.length) return null;
  const top = Math.max(...work.map(s => s.kg));
  const hi = Math.max(item.repMin, item.repMax); // a range typed the wrong way round still works
  const up = work.length >= item.sets && work.every(s => s.reps >= hi);
  return { kg: up ? top + ex.inc : top, up };
};

L.newCardio = () => ({ min: '', km: '', level: '', kcal: '', photo: null });

// Build a workout entry from a routine item, pre-filled from last time.
L.prefill = (state, item, ex) => {
  const entry = { exId: ex.id, rest: item.rest || ex.rest || L.DEFAULT_REST, sets: [] };
  if (ex.kind === 'cardio') { entry.cardio = L.newCardio(); return entry; }
  const sug = L.suggest(state, item, ex);
  const last = L.last(state, item.exId);
  const lastWork = last ? last.sets.filter(s => s.done && isWork(s)) : [];
  const kg = sug ? sug.kg : 0, lo = Math.min(item.repMin, item.repMax);
  entry.up = !!(sug && sug.up);
  for (const w of item.warmups || [])
    entry.sets.push({ kg: L.round(kg * w.pct / 100, ex.inc || 2.5), reps: w.reps, tag: 'warm', done: false, pct: w.pct });
  for (let i = 0; i < item.sets; i++)
    entry.sets.push({ kg, reps: entry.up || !lastWork[i] ? lo : lastWork[i].reps, tag: 'work', done: false });
  return entry;
};

// Set j's weight just changed from old. Planned warm-ups follow the first working set, and later
// unticked sets of the same type that still had the old weight follow it. Returns the changed indexes.
L.follow = (entry, j, old, step) => {
  const s = entry.sets[j], first = entry.sets.find(x => x.tag !== 'warm'), out = [];
  entry.sets.forEach((x, k) => {
    if (x.done || k === j) return;
    if (s === first && x.tag === 'warm' && x.pct) x.kg = L.round(s.kg * x.pct / 100, step);
    else if (k > j && s.tag !== 'warm' && x.tag === s.tag && x.kg === old) x.kg = s.kg;
    else return;
    out.push(k);
  });
  return out;
};

// The routine after the last one finished, in home-screen order.
L.nextRoutine = state => {
  const done = state.workouts.filter(w => w.end).sort((a, b) => b.start - a.start);
  const i = done.length ? state.routines.findIndex(r => r.id === done[0].routineId) : -1;
  return state.routines[(i + 1) % state.routines.length] || null;
};

// What Finish keeps: ticked sets only, and only exercises with something logged,
// so "last time" never points at a skipped exercise.
L.finishEntries = entries => entries
  .map(e => ({ exId: e.exId, sets: e.sets.filter(s => s.done).map(({ kg, reps, tag, pr }) => ({ kg, reps, tag, done: true, pr: !!pr })), ...(e.cardio ? { cardio: e.cardio } : {}) }))
  .filter(e => e.sets.length || (e.cardio && Object.values(e.cardio).some(Boolean)));

// Swap entry i for a new one. An exercise with anything logged stays, and the new one goes right after it.
L.swap = (entries, i, entry) => {
  const logged = L.finishEntries([entries[i]]).length > 0;
  entries.splice(logged ? i + 1 : i, logged ? 0 : 1, entry);
};

// Every cardio entry with a photo, in finished workouts and the one in progress.
L.photos = st => [...st.workouts, ...(st.active ? [st.active] : [])].flatMap(w => w.entries).map(e => e.cardio).filter(c => c && c.photo);

L.volume = (w, exById) => w.entries.reduce((t, e) => {
  const ex = exById[e.exId];
  return t + (ex ? e.sets.filter(s => L.counted(s, ex)).reduce((a, s) => a + s.kg * s.reps, 0) * (ex.perDb ? 2 : 1) : 0);
}, 0);

L.mondayOf = ts => { const d = new Date(ts); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };

// Finished workouts per day this week, Mon..Sun.
L.weekCounts = (workouts, now) => {
  const mon = L.mondayOf(now), out = [0, 0, 0, 0, 0, 0, 0];
  for (const w of workouts) if (w.end && L.mondayOf(w.start) === mon) out[(new Date(w.start).getDay() + 6) % 7]++;
  return out;
};

// Exercise search. Every word typed must start a word of the name or of a nickname ("rdl", "lat pull"; "row" skips "narrow").
// Yours come first. A library row that is already yours (its name or a nickname is your exercise's name) is left out,
// and lends yours its nicknames, so "rdl" finds your "Romanian deadlift".
// lib rows: [name, muscle, equipment, type 0/1 per dumbbell/2 cardio, "nick|nick"]. Returns { mine: [exercise], lib: [{ r, nick }] }, best first.
L.words = s => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
L.find = (query, mine, lib) => {
  const q = L.words(query), out = { mine: [], lib: [] };
  if (!q.length) return out;
  const names = r => [r[0], ...r[4].split('|').filter(Boolean)];
  const hit = ns => ns.findIndex(n => { const ws = L.words(n); return q.every(t => ws.some(w => w.startsWith(t))); });
  const byName = new Map();
  for (const r of lib) for (const n of names(r)) if (!byName.has(n.toLowerCase())) byName.set(n.toLowerCase(), r);
  const owned = new Set(), m = [];
  for (const e of mine) {
    const r = byName.get(e.name.toLowerCase());
    if (r) owned.add(r);
    const k = hit([e.name, ...(r ? names(r) : [])]);
    if (k >= 0) m.push({ e, k: k ? 1 : 0 });
  }
  const l = [];
  for (const r of lib) {
    if (owned.has(r)) continue;
    const ns = names(r), k = hit(ns);
    if (k >= 0) l.push({ r, nick: k ? ns[k] : '', k: k ? 1 : 0 });
  }
  // A name match beats a nickname match; then the shorter (plainer) name first.
  const by = f => (a, b) => a.k - b.k || f(a).length - f(b).length || f(a).localeCompare(f(b));
  out.mine = m.sort(by(x => x.e.name)).map(x => x.e);
  out.lib = l.sort(by(x => x.r[0])).map(({ r, nick }) => ({ r, nick }));
  return out;
};

// Restore guard: reject anything that isn't one of our backups.
L.validate = s => !!s && Array.isArray(s.exercises) && Array.isArray(s.routines) && Array.isArray(s.workouts)
  && s.exercises.every(e => e && typeof e.id === 'string' && typeof e.name === 'string');

// Starter exercises with a dumbbell in each hand: weight is logged per dumbbell.
L.PAIRED = 'Dumbbell bench press,Incline dumbbell press,Dumbbell shoulder press,Lateral raise,Dumbbell row,Dumbbell curl,Hammer curl,Dumbbell fly,Bulgarian split squat,Dumbbell lunge,Rear delt fly';

L.starter = () => {
  const bb = 'Bench press,Incline bench press,Overhead press,Back squat,Front squat,Deadlift,Romanian deadlift,Barbell row,Hip thrust,Barbell curl,Close-grip bench press';
  const db = L.PAIRED + ',Goblet squat,Overhead triceps extension';
  const mc = 'Lat pulldown,Seated cable row,Leg press,Leg extension,Leg curl,Calf raise,Chest press machine,Pec deck,Cable fly,Triceps pushdown,Face pull,Cable curl,Hack squat,Shoulder press machine,Pull-up,Chin-up,Dip,Push-up';
  const cardio = 'Treadmill,Bike,Rower,Cross-trainer,Stair climber';
  const paired = L.PAIRED.split(',');
  const mk = (names, kind, inc) => names.split(',').map(name => ({ id: L.uid(), name, kind, inc, rest: L.DEFAULT_REST, countWarm: false, perDb: paired.includes(name) }));
  return [...mk(bb, 'strength', 2.5), ...mk(db, 'strength', 2.5), ...mk(mc, 'strength', 2.5), ...mk(cardio, 'cardio', 0)];
};

// Older data has no perDb flag: tick it for the paired-dumbbell starter names, once. Returns true if anything changed.
L.migrate = state => {
  const paired = L.PAIRED.split(','), old = state.exercises.filter(e => !('perDb' in e));
  for (const e of old) e.perDb = paired.includes(e.name);
  return old.length > 0;
};

L.fresh = () => ({ v: 1, exercises: L.starter(), routines: [], workouts: [], active: null, lastBackup: 0 });

if (typeof module !== 'undefined') module.exports = L;
