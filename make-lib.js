// Builds lib.js, the exercise list behind "Add exercise" search, from MoveKit's open exercise database.
// Usage: curl -sLo /tmp/ex.json https://cdn.jsdelivr.net/gh/movekit-dev/exercise-database@v1.0.20261210/data/exercises.json
//        node make-lib.js /tmp/ex.json > lib.js
const fs = require('fs');
const src = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).exercises;

// Names keep proper nouns and abbreviations (RDL, EZ, T-bar); every other word after the first goes lower case.
const PROPER = new Set('Romanian Bulgarian Jefferson Russian Cossack Pallof Turkish Nordic Arnold Cuban Thomas Zottman Bayesian Bradford Copenhagen Meadows Roman Yates Zercher Smith'.split(' '));
const sentence = s => s.replace(/[A-Za-z]+/g, (w, i) => i === 0 || PROPER.has(w) || w === w.toUpperCase() ? w : w.toLowerCase());
const equip = e => {
  const q = e.equipment.filter(x => x !== 'Bench')[0] || e.equipment[0] || '';
  return q === 'Cable Machine' ? 'cable' : q.toLowerCase();
};

const seen = new Set(), rows = [];
for (const e of src) {
  if ((e.movementPattern || []).some(p => p === 'Stretch' || p === 'Mobility')) continue;
  const name = sentence(e.name);
  if (seen.has(name.toLowerCase())) continue;
  seen.add(name.toLowerCase());
  const cardio = (e.movementPattern || []).includes('Cardio');
  // per dumbbell = a dumbbell in each hand, or one side at a time; not one dumbbell held for both sides (Russian twist)
  const perDb = e.equipment.includes('Dumbbell') && (e.implementsNeeded === 2 || e.isUnilateral) && !/goblet|pullover/i.test(name);
  const aliases = [...new Set(e.aliases.map(sentence))].filter(a => a.toLowerCase() !== name.toLowerCase());
  rows.push([name, e.primaryMuscles[0] || '', equip(e), cardio ? 2 : perDb ? 1 : 0, aliases.join('|')]);
}
rows.sort((a, b) => a[0].localeCompare(b[0]));

process.stdout.write(`// ${rows.length} exercises for "Add exercise" search (stretches and mobility drills left out).
// Exercise data by MoveKit (https://movekit.com), licensed under CC BY 4.0, from
// https://github.com/movekit-dev/exercise-database v1.0.20261210. Changed: names in sentence case, fields cut down.
// Row: [name, main muscle, equipment, type (0 strength, 1 strength with weight per dumbbell, 2 cardio), "nickname|nickname"]. Made by make-lib.js.
const LIB = [
${rows.map(r => JSON.stringify(r)).join(',\n')}
];
if (typeof module !== 'undefined') module.exports = LIB;
`);
