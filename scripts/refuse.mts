// Re-apply the verdict rule to a stored sweep, without running any browser. Usage: refuse.mts <sweepId>
import fs from 'node:fs';
import { fuseVerdict } from '../src/lib/verdict';
const id = process.argv[2];
const file = `data/sweeps/${id}/sweep.json`;
const sweep = JSON.parse(fs.readFileSync(file, 'utf8'));
let changed = 0;
for (const run of Object.values<any>(sweep.runs)) {
  if (!run.judge || run.outcome === 'excluded' || run.outcome === 'error') continue;
  const f = fuseVerdict(run.agentOutcome, run.judge);
  if (f.outcome !== run.outcome) { console.log(run.abbr, run.outcome, '->', f.outcome, `(agent ${run.agentOutcome}, judge ${run.judge.outcome} ${run.judge.outcomeProbabilities[0].probability.toFixed(2)}, basis ${f.basis})`); changed++; }
  run.outcome = f.outcome; run.disputed = f.disputed; run.verdictBasis = f.basis;
}
fs.writeFileSync(file, JSON.stringify(sweep));
console.log('changed', changed);
