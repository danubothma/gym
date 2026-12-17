// Self-check for logic.js: node test.js
const assert = require('assert');
const L = require('./logic.js');

const bench = { id: 'b', name: 'Bench', kind: 'strength', inc: 2.5, rest: 165, countWarm: false };
const db = { id: 'd', name: 'DB curl', kind: 'strength', inc: 1, rest: 90, countWarm: true };
const item = { exId: 'b', sets: 3, repMin: 8, repMax: 10, rest: 165, warmups: [{ pct: 50, reps: 10 }, { pct: 75, reps: 5 }] };
const set = (kg, reps, tag = 'work') => ({ kg, reps, tag, done: true });
const wk = (start, sets, exId = 'b') => ({ id: 'w' + start, start, end: start + 3600e3, entries: [{ exId, sets }] });

// rounding
assert.strictEqual(L.round(31.2), 30);
assert.strictEqual(L.round(33.7), 32.5);

// no history: zero weight, rep min, warm-ups planned
let s = { exercises: [bench], workouts: [] };
let e = L.prefill(s, item, bench);
assert.strictEqual(e.sets.length, 5);
assert.deepStrictEqual(e.sets.map(x => x.tag), ['warm', 'warm', 'work', 'work', 'work']);
assert.strictEqual(e.sets[2].reps, 8);

// missed top of range: same weight, last reps carried
s.workouts = [wk(1000, [set(20, 10, 'warm'), set(60, 10), set(60, 9), set(60, 8)])];
e = L.prefill(s, item, bench);
assert.strictEqual(e.up, false);
assert.deepStrictEqual(e.sets.map(x => x.kg), [30, 45, 60, 60, 60]);
assert.deepStrictEqual(e.sets.slice(2).map(x => x.reps), [10, 9, 8]);

// hit top on every set: +2.5, reps reset to min, warm-ups follow (50% of 62.5 = 31.25 -> 32.5)
s.workouts.push(wk(2000, [set(60, 10), set(60, 10), set(60, 11)]));
e = L.prefill(s, item, bench);
assert.strictEqual(e.up, true);
assert.deepStrictEqual(e.sets.map(x => x.kg), [32.5, 47.5, 62.5, 62.5, 62.5]);
assert.strictEqual(e.sets[2].reps, 8);

// unfinished sets and drop sets don't trigger the bump
s.workouts.push(wk(3000, [set(62.5, 10), set(62.5, 10), { kg: 62.5, reps: 10, tag: 'work', done: false }]));
assert.strictEqual(L.suggest(s, item, bench).up, false);

// warm-ups ignored for records unless the exercise counts them
s = { exercises: [bench], workouts: [wk(1000, [set(100, 1, 'warm'), set(60, 8)])] };
assert.strictEqual(L.records(s, bench).maxKg, 60);
s = { exercises: [db], workouts: [wk(1000, [set(20, 1, 'warm'), set(14, 10)], 'd')] };
assert.strictEqual(L.records(s, db).maxKg, 20);

// PRs: none on first time; heavier or better e1RM beats history and earlier sets today
s = { exercises: [bench], workouts: [] };
let entry = { exId: 'b', sets: [set(60, 8)] };
assert.strictEqual(L.isPR(s, bench, entry, entry.sets[0]), false);
s.workouts = [wk(1000, [set(60, 8)])];
entry = { exId: 'b', sets: [set(60, 8), set(62.5, 5), set(62.5, 5), set(60, 9)] };
assert.strictEqual(L.isPR(s, bench, entry, entry.sets[0]), false);
assert.strictEqual(L.isPR(s, bench, entry, entry.sets[1]), true);
assert.strictEqual(L.isPR(s, bench, entry, entry.sets[2]), false);
assert.strictEqual(L.isPR(s, bench, entry, entry.sets[3]), true); // 60x9 e1RM 78 > 62.5x5 72.9

// volume counts done, counted sets only
const w = { entries: [{ exId: 'b', sets: [set(20, 10, 'warm'), set(60, 8), { kg: 60, reps: 8, tag: 'work', done: false }] }] };
assert.strictEqual(L.volume(w, { b: bench }), 480);

// week: Monday start
const sat = new Date(2026, 11, 12, 10).getTime(), mon = new Date(2026, 11, 7, 10).getTime(), prevSun = new Date(2026, 11, 6, 10).getTime();
assert.deepStrictEqual(L.weekCounts([wk(mon, []), wk(sat, []), wk(prevSun, [])], new Date(2026, 11, 13, 12).getTime()), [1, 0, 0, 0, 0, 1, 0]);

// cardio entry
const tm = { id: 't', name: 'Treadmill', kind: 'cardio', inc: 0 };
assert.ok(L.prefill({ workouts: [] }, { exId: 't', sets: 0 }, tm).cardio);

// finish keeps ticked sets only, drops skipped exercises, keeps any logged cardio
const kept = L.finishEntries([
  { exId: 'b', rest: 165, sets: [{ kg: 60, reps: 8, tag: 'work', done: true, pr: true, pct: 50 }, { kg: 60, reps: 8, tag: 'work', done: false }] },
  { exId: 'x', rest: 165, sets: [{ kg: 20, reps: 10, tag: 'work', done: false }] },
  { exId: 't', rest: 165, sets: [], cardio: { min: '', km: '', level: '8', kcal: '210', photo: null } },
  { exId: 'r', rest: 165, sets: [], cardio: L.newCardio() },
]);
assert.deepStrictEqual(kept.map(e => e.exId), ['b', 't']);
assert.deepStrictEqual(kept[0].sets, [{ kg: 60, reps: 8, tag: 'work', done: true, pr: true }]);
assert.strictEqual(L.finishEntries([{ exId: 'b', rest: 165, sets: [{ kg: 60, reps: 8, tag: 'work', done: false }] }]).length, 0);

// typing a weight: warm-ups follow the first working set, later sets with the old weight follow
let fe = L.prefill({ workouts: [] }, item, bench); // W W 0 0 0
fe.sets[2].kg = 60;
assert.deepStrictEqual(L.follow(fe, 2, 0, 2.5), [0, 1, 3, 4]);
assert.deepStrictEqual(fe.sets.map(x => x.kg), [30, 45, 60, 60, 60]);
fe.sets[4].done = true; fe.sets[3].kg = 65; // change set 2: ticked set 3 and set 1 stay
assert.deepStrictEqual(L.follow(fe, 3, 60, 2.5), []);
assert.deepStrictEqual(fe.sets.map(x => x.kg), [30, 45, 60, 65, 60]);
fe.sets.push({ kg: 40, reps: 10, tag: 'drop', done: false }); fe.sets[2].kg = 62.5; // drop set keeps its weight
L.follow(fe, 2, 60, 2.5);
assert.deepStrictEqual(fe.sets.map(x => x.kg), [32.5, 47.5, 62.5, 65, 60, 40]);

// dumbbells: warm-ups round to the dumbbell step
const dbItem = { exId: 'd', sets: 3, repMin: 8, repMax: 12, warmups: [{ pct: 50, reps: 10 }] };
const dbEx = { ...db, inc: 2 };
let de = L.prefill({ workouts: [wk(1000, [set(22, 12), set(22, 12), set(22, 12)], 'd')] }, dbItem, dbEx);
assert.deepStrictEqual(de.sets.map(x => x.kg), [12, 24, 24, 24]);

// a rep range typed the wrong way round behaves like the right one
const inv = { ...item, repMin: 10, repMax: 8 };
s = { exercises: [bench], workouts: [wk(1000, [set(60, 10), set(60, 10), set(60, 10)])] };
assert.strictEqual(L.suggest(s, inv, bench).up, true);
assert.strictEqual(L.prefill(s, inv, bench).sets[2].reps, 8);

// up next: the routine after the last one finished, wrapping round
const rA = { id: 'A' }, rB = { id: 'B' }, rC = { id: 'C' };
assert.strictEqual(L.nextRoutine({ routines: [rA, rB, rC], workouts: [] }), rA);
assert.strictEqual(L.nextRoutine({ routines: [rA, rB, rC], workouts: [{ routineId: 'A', start: 1, end: 2 }, { routineId: 'B', start: 5, end: 6 }] }), rC);
assert.strictEqual(L.nextRoutine({ routines: [rA, rB, rC], workouts: [{ routineId: 'C', start: 1, end: 2 }] }), rA);
assert.strictEqual(L.nextRoutine({ routines: [rA, rB], workouts: [{ routineId: 'gone', start: 1, end: 2 }] }), rA);
assert.strictEqual(L.nextRoutine({ routines: [], workouts: [] }), null);

// dumbbells: volume counts both hands; old data gets perDb once, user choices are kept
assert.strictEqual(L.volume({ entries: [{ exId: 'p', sets: [set(20, 10)] }] }, { p: { id: 'p', perDb: true } }), 400);
const old = { exercises: [{ id: '1', name: 'Hammer curl' }, { id: '2', name: 'Goblet squat' }, { id: '3', name: 'Lateral raise', perDb: false }] };
assert.strictEqual(L.migrate(old), true);
assert.deepStrictEqual(old.exercises.map(e => e.perDb), [true, false, false]);
assert.strictEqual(L.migrate(old), false);
assert.strictEqual(L.starter().find(e => e.name === 'Lateral raise').perDb, true);
assert.strictEqual(L.starter().find(e => e.name === 'Goblet squat').perDb, false);
assert.strictEqual(L.starter().find(e => e.name === 'Bench press').perDb, false);

// swap: an exercise with a ticked set stays and the new one goes after it; an untouched one is replaced
const open = { kg: 60, reps: 8, tag: 'work', done: false }, sub = { exId: 'n', sets: [] };
let ents = [{ exId: 'b', sets: [set(60, 8), open] }, { exId: 'z', sets: [] }];
L.swap(ents, 0, sub);
assert.deepStrictEqual(ents.map(e => e.exId), ['b', 'n', 'z']);
ents = [{ exId: 'b', sets: [open] }, { exId: 'z', sets: [] }];
L.swap(ents, 0, sub);
assert.deepStrictEqual(ents.map(e => e.exId), ['n', 'z']);
ents = [{ exId: 't', sets: [], cardio: { ...L.newCardio(), min: '20' } }];
L.swap(ents, 0, sub);
assert.deepStrictEqual(ents.map(e => e.exId), ['t', 'n']);

// photos: found in finished workouts and the one in progress, nowhere else
const ph = { workouts: [{ entries: [{ exId: 't', sets: [], cardio: { photo: 'p_1' } }, { exId: 'b', sets: [] }] }],
  active: { entries: [{ exId: 't', sets: [], cardio: { photo: null } }, { exId: 'r', sets: [], cardio: { photo: 'data:x' } }] } };
assert.deepStrictEqual(L.photos(ph).map(c => c.photo), ['p_1', 'data:x']);
assert.deepStrictEqual(L.photos({ workouts: [], active: null }), []);

// correcting a typo in a past workout moves the PR badges to where they belong
const hist = { exercises: [bench], workouts: [wk(1000, [set(60, 8)]), wk(2000, [set(100, 8)]), wk(3000, [set(70, 5, 'warm'), set(62.5, 8)])] };
L.rePR(hist, bench);
assert.deepStrictEqual(hist.workouts.map(w => w.entries[0].sets.map(x => x.pr)), [[false], [true], [false, false]]);
hist.workouts[1].entries[0].sets[0].kg = 60;
L.rePR(hist, bench);
assert.deepStrictEqual(hist.workouts.map(w => w.entries[0].sets.map(x => x.pr)), [[false], [false], [false, true]]); // warm-up 70 doesn't count

// today's badges move when an earlier set changes: last time 60x8, today 62.5x8 is a PR until set 1 is fixed to 65
const today = { exercises: [bench], workouts: [wk(1000, [set(60, 8)])], active: { entries: [{ exId: 'b', sets: [set(60, 8), set(62.5, 8), { kg: 70, reps: 8, tag: 'work', done: false }] }] } };
const ts = today.active.entries[0].sets;
L.markPRs(today, bench);
assert.deepStrictEqual(ts.map(x => x.pr), [false, true, false]);
ts[0].kg = 65; L.markPRs(today, bench);
assert.deepStrictEqual(ts.map(x => x.pr), [true, false, false]);
ts[0].tag = 'warm'; L.markPRs(today, bench); // a warm-up doesn't count, so 62.5 is the PR again
assert.deepStrictEqual(ts.map(x => x.pr), [false, true, false]);
// deleting a past workout: the typo 100x8 goes, so Friday's 62.5x8 becomes the PR
const del = { exercises: [bench], workouts: [wk(1000, [set(60, 8)]), wk(2000, [set(100, 8)]), wk(3000, [set(62.5, 8)])], active: null };
L.markPRs(del, bench);
del.workouts.splice(1, 1); L.markPRs(del, bench);
assert.deepStrictEqual(del.workouts.map(w => w.entries[0].sets[0].pr), [false, true]);

// up next: open set in the exercise ticked last, then the ones after it, wrapping round; cardio skipped
const nx = [{ sets: [set(60, 8), open] }, { cardio: {}, sets: [] }, { sets: [open] }];
assert.deepStrictEqual(L.nextSet(nx, 0), { i: 0, j: 1 });
assert.deepStrictEqual(L.nextSet(nx, 1), { i: 2, j: 0 });
nx[2].sets = [set(60, 8)];
assert.deepStrictEqual(L.nextSet(nx, 2), { i: 0, j: 1 });
nx[0].sets[1] = set(60, 8);
assert.strictEqual(L.nextSet(nx, 0), null);

// exercise search: word starts, yours first, a library row you already have is hidden and lends you its nicknames
const lib = [['Barbell Romanian deadlift', 'Hamstrings', 'barbell', 0, 'Romanian deadlift|RDL'],
  ['Kettlebell Romanian deadlift', 'Glutes', 'kettlebell', 0, 'KB RDL'], ['Narrow pulldown', 'Back', 'cable', 0, 'Narrow lat pulldown'],
  ['Lat pulldown', 'Back', 'cable', 0, ''], ['Band row', 'Back', 'band', 0, ''], ['Rowing machine sprint', 'Back', 'machine', 0, '']];
const mineEx = [{ id: 'r', name: 'Romanian deadlift' }, { id: 'l', name: 'Lat pulldown' }];
const f1 = L.find('rdl', mineEx, lib);
assert.deepStrictEqual(f1.mine.map(e => e.id), ['r']);
assert.deepStrictEqual(f1.lib.map(x => [x.r[0], x.nick]), [['Kettlebell Romanian deadlift', 'KB RDL']]);
assert.deepStrictEqual(L.find('row', [], lib).lib.map(x => x.r[0]), ['Band row', 'Rowing machine sprint']); // not "Narrow"
const f2 = L.find('lat pull', mineEx, lib);
assert.deepStrictEqual([f2.mine.map(e => e.id), f2.lib.map(x => x.r[0])], [['l'], ['Narrow pulldown']]); // own Lat pulldown hidden
assert.deepStrictEqual(L.find('  ', mineEx, lib), { mine: [], lib: [] });
assert.deepStrictEqual(L.find('ROMANIAN', [], lib).lib.map(x => x.nick), ['', '']); // name matches beat nicknames, shorter first
const LIB = require('./lib.js');
assert.ok(LIB.length > 600 && LIB.every(r => r.length === 5 && r[0] && [0, 1, 2].includes(r[3]) && typeof r[4] === 'string'));
assert.strictEqual(new Set(LIB.map(r => r[0].toLowerCase())).size, LIB.length);
// library type: cardio machines are cardio; per dumbbell only with a dumbbell in each hand or one side at a time
const type = n => LIB.find(r => r[0] === n)[3];
assert.deepStrictEqual(['Elliptical', 'Treadmill run', 'Assault bike'].map(type), [2, 2, 2]);
assert.deepStrictEqual(['Dumbbell bench press', 'Dumbbell single arm row', 'Dumbbell Russian twist', 'Close-grip push-up off a dumbbell'].map(type), [1, 1, 0, 0]);
const fresh = L.fresh();
assert.ok(L.find('rdl', fresh.exercises, LIB).mine.some(e => e.name === 'Romanian deadlift'));
assert.ok(!L.find('bench press', fresh.exercises, LIB).lib.some(x => x.r[0] === 'Barbell bench press')); // starter Bench press owns it

// restore guard
assert.ok(L.validate(L.fresh()));
assert.ok(!L.validate({ exercises: [] }));
assert.ok(!L.validate(null));
assert.ok(L.starter().length >= 40);
assert.strictEqual(L.starter().find(e => e.name === 'Dumbbell row').inc, 2.5);

console.log('all logic checks passed');
