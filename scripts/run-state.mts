// Run one state from the command line: node --env-file=.env --import tsx scripts/run-state.mts FL "Walmart" direct [url]
import path from 'node:path';
import fs from 'node:fs';
import { runState } from '../src/lib/agent';
import { localFiles } from '../src/lib/localFiles';
import type { Registry, BrowserMode } from '../src/lib/types';

const [abbr = 'FL', query = 'Walmart', mode = 'direct', urlArg] = process.argv.slice(2);
const file = path.join(process.cwd(), 'src/data/registries.json');
const all: Registry[] = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
let reg = all.find((r) => r.abbr === abbr);
if (urlArg || !reg) {
  reg = { abbr, state: abbr, agency: '', search_url: urlArg!, free_no_login: 'unknown', captcha: 'unknown', terms_url: null, terms_automation: 'not_found', terms_quote: null, robots: 'none', notes: '', ...(reg ?? {}), ...(urlArg ? { search_url: urlArg } : {}) } as Registry;
}
if (!reg.search_url) throw new Error('no search url for ' + abbr);
const id = `cli-${Date.now()}`;
const relDir = `sweeps/${id}/${abbr}`;
const run = await runState({
  registry: reg, query, mode: mode as BrowserMode,
  relDir, ...localFiles(relDir),
  emit: (e) => {
    if (e.type === 'run_started') console.log('live view:', e.liveViewUrl);
    if (e.type === 'run_step') console.log(`  [${e.step.index}] ${e.step.action}  (${e.step.ms}ms)${e.step.error ? '  ERR ' + e.step.error : ''}\n      ${e.step.thought}\n      -> ${e.step.url}  navs=${e.step.navs.map((n) => n.status).join(',')}`);
  },
});
console.log(JSON.stringify({ outcome: run.outcome, agent: run.agentOutcome, note: run.agentNote, disputed: run.disputed, matches: run.matches, judge: run.judge, signals: run.signals, secs: run.browserSeconds, tokens: run.modelTokens, error: run.error, shot: run.finalShot }, null, 1));
