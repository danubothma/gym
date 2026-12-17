// Gym tracker UI. State lives in IndexedDB as one JSON record.
let S;
let view = ['home'];
let pendingPhoto = null;
let audio = null;
let wakeLock = null;
let newFor = null; // workout entry showing the new-exercise form; -1 = the Add form at the bottom
let openKey = null; // 'entry:set' of a ticked set opened again to fix a number
let io = null; // watches the "up next" card to show or hide the docked timer
const $ = id => document.getElementById(id);
const app = $('app');

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const exOf = id => S.exercises.find(e => e.id === id) || { id, name: '(deleted exercise)', kind: 'strength', inc: 2.5, rest: L.DEFAULT_REST };
const exMap = () => Object.fromEntries(S.exercises.map(e => [e.id, e]));
const fmtT = sec => {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, ss = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};
const fmtKg = n => String(Math.round(n * 100) / 100);
const fmtSet = s => `${fmtKg(s.kg)}×${s.reps}`;
const day = ts => new Date(ts).toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' });
const num = v => { const n = parseFloat(String(v).replace(',', '.')); return isFinite(n) && n >= 0 ? n : 0; };
const DAY = 864e5;

// ---------- storage ----------
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open('gym', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function idb(op, key, val) {
  const d = await dbp;
  return new Promise((res, rej) => {
    const st = d.transaction('kv', op === 'put' || op === 'delete' ? 'readwrite' : 'readonly').objectStore('kv');
    const r = op === 'get' ? st.get(key) : op === 'put' ? st.put(val, key) : op === 'delete' ? st.delete(key) : st.getAllKeys();
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
// One write at a time, always of the latest state: a burst of keystrokes is one or two writes, not one each.
let saving = false, dirty = false;
async function save() {
  if (saving) { dirty = true; return; }
  saving = true;
  try { do { dirty = false; await idb('put', 'state', JSON.stringify(S)); } while (dirty); }
  catch (e) { alert('Could not save: ' + e.message); }
  finally { saving = false; }
}
// Photos live under their own keys ('p_…'), so saving a set never rewrites them.
const pics = {}; // photo id -> picture, kept once read or taken
const pic = async id => id.startsWith('data:') ? id : (pics[id] ??= await idb('get', id));
// Move photos still inside the data (older versions, backups) out to their own keys. True if any moved.
async function movePhotos(st) {
  let moved = false;
  for (const c of L.photos(st)) if (c.photo.startsWith('data:')) {
    const id = 'p_' + L.uid();
    await idb('put', id, c.photo);
    pics[id] = c.photo; c.photo = id; moved = true;
  }
  return moved;
}

// ---------- navigation ----------
function go(...v) { view = v; newFor = openKey = null; render(); window.scrollTo(0, 0); }

function render() {
  const [name, ...args] = view;
  const nx = $('nxName') && [$('nxName').value, $('nxKind').value, $('nxDb').checked]; // a half-typed new exercise survives a redraw
  let html = (SCREENS[name] || SCREENS.home)(...args);
  if (name === 'workout' && S.active) html += strip(S.active);
  else if (name !== 'workout') html += nav(name);
  app.innerHTML = html;
  if (nx && $('nxName')) [$('nxName').value, $('nxKind').value, $('nxDb').checked] = nx;
  if (io) io.disconnect();
  const card = $('next'), st = $('strip');
  if (card && st && card.classList.contains('resting')) { // the docked copy shows only while the card is off screen
    st.hidden = true;
    io = new IntersectionObserver(([en]) => { st.hidden = en.intersectionRatio >= 0.6; }, { threshold: [0, 0.6] });
    io.observe(card);
  }
  for (const img of app.querySelectorAll('img[data-photo]')) pic(img.dataset.photo).then(u => { if (u) img.src = u; });
}

function nav(cur) {
  const tab = (id, label) => `<button data-act="go" data-v="${id}" class="${cur === id ? 'on' : ''}">${label}</button>`;
  return `<nav>${tab('home', 'Home')}${tab('history', 'History')}${tab('exercises', 'Exercises')}</nav>`;
}

const restOptions = sel => {
  let o = '';
  for (let s = 30; s <= 300; s += 15) o += `<option value="${s}" ${s === sel ? 'selected' : ''}>${fmtT(s)}</option>`;
  if (sel % 15 || sel < 30 || sel > 300) o += `<option value="${sel}" selected>${fmtT(sel)}</option>`;
  return o;
};
const exOptions = (kind, withNew) => {
  const grp = (k, label) => `<optgroup label="${label}">${S.exercises.filter(e => e.kind === k).sort((a, b) => a.name.localeCompare(b.name)).map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join('')}</optgroup>`;
  return `<option value="">${kind}</option>${withNew ? '<option value="new">+ New exercise…</option>' : ''}${grp('strength', 'Strength')}${grp('cardio', 'Cardio')}`;
};

// ---------- screens ----------
const SCREENS = {
  home() {
    const counts = L.weekCounts(S.workouts, Date.now());
    const total = counts.reduce((a, b) => a + b, 0);
    const days = 'MTWTFSS';
    const today = (new Date().getDay() + 6) % 7;
    const hasDone = S.workouts.some(w => w.end);
    let h = `<p class="m">${esc(day(Date.now()).toLowerCase())}</p><h1>This week</h1>`;
    if (S.active) h += `<div class="card"><div class="row sp"><div><h2>${esc(S.active.name)}</h2><span class="m">in progress</span></div><button class="pri" style="width:auto" data-act="go" data-v="workout">Resume</button></div></div>`;
    if (hasDone && Date.now() - S.lastBackup > 7 * DAY)
      h += `<div class="card banner"><div class="row sp"><span>${S.lastBackup ? 'Last backup ' + Math.floor((Date.now() - S.lastBackup) / DAY) + ' days ago' : 'Not backed up yet'}</span><button class="sm" data-act="backup">Back up</button></div></div>`;
    h += `<div class="card"><span class="m">workouts</span><div class="stat">${total}</div><div class="bars">${counts.map((c, i) => `<div><i class="${c ? 'on' : ''}"></i><span class="m" style="${i === today ? 'color:var(--blue)' : ''}">${days[i]}</span></div>`).join('')}</div></div>`;
    h += `<div class="row sp" style="margin:18px 0 8px"><span class="m">routines (${S.routines.length})</span><button class="sm" data-act="newRoutine">+ New</button></div>`;
    if (!S.routines.length) h += `<div class="card empty">Create your first routine to start training.</div>`;
    const next = L.nextRoutine(S);
    for (const r of S.routines) {
      const names = r.items.map(i => exOf(i.exId).name).join(' · ') || 'No exercises yet';
      h += `<div class="card"><div class="row sp"><h2 class="grow">${esc(r.name)}</h2>${r === next && !S.active ? '<span class="up">up next</span>' : ''}<button class="ghost sm" data-act="go" data-v="routine" data-id="${r.id}">Edit</button></div>
        <p class="m" style="margin:4px 0 12px">${esc(names)}</p>
        ${S.active ? '' : `<button class="pri" data-act="start" data-id="${r.id}">Start routine</button>`}</div>`;
    }
    return h;
  },

  routine(id) {
    const r = S.routines.find(x => x.id === id);
    if (!r) return SCREENS.home();
    let h = `<div class="row sp"><button class="ghost" data-act="go" data-v="home">‹ Done</button><button class="ghost danger" data-act="delRoutine" data-id="${r.id}">Delete</button></div>
      <label>Routine name</label><input data-f="rname" data-id="${r.id}" value="${esc(r.name)}" maxlength="40">`;
    h += `<div style="margin-top:16px"></div>`;
    r.items.forEach((it, i) => {
      const ex = exOf(it.exId);
      h += `<div class="card"><div class="row sp"><h2 class="grow">${esc(ex.name)}</h2>
        <button class="sm" data-act="moveItem" data-id="${r.id}" data-i="${i}" data-d="-1" aria-label="Move up">↑</button>
        <button class="sm" data-act="moveItem" data-id="${r.id}" data-i="${i}" data-d="1" aria-label="Move down">↓</button>
        <button class="sm danger" data-act="delItem" data-id="${r.id}" data-i="${i}" aria-label="Remove">✕</button></div>`;
      if (ex.kind === 'cardio') {
        h += `<p class="m" style="margin:8px 0 0">cardio · log time, km, level, calories</p>`;
      } else {
        const fld = (f, label, v) => `<div><label>${label}</label><input class="num" inputmode="numeric" data-f="item" data-k="${f}" data-id="${r.id}" data-i="${i}" value="${v}"></div>`;
        h += `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">${fld('sets', 'Sets', it.sets)}${fld('repMin', 'Reps from', it.repMin)}${fld('repMax', 'Reps to', it.repMax)}</div>
          <label>Rest</label><select data-f="item" data-k="rest" data-id="${r.id}" data-i="${i}">${restOptions(it.rest)}</select>
          <label>Warm-up sets (% of working weight × reps)</label>`;
        (it.warmups || []).forEach((w, j) => {
          h += `<div class="row" style="margin-bottom:6px"><span class="m" style="width:24px">W${j + 1}</span>
            <input class="num" inputmode="numeric" data-f="warm" data-k="pct" data-id="${r.id}" data-i="${i}" data-j="${j}" value="${w.pct}"><span class="m">%</span>
            <input class="num" inputmode="numeric" data-f="warm" data-k="reps" data-id="${r.id}" data-i="${i}" data-j="${j}" value="${w.reps}"><span class="m">reps</span>
            <button class="sm danger" data-act="delWarm" data-id="${r.id}" data-i="${i}" data-j="${j}" aria-label="Remove warm-up">✕</button></div>`;
        });
        h += `<button class="ghost sm" data-act="addWarm" data-id="${r.id}" data-i="${i}">+ Warm-up set</button>`;
      }
      h += `</div>`;
    });
    h += finder('item', r.id);
    return h;
  },

  workout() {
    const w = S.active;
    if (!w) return SCREENS.home();
    const nx = L.nextSet(w.entries, Math.max(0, w.entries.findIndex(e => e.exId === w.cur)));
    let h = `<div class="row sp"><button class="ghost" data-act="go" data-v="home">‹ Home</button><button class="pill" data-act="finish">Finish</button></div>
      <div class="row sp" style="align-items:flex-end"><h1 class="grow" style="margin-bottom:0">${esc(w.name)}</h1><span class="clock" id="elapsed">${fmtT((Date.now() - w.start) / 1000)}</span></div>
      <p class="m" style="margin:2px 0 14px">${L.finishEntries(w.entries).length} of ${w.entries.length} exercises · ${Math.round(L.volume(w, exMap())).toLocaleString('en-ZA')} kg</p>`;
    let hinted = false;
    w.entries.forEach((e, ei) => {
      const ex = exOf(e.exId);
      const last = L.last(S, e.exId);
      h += `<div class="card"><div class="row sp"><h2 class="grow">${esc(ex.name)}</h2>${e.up ? `<span class="up">+${fmtKg(ex.inc)} kg</span>` : ''}</div>${noteField(ex)}`;
      if (ex.kind === 'cardio') {
        const c = e.cardio, lc = last && last.cardio;
        if (lc && lc.min) h += `<p class="m" style="margin:4px 0 0">last: ${esc(lc.min)} min${lc.km ? ' · ' + esc(lc.km) + ' km' : ''}${lc.level ? ' · level ' + esc(lc.level) : ''}</p>`;
        const f = (k, label, mode) => `<div><label>${label}</label><input class="num" inputmode="${mode}" data-f="cardio" data-k="${k}" data-i="${ei}" value="${esc(c[k])}"></div>`;
        h += `<div class="grid2">${f('min', 'Minutes', 'decimal')}${f('km', 'Distance (km)', 'decimal')}${f('level', 'Level / incline', 'decimal')}${f('kcal', 'Calories', 'numeric')}</div>
          <div class="row" style="margin-top:10px"><button class="sm" data-act="photo" data-i="${ei}">${c.photo ? 'Retake photo' : 'Photo of machine'}</button>${c.photo ? `<button class="sm danger" data-act="delPhoto" data-i="${ei}">Remove photo</button>` : ''}</div>
          ${c.photo ? `<img class="photo" data-photo="${esc(c.photo)}" alt="Machine screen">` : ''}`;
      } else {
        const lastSets = last ? last.sets : [];
        if (lastSets.length) h += `<p class="m" style="margin:4px 0 0">last: ${lastSets.map(fmtSet).join('  ')}</p>`;
        const kgHead = ex.perDb ? 'kg each' : 'kg';
        // line up "last" by group: warm-ups against last warm-ups, the rest in order
        const lastWarm = lastSets.filter(s => s.tag === 'warm'), lastRest = lastSets.filter(s => s.tag !== 'warm');
        let n = 0, wi = 0, ri = 0, headed = false;
        e.sets.forEach((s, si) => {
          const label = s.tag === 'warm' ? 'W' : s.tag === 'drop' ? 'D' : s.tag === 'fail' ? 'F' : String(++n);
          const ls = s.tag === 'warm' ? lastWarm[wi++] : lastRest[ri++];
          const at = `data-i="${ei}" data-j="${si}"`, box = (k, mode, v) => `<input class="num" inputmode="${mode}" data-f="set" data-k="${k}" ${at} value="${v}" aria-label="${k}">`;
          if (s.done && openKey !== ei + ':' + si) { // done: one quiet line; tap it to fix a number
            h += `<div class="done" data-act="openSet" ${at}><span class="m">${label}</span><span class="grow">${fmtSet(s)}${ex.perDb ? ' <span class="m">each</span>' : ''}${s.pr ? ' <span class="badge">PR</span>' : ''}</span>
              <button class="tick ${s.pr ? 'pr' : 'on'}" data-act="tick" ${at} aria-label="Untick">✓</button></div>`;
          } else if (nx && nx.i === ei && nx.j === si) { // up next: big, with the rest timer inside
            const name = s.tag === 'warm' ? 'warm-up' : s.tag === 'drop' ? 'drop set' : s.tag === 'fail' ? 'to failure' : 'set ' + n;
            h += `<div class="next ${w.restEnd ? 'resting' : ''} ${w.restEnd && w.restEnd <= Date.now() ? 'over' : ''}" id="next">
              <div class="row sp"><button class="nlab ${s.tag}" data-act="tag" ${at} aria-label="Set type">Up next · ${name}</button><span class="m">${ls ? 'last ' + fmtSet(ls) : ''}</span></div>
              <div class="nbig">${box('kg', 'decimal', fmtKg(s.kg))}<span>${kgHead} ×</span>${box('reps', 'numeric', s.reps)}<button class="tick big" data-act="tick" ${at} aria-label="Done">✓</button></div>
              ${w.restEnd ? restTimer(w) : ''}</div>`;
          } else {
            if (!headed) h += `<div class="sets"><span class="m">set</span><span class="m">last</span><span class="m" style="text-align:center${ex.perDb ? ';color:var(--blue)' : ''}">${kgHead}</span><span class="m" style="text-align:center">reps</span><span></span></div>`;
            headed = true;
            h += `<div class="sets ${s.done ? '' : 'dim'}">
              <button class="tag ${s.tag}" data-act="tag" ${at} aria-label="Set type">${label}</button>
              <span class="m">${ls ? fmtSet(ls) : '–'}</span>${box('kg', 'decimal', fmtKg(s.kg))}${box('reps', 'numeric', s.reps)}
              <button class="tick ${s.done ? (s.pr ? 'pr' : 'on') : ''}" data-act="tick" ${at} aria-label="Done">${s.done ? (s.pr ? 'PR' : '✓') : ''}</button></div>`;
          }
        });
        h += `<div class="row" style="margin-top:10px;flex-wrap:wrap"><button class="sm" data-act="addSet" data-i="${ei}">+ Set</button><button class="sm" data-act="delSet" data-i="${ei}">− Set</button>
          <span class="m grow" style="text-align:right">rest</span><select class="sm" style="width:auto;min-height:36px;padding:4px 8px" data-f="entryRest" data-i="${ei}">${restOptions(e.rest)}</select></div>
          ${hinted ? '' : '<p class="m" style="margin:8px 0 0">Tap the set number to mark warm-up (W), drop set (D) or failure (F).</p>'}`;
        hinted = true;
      }
      h += (newFor === ei ? newExForm('Add and swap') : `<div class="row" style="margin-top:10px"><select class="sm grow" style="min-height:36px" data-f="swap" data-i="${ei}">${exOptions('Swap for…', true)}</select><button class="sm danger" data-act="delEntry" data-i="${ei}">Remove</button></div>`) + `</div>`;
    });
    h += newFor === -1 ? newExForm('Add') : finder('entry');
    h += `<div style="margin-top:20px"><button class="pri" data-act="finish">Finish workout</button></div>
      <div style="text-align:center;margin-top:8px"><button class="ghost danger" data-act="discard">Discard workout</button></div><div style="height:90px"></div>`;
    return h;
  },

  finish(id, changed) {
    const w = S.workouts.find(x => x.id === id);
    if (!w) return SCREENS.home();
    const prs = [];
    for (const e of w.entries) for (const s of e.sets) if (s.pr) prs.push(`${esc(exOf(e.exId).name)} · ${fmtSet(s)}`);
    const r = S.routines.find(x => x.id === w.routineId);
    let h = `<p class="m">workout done</p><h1>${esc(w.name)}</h1>
      <div class="grid2" style="margin-bottom:12px"><div class="card" style="margin:0"><span class="m">time</span><div class="stat">${Math.round((w.end - w.start) / 6e4)} min</div></div>
      <div class="card" style="margin:0"><span class="m">volume</span><div class="stat">${Math.round(L.volume(w, exMap())).toLocaleString('en-ZA')} kg</div></div></div>`;
    if (prs.length) h += `<div class="card"><span class="badge">PR</span><p style="margin:8px 0 0">${prs.join('<br>')}</p></div>`;
    h += `<div class="card">${w.entries.map(e => `<div class="list-item" style="cursor:default"><span>${esc(exOf(e.exId).name)}</span><span class="m">${summary(e)}</span></div>`).join('')}</div>`;
    if (changed === '1' && r) h += `<div class="card banner"><p style="margin:0 0 10px">You changed the exercises. Update “${esc(r.name)}” to match, or keep the change for today only?</p>
      <div class="grid2"><button data-act="updateRoutine" data-id="${w.id}">Update routine</button><button data-act="go" data-v="finish" data-id="${w.id}" data-c="0">Just today</button></div></div>`;
    h += `<button class="pri" data-act="backup">Back up to iCloud</button><div style="text-align:center;margin-top:8px"><button class="ghost" data-act="go" data-v="home">Done</button></div>`;
    return h;
  },

  history() {
    const ws = S.workouts.filter(w => w.end).sort((a, b) => b.start - a.start);
    let h = `<h1>History</h1>`;
    if (!ws.length) return h + `<div class="card empty">Finished workouts show up here.</div>`;
    const m = exMap();
    h += `<div class="card">${ws.map(w => `<div class="list-item" data-act="go" data-v="wk" data-id="${w.id}"><div><div>${esc(w.name)}</div><span class="m">${esc(day(w.start))} · ${Math.round((w.end - w.start) / 6e4)} min</span></div><span class="m">${Math.round(L.volume(w, m)).toLocaleString('en-ZA')} kg ›</span></div>`).join('')}</div>`;
    return h;
  },

  // A finished workout. Edit turns the sets into kg and reps boxes, to fix a number typed wrong.
  wk(id, edit) {
    const w = S.workouts.find(x => x.id === id);
    if (!w) return SCREENS.history();
    edit = edit === '1';
    let h = edit ? `<div class="row sp"><span class="m">editing</span><button class="pill" data-act="go" data-v="wk" data-id="${w.id}">Done</button></div>`
      : `<div class="row sp"><button class="ghost" data-act="go" data-v="history">‹ History</button><div class="row"><button class="ghost" data-act="go" data-v="wk" data-id="${w.id}" data-c="1">Edit</button><button class="ghost danger" data-act="delWorkout" data-id="${w.id}">Delete</button></div></div>`;
    h += `<p class="m">${esc(day(w.start))} · ${Math.round((w.end - w.start) / 6e4)} min</p><h1>${esc(w.name)}</h1>`;
    w.entries.forEach((e, ei) => {
      const ex = exOf(e.exId), tag = s => s.tag === 'work' ? 'set' : s.tag;
      h += `<div class="card"><div class="row sp"><h2 class="grow" ${edit ? '' : `data-act="go" data-v="ex" data-id="${ex.id}" style="cursor:pointer"`}>${esc(ex.name)}${edit ? '' : ' ›'}</h2></div>`;
      if (e.cardio) h += `<p class="m">${summary(e)}</p>${e.cardio.photo ? `<img class="photo" data-photo="${esc(e.cardio.photo)}" alt="Machine screen">` : ''}`;
      else if (edit) h += `<div class="esets m"><span></span><span>${ex.perDb ? 'kg each' : 'kg'}</span><span>reps</span></div>` + e.sets.map((s, sj) => {
        const box = (k, mode, v) => `<input class="num" inputmode="${mode}" data-f="pset" data-w="${w.id}" data-i="${ei}" data-j="${sj}" data-k="${k}" value="${v}" aria-label="${k}">`;
        return `<div class="esets"><span class="m">${tag(s)}</span>${box('kg', 'decimal', fmtKg(s.kg))}${box('reps', 'numeric', s.reps)}</div>`;
      }).join('');
      else h += e.sets.map(s => `<div class="row sp m" style="padding:3px 0"><span>${tag(s)}</span><span>${fmtSet(s)}${s.pr ? ' <span class="badge">PR</span>' : ''}</span></div>`).join('');
      h += `</div>`;
    });
    if (edit) h += `<p class="m" style="text-align:center">PR badges are checked again when you're done.</p>`;
    return h;
  },

  exercises() {
    let h = `<h1>Exercises</h1><div class="card"><label style="margin-top:0">Add your own</label>
      <div class="row"><input id="newExName" placeholder="Cable lateral raise" maxlength="40" class="grow"><select id="newExKind" style="width:auto"><option value="strength">Strength</option><option value="cardio">Cardio</option></select></div>
      <label class="row" style="color:#eef2f5"><input type="checkbox" id="newExDb" style="width:22px;min-height:22px"> Weight is per dumbbell</label>
      <button class="sm" style="margin-top:8px" data-act="addExercise">Add exercise</button></div>`;
    for (const [k, label] of [['strength', 'Strength'], ['cardio', 'Cardio']]) {
      const list = S.exercises.filter(e => e.kind === k).sort((a, b) => a.name.localeCompare(b.name));
      h += `<p class="m" style="margin:18px 0 8px">${label.toLowerCase()} (${list.length})</p><div class="card">${list.map(e => `<div class="list-item" data-act="go" data-v="ex" data-id="${e.id}"><span>${esc(e.name)}</span><span class="m">›</span></div>`).join('')}</div>`;
    }
    h += `<p class="m" style="margin:18px 0 8px">backup</p><div class="card"><p class="m" style="margin:0 0 10px">last backup: ${S.lastBackup ? esc(day(S.lastBackup)) : 'never'}</p>
      <div class="grid2"><button data-act="backup">Back up now</button><button data-act="restore">Restore</button></div></div>
      <p class="m" style="text-align:center;margin:18px 0 0">Exercise search data by <a href="https://movekit.com" rel="noopener">MoveKit</a>, licensed under <a href="https://creativecommons.org/licenses/by/4.0/" rel="noopener nofollow">CC BY 4.0</a>.</p>`;
    return h;
  },

  ex(id) {
    const ex = S.exercises.find(e => e.id === id);
    if (!ex) return SCREENS.exercises();
    const hist = L.history(S, id);
    const used = hist.length || S.routines.some(r => r.items.some(i => i.exId === id)) || (S.active && S.active.entries.some(e => e.exId === id));
    let h = `<div class="row sp"><button class="ghost" data-act="back">‹ Back</button>${used ? '' : `<button class="ghost danger" data-act="delExercise" data-id="${id}">Delete</button>`}</div>
      <input data-f="exName" data-id="${id}" value="${esc(ex.name)}" maxlength="40" style="font-size:22px;font-weight:600;margin:4px 0 4px">${noteField(ex)}<div style="margin-bottom:12px"></div>`;
    if (ex.kind === 'strength') {
      const r = L.records(S, ex);
      h += `<div class="grid2" style="margin-bottom:12px"><div class="card" style="margin:0"><span class="m">heaviest</span><div class="stat">${r.maxKg ? fmtKg(r.maxKg) + ' kg' : '–'}</div></div>
        <div class="card" style="margin:0"><span class="m">best set</span><div class="stat">${r.best ? fmtSet(r.best) : '–'}</div></div></div>`;
      h += chart(hist.slice(0, 20).reverse().map(({ w, e }) => ({ t: w.start, kg: Math.max(0, ...e.sets.filter(s => L.counted(s, ex)).map(s => s.kg)) })));
      h += `<div class="card"><div class="grid2"><div><label style="margin-top:0">Weight step</label><select data-f="exProp" data-k="inc" data-id="${id}">${[1, 1.25, 2, 2.5, 5].map(v => `<option value="${v}" ${v === ex.inc ? 'selected' : ''}>${v} kg</option>`).join('')}</select></div>
        <div><label style="margin-top:0">Default rest</label><select data-f="exProp" data-k="rest" data-id="${id}">${restOptions(ex.rest)}</select></div></div>
        <label class="row" style="color:#eef2f5;margin-top:12px"><input type="checkbox" style="width:22px;min-height:22px" data-f="exProp" data-k="countWarm" data-id="${id}" ${ex.countWarm ? 'checked' : ''}> Warm-up sets count toward PRs and last time</label>
        <label class="row" style="color:#eef2f5;margin-top:12px"><input type="checkbox" style="width:22px;min-height:22px" data-f="exProp" data-k="perDb" data-id="${id}" ${ex.perDb ? 'checked' : ''}> Weight is per dumbbell (volume counts both)</label></div>`;
    }
    h += `<p class="m" style="margin:18px 0 8px">sessions (${hist.length})</p>`;
    if (!hist.length) h += `<div class="card empty">No sessions yet.</div>`;
    else h += `<div class="card">${hist.map(({ w, e }) => `<div class="list-item" data-act="go" data-v="wk" data-id="${w.id}"><span class="m">${esc(day(w.start))}</span><span class="m" style="text-align:right">${summary(e)}</span></div>`).join('')}</div>`;
    return h;
  },
};

// A note that sticks to the exercise (seat height, grip), shown every time it comes up.
const noteField = ex => S.exercises.includes(ex) ? `<input class="note" data-f="note" data-id="${ex.id}" value="${esc(ex.note)}" placeholder="+ note (seat, pin, grip…)" maxlength="60">` : '';

const newExForm = label => `<div class="card" style="margin:10px 0 0;background:none"><label style="margin-top:0">New exercise</label>
  <input id="nxName" maxlength="40" placeholder="Pendulum squat">
  <div class="row" style="margin-top:8px"><select id="nxKind" style="width:auto"><option value="strength">Strength</option><option value="cardio">Cardio</option></select>
  <label class="row" style="margin:0;color:#eef2f5"><input type="checkbox" id="nxDb" style="width:22px;min-height:22px"> per dumbbell</label></div>
  <div class="grid2" style="margin-top:8px"><button data-act="newCancel">Cancel</button><button class="pri" data-act="newSave">${label}</button></div></div>`;

// "Add exercise": type to search your exercises and the library (lib.js); matches show under the box.
const finder = (to, rid = '') => `<label>Add exercise</label><input id="find" data-to="${to}" data-id="${rid}" placeholder="Search, like rdl or lat pull" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="go"><div id="hits"></div>`;
function showHits(t) {
  const q = t.value.trim(), f = L.find(q, S.exercises, LIB), box = $('hits');
  // one card per exercise: "last time" and PRs only read the first, so ones already here aren't offered again
  const have = new Set((t.dataset.to === 'item' ? R(t.dataset.id).items : S.active.entries).map(x => x.exId));
  f.mine = f.mine.filter(e => !have.has(e.id));
  const mine = f.mine.slice(0, 6), lib = f.lib.slice(0, 6 - mine.length), more = f.mine.length + f.lib.length - mine.length - lib.length;
  const row = (src, k, name, sub) => `<div class="list-item" data-act="pick" data-src="${src}" data-k="${k}"><div>${esc(name)}<div class="m">${esc(sub)}</div></div><span class="plus">+</span></div>`;
  const last = e => {
    if (e.kind === 'cardio') return 'yours · cardio';
    const h = L.history(S, e.id)[0], s = h && h.e.sets.find(x => x.tag !== 'warm');
    return s ? `yours · last ${fmtSet(s)}` : 'yours';
  };
  let h = mine.map(e => row('mine', e.id, e.name, last(e))).join('')
    + lib.map(({ r, nick }) => row('lib', LIB.indexOf(r), r[0], [r[1], r[2], nick && `“${nick}”`].filter(Boolean).join(' · '))).join('');
  if (q && t.dataset.to === 'entry') h += `<div class="list-item" data-act="pick" data-src="new"><span class="plus" style="padding:0">+ New exercise “${esc(q)}”</span></div>`;
  else if (q && !h) h = `<p class="m" style="margin:12px 0">No match. Add it on the Exercises tab.</p>`;
  box.innerHTML = h ? `<div class="card hits">${h}</div>${more > 0 ? `<p class="m" style="margin:0 0 8px">${more} more · keep typing to narrow</p>` : ''}` : '';
}
const addItem = (rid, ex) => R(rid).items.push({ exId: ex.id, sets: ex.kind === 'cardio' ? 0 : 3, repMin: 8, repMax: 12, rest: ex.rest || L.DEFAULT_REST, warmups: [] });

function summary(e) {
  if (e.cardio) {
    const c = e.cardio;
    return [c.min && esc(c.min) + ' min', c.km && esc(c.km) + ' km', c.level && 'lvl ' + esc(c.level), c.kcal && esc(c.kcal) + ' kcal', c.photo && 'photo'].filter(Boolean).join(' · ') || '–';
  }
  return e.sets.filter(s => s.tag !== 'warm').map(fmtSet).join(' ') || '–';
}

function chart(pts) {
  pts = pts.filter(p => p.kg > 0);
  if (pts.length < 2) return '';
  const W = 320, H = 120, pad = 22;
  const lo = Math.min(...pts.map(p => p.kg)), hi = Math.max(...pts.map(p => p.kg));
  const x = i => pad + i * (W - pad * 2) / (pts.length - 1);
  const y = kg => hi === lo ? H / 2 : H - pad - (kg - lo) * (H - pad * 2) / (hi - lo);
  const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.kg).toFixed(1)}`).join(' ');
  return `<div class="card"><span class="m">top weight per session</span><svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Top weight per session">
    <polyline points="${line}" fill="none" stroke="#7cc4fa" stroke-width="2.5" stroke-linejoin="round"/>
    ${pts.map((p, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(p.kg).toFixed(1)}" r="3.5" fill="#7cc4fa"/>`).join('')}
    <text x="${pad}" y="14">${fmtKg(hi)} kg</text><text x="${pad}" y="${H - 4}">${fmtKg(lo)} kg</text></svg></div>`;
}

// ---------- rest timer ----------
// Lives in the "up next" card: the time left, and one block per 15 s that goes out as the rest runs.
// A slim copy docks at the bottom whenever that card is off screen.
function restTimer(w) {
  const left = (w.restEnd - Date.now()) / 1000, lit = Math.ceil(left / 15);
  const blocks = Array.from({ length: Math.max(1, Math.ceil((w.restLen || 0) / 15)) }, (_, k) => `<i data-k="${k}" class="${k < lit ? 'on' : ''}"></i>`).join('');
  return `<div class="trow"><span class="restT">${left > 0 ? fmtT(left) : 'Go'}</span><div class="blocks">${blocks}</div></div>
    <div class="tbtn"><button class="sm" data-act="restAdj" data-d="-15">−15</button><button class="sm" data-act="restAdj" data-d="15">+15</button><button class="sm pill" data-act="restSkip">Start now</button></div>`;
}
const strip = w => w.restEnd ? `<div class="rest resting ${w.restEnd <= Date.now() ? 'over' : ''}" id="strip">${restTimer(w)}</div>` : '';
// Every 250 ms: count down and put blocks out without redrawing, so typing in a box is never interrupted.
function paintRest(left) {
  const lit = Math.ceil(left / 15);
  for (const b of app.querySelectorAll('.blocks i')) b.classList.toggle('on', +b.dataset.k < lit);
  for (const t of app.querySelectorAll('.restT')) t.textContent = left > 0 ? fmtT(left) : 'Go';
  for (const r of app.querySelectorAll('.resting')) r.classList.toggle('over', left <= 0);
}
function startRest(sec) { S.active.restEnd = Date.now() + sec * 1000; S.active.restLen = sec; S.active.beeped = false; }
function beep() {
  if (!audio) return;
  [0, 0.35, 0.7].forEach(t => {
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = 880; g.gain.value = 0.25;
    o.connect(g).connect(audio.destination);
    o.start(audio.currentTime + t); o.stop(audio.currentTime + t + 0.18);
  });
}
setInterval(() => {
  const w = S && S.active;
  if (!w) return; // runs on every screen, so the ding comes even off the workout
  const el = $('elapsed');
  if (el) el.textContent = fmtT((Date.now() - w.start) / 1000);
  if (!w.restEnd) return;
  const left = (w.restEnd - Date.now()) / 1000;
  if (left <= 0 && !w.beeped) { w.beeped = true; beep(); save(); }
  if (left < -60) { // a minute after Go the timer steps aside (on the next redraw if you're typing)
    w.restEnd = null; save();
    if (view[0] === 'workout' && !document.activeElement?.matches('input,select')) render();
    return;
  }
  paintRest(left);
}, 250);

async function keepAwake() {
  if (!S || !S.active || !('wakeLock' in navigator) || wakeLock) return;
  wakeLock = 'pending'; // one tap fires touchend and click: ask for one lock, not two
  try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
  catch (e) { wakeLock = null; } // not allowed right now: retried on the next tap
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { keepAwake(); if (S) render(); } });
// iPhone only lets sound start inside a finished tap (touchend or click, not pointerdown),
// and suspends it again whenever the app is in the background, so re-unlock on every tap.
function unlock() {
  keepAwake();
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  if (!audio) {
    audio = new AC();
    const b = audio.createBufferSource();
    b.buffer = audio.createBuffer(1, 1, 22050); b.connect(audio.destination); b.start(0);
  }
  if (audio.state !== 'running') audio.resume().catch(() => {});
}
for (const t of ['touchend', 'click']) document.addEventListener(t, unlock, { capture: true, passive: true });

// ---------- backup ----------
async function backup() {
  const name = `gym-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const copy = JSON.parse(JSON.stringify(S)); // photos go inside the file, so a backup restores on its own
  for (const c of L.photos(copy)) c.photo = (await pic(c.photo)) || null;
  const file = new File([JSON.stringify(copy)], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); }
    catch (e) { if (e.name === 'AbortError') return; alert('Backup failed: ' + e.message); return; }
  } else {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  S.lastBackup = Date.now(); save(); render();
}
$('restoreFile').addEventListener('change', async ev => {
  const f = ev.target.files[0]; ev.target.value = '';
  if (!f) return;
  let data;
  try { data = JSON.parse(await f.text()); } catch { return alert('That file is not a gym backup.'); }
  if (!L.validate(data)) return alert('That file is not a gym backup.');
  if (!confirm(`Replace everything on this phone with the backup (${data.workouts.length} workouts, ${data.routines.length} routines)?`)) return;
  L.migrate(data); await movePhotos(data).catch(() => {}); S = data; save(); go('home');
});

function shrink(file) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 800 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      res(c.toDataURL('image/jpeg', 0.6));
    };
    img.onerror = () => rej(new Error('Could not read that photo'));
    img.src = URL.createObjectURL(file);
  });
}
$('photoFile').addEventListener('change', async ev => {
  const f = ev.target.files[0]; ev.target.value = '';
  if (!f || pendingPhoto === null || !S.active) return;
  try {
    const url = await shrink(f), id = 'p_' + L.uid();
    await idb('put', id, url); pics[id] = url;
    S.active.entries[pendingPhoto].cardio.photo = id; save(); render();
  } catch (e) { alert(e.message); }
});

// ---------- actions ----------
function endWorkout(...next) { S.active = null; save(); if (wakeLock && wakeLock.release) wakeLock.release(); go(...next); }
const R = id => S.routines.find(r => r.id === id);
const taken = (name, self) => S.exercises.some(e => e !== self && e.name.toLowerCase() === name.toLowerCase());
// From the Exercises page or mid-workout. Null (after saying why) if the name is empty or taken.
function makeExercise(name, kind, perDb) {
  name = name.trim();
  if (!name) { alert('Enter a name first.'); return null; }
  if (taken(name)) { alert('That exercise already exists. Pick it from the list.'); return null; }
  const ex = { id: L.uid(), name, kind, inc: kind === 'cardio' ? 0 : 2.5, rest: L.DEFAULT_REST, countWarm: false, perDb: kind === 'strength' && perDb };
  S.exercises.push(ex);
  return ex;
}
function swapTo(i, exId) {
  const old = S.active.entries[i], r = R(S.active.routineId);
  const tpl = (r && r.items.find(it => it.exId === old.exId)) || { sets: old.sets.filter(s => s.tag !== 'warm').length };
  L.swap(S.active.entries, i, entryFor(exId, { ...tpl, warmups: [] }));
}
const entryFor = (exId, tpl) => {
  const ex = exOf(exId);
  return L.prefill(S, { exId, sets: tpl.sets || 3, repMin: tpl.repMin || 8, repMax: tpl.repMax || 12, rest: tpl.rest || ex.rest, warmups: tpl.warmups || [] }, ex);
};

const ACT = {
  go: d => go(d.v, ...(d.id ? [d.id] : []), ...(d.c ? [d.c] : [])),
  back: () => go(...prevView),
  newRoutine() {
    const r = { id: L.uid(), name: 'Routine ' + (S.routines.length + 1), items: [] };
    S.routines.push(r); save(); go('routine', r.id);
  },
  delRoutine(d) { if (confirm('Delete this routine? Past workouts stay in your history.')) { S.routines = S.routines.filter(r => r.id !== d.id); save(); go('home'); } },
  moveItem(d) {
    const it = R(d.id).items, i = +d.i, j = i + +d.d;
    if (j < 0 || j >= it.length) return;
    [it[i], it[j]] = [it[j], it[i]]; save(); render();
  },
  delItem(d) { R(d.id).items.splice(+d.i, 1); save(); render(); },
  addWarm(d) {
    const it = R(d.id).items[+d.i];
    it.warmups = it.warmups || [];
    it.warmups.push(it.warmups.length ? { pct: 75, reps: 5 } : { pct: 50, reps: 10 });
    save(); render();
  },
  delWarm(d) { R(d.id).items[+d.i].warmups.splice(+d.j, 1); save(); render(); },
  start(d) {
    const r = R(d.id);
    if (!r.items.length) return alert('Add exercises to this routine first.');
    S.active = { id: L.uid(), routineId: r.id, name: r.name, start: Date.now(), restEnd: null, entries: r.items.map(it => L.prefill(S, it, exOf(it.exId))) };
    save(); keepAwake(); go('workout');
  },
  tick(d) {
    const e = S.active.entries[+d.i], s = e.sets[+d.j];
    s.done = !s.done;
    L.markPRs(S, exOf(e.exId));
    if (s.done) { startRest(s.tag === 'warm' ? Math.min(60, e.rest) : e.rest); S.active.cur = e.exId; }
    openKey = null; save(); render();
  },
  openSet(d) { openKey = d.i + ':' + d.j; render(); },
  tag(d) {
    const e = S.active.entries[+d.i], s = e.sets[+d.j], order = ['work', 'warm', 'drop', 'fail'];
    s.tag = order[(order.indexOf(s.tag) + 1) % order.length];
    L.markPRs(S, exOf(e.exId)); save(); render();
  },
  addSet(d) {
    const e = S.active.entries[+d.i], prev = e.sets[e.sets.length - 1];
    e.sets.push(prev ? { kg: prev.kg, reps: prev.reps, tag: prev.tag === 'warm' ? 'work' : prev.tag, done: false } : { kg: 0, reps: 8, tag: 'work', done: false });
    save(); render();
  },
  delSet(d) {
    const e = S.active.entries[+d.i], last = e.sets[e.sets.length - 1];
    if (!last || (last.done && !confirm('Remove a set you already ticked?'))) return;
    e.sets.pop(); save(); render();
  },
  delEntry(d) { if (confirm('Remove this exercise from today’s workout?')) { S.active.entries.splice(+d.i, 1); newFor = null; save(); render(); } },
  restAdj(d) {
    const w = S.active, now = Date.now(), over = w.restEnd <= now;
    w.restEnd = Math.max(now, w.restEnd) + +d.d * 1000;
    w.restLen = Math.max(1, over ? +d.d : Math.max((w.restLen || 0) + +d.d, (w.restEnd - now) / 1000));
    w.beeped = w.restEnd <= now; // −15 after the ding doesn't ding again
    save(); render();
  },
  restSkip() { S.active.restEnd = null; save(); render(); },
  photo(d) { pendingPhoto = +d.i; $('photoFile').click(); },
  delPhoto(d) { S.active.entries[+d.i].cardio.photo = null; save(); render(); },
  finish() {
    const w = S.active;
    const entries = L.finishEntries(w.entries);
    if (!entries.length) { if (confirm('Nothing is logged yet. Discard this workout?')) endWorkout('home'); return; }
    const open = w.entries.some(e => e.sets.some(s => !s.done));
    if (!confirm(open ? 'Finish workout? Unticked sets won’t be saved.' : 'Finish workout?')) return;
    const r = R(w.routineId);
    const plan = w.entries.map(e => ({ exId: e.exId, sets: e.sets.filter(s => s.tag !== 'warm').length, rest: e.rest }));
    const changed = !!r && r.items.map(i => i.exId).join() !== plan.map(p => p.exId).join();
    S.workouts.push({ id: w.id, routineId: w.routineId, name: w.name, start: w.start, end: Date.now(), entries, plan });
    endWorkout('finish', w.id, changed ? '1' : '0');
  },
  discard() { if (confirm('Discard this workout? Nothing from it will be saved.')) endWorkout('home'); },
  updateRoutine(d) {
    const w = S.workouts.find(x => x.id === d.id), r = R(w.routineId);
    r.items = w.plan.map(p => r.items.find(i => i.exId === p.exId) || { exId: p.exId, sets: p.sets || 3, repMin: 8, repMax: 12, rest: p.rest, warmups: [] });
    save(); go('finish', w.id, '0');
  },
  delWorkout(d) {
    if (!confirm('Delete this workout from your history? This can’t be undone.')) return;
    const w = S.workouts.find(x => x.id === d.id);
    S.workouts = S.workouts.filter(x => x !== w);
    for (const id of new Set(w.entries.map(e => e.exId))) L.markPRs(S, exOf(id));
    save(); go('history');
  },
  addExercise() { if (makeExercise($('newExName').value, $('newExKind').value, $('newExDb').checked)) { save(); render(); } },
  newSave() {
    const ex = makeExercise($('nxName').value, $('nxKind').value, $('nxDb').checked);
    if (!ex) return;
    if (newFor >= 0) swapTo(newFor, ex.id); else S.active.entries.push(entryFor(ex.id, {}));
    newFor = null; save(); render();
  },
  newCancel() { newFor = null; render(); },
  // A search match: yours, a library one (joins your exercises first), or the new-exercise form with the typed name.
  pick(d) {
    const t = $('find'), q = t.value.trim();
    if (d.src === 'new') {
      newFor = -1; render();
      const nx = $('nxName'); nx.value = q; nx.focus();
      return;
    }
    let ex = exOf(d.k);
    if (d.src === 'lib') { const r = LIB[+d.k]; ex = makeExercise(r[0], r[3] === 2 ? 'cardio' : 'strength', r[3] === 1); if (!ex) return; }
    if (t.dataset.to === 'item') addItem(t.dataset.id, ex); else S.active.entries.push(entryFor(ex.id, {}));
    save(); render();
  },
  delExercise(d) { if (confirm('Delete this exercise?')) { S.exercises = S.exercises.filter(e => e.id !== d.id); save(); go('exercises'); } },
  backup,
  restore: () => $('restoreFile').click(),
};

let prevView = ['exercises'];
const FIELD = {
  rname: (d, t) => { R(d.id).name = t.value.trim() || 'Routine'; save(); },
  item: (d, t) => {
    const it = R(d.id).items[+d.i];
    it[d.k] = Math.max(d.k === 'rest' ? 15 : 1, Math.round(num(t.value)));
    save();
  },
  warm: (d, t) => { R(d.id).items[+d.i].warmups[+d.j][d.k] = Math.round(num(t.value)); save(); },
  set: (d, t) => {
    const e = S.active.entries[+d.i], s = e.sets[+d.j], old = s[d.k];
    s[d.k] = d.k === 'reps' ? Math.round(num(t.value)) : num(t.value);
    if (d.k === 'kg')
      for (const j of L.follow(e, +d.j, old, exOf(e.exId).inc || 2.5)) {
        const el = document.querySelector(`input[data-f=set][data-k=kg][data-i="${d.i}"][data-j="${j}"]`);
        if (el) el.value = fmtKg(e.sets[j].kg);
      }
    if (s.done) { // other sets' badges move too; they redraw on the next tap, so typing isn't interrupted
      L.markPRs(S, exOf(e.exId));
      const b = document.querySelector(`button[data-act=tick][data-i="${d.i}"][data-j="${d.j}"]`);
      if (b) { b.className = 'tick ' + (s.pr ? 'pr' : 'on'); b.textContent = s.pr ? 'PR' : '✓'; }
    }
    save();
  },
  // Fixing a set in a past workout: PR badges are re-marked for that exercise, history and today's workout.
  pset: (d, t) => {
    const e = S.workouts.find(w => w.id === d.w).entries[+d.i], s = e.sets[+d.j], ex = exOf(e.exId);
    s[d.k] = d.k === 'reps' ? Math.round(num(t.value)) : num(t.value);
    L.markPRs(S, ex);
    save();
  },
  cardio: (d, t) => { S.active.entries[+d.i].cardio[d.k] = t.value.trim(); save(); },
  entryRest: (d, t) => { S.active.entries[+d.i].rest = +t.value; save(); },
  swap: (d, t) => {
    if (t.value === 'new') { newFor = +d.i; render(); }
    else if (t.value) { swapTo(+d.i, t.value); save(); render(); }
  },
  note: (d, t) => { S.exercises.find(e => e.id === d.id).note = t.value.trim(); save(); },
  exName: (d, t) => {
    const v = t.value.trim(), ex = S.exercises.find(e => e.id === d.id);
    if (v && !taken(v, ex)) { ex.name = v; save(); return; }
    if (v) alert('Another exercise already has that name.');
    t.value = ex.name;
  },
  exProp: (d, t) => { const ex = S.exercises.find(e => e.id === d.id); ex[d.k] = t.type === 'checkbox' ? t.checked : +t.value; save(); render(); },
};

document.addEventListener('click', e => {
  const t = e.target.closest('[data-act]');
  if (!t || !ACT[t.dataset.act]) return;
  if (t.dataset.v === 'ex') prevView = view.slice();
  ACT[t.dataset.act](t.dataset, t);
});
const onField = e => { const t = e.target; if (t.dataset && FIELD[t.dataset.f]) FIELD[t.dataset.f](t.dataset, t); };
document.addEventListener('input', e => { if (e.target.id === 'find') showHits(e.target); else if (e.target.classList.contains('num')) onField(e); });
document.addEventListener('change', e => { if (!e.target.classList.contains('num')) onField(e); });
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'find') { e.preventDefault(); document.querySelector('#hits .list-item')?.click(); } });
// Tapping a number box selects it, so typing replaces the value instead of adding to it.
// The search box rolls up to the top once the keyboard is out, so its matches show above the keyboard.
document.addEventListener('focusin', e => {
  const t = e.target;
  if (t.classList.contains('num')) setTimeout(() => t.setSelectionRange(0, t.value.length), 0);
  if (t.id === 'find') setTimeout(() => t.scrollIntoView({ block: 'start', behavior: 'smooth' }), 350);
});

// ---------- boot ----------
(async () => {
  try {
    const raw = await idb('get', 'state');
    S = raw ? JSON.parse(raw) : L.fresh();
    const moved = await movePhotos(S).catch(() => true); // a failed move keeps the rest inside the data, which still works
    if (!raw || L.migrate(S) || moved) save();
    // Photos nothing points to any more (deleted, discarded, retaken, restored over) go once at start.
    const used = new Set(L.photos(S).map(c => c.photo));
    for (const k of await idb('keys').catch(() => [])) if (k.startsWith('p_') && !used.has(k)) idb('delete', k);
  } catch (e) {
    app.innerHTML = `<div class="card">Could not open your data: ${esc(e.message)}</div>`;
    return;
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  if (S.active) { keepAwake(); view = ['workout']; }
  render();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js');
})();
