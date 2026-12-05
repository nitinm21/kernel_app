import fs from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { emptyRun, runState, type RunControl } from "./agent";
import { AGENT_MODEL, JUDGE_MODEL } from "./clients";
import type { BrowserMode, PriorAttempt, Registry, RunResult, Sweep, SweepEvent, SweepMeta } from "./types";

export const DATA_DIR = path.join(process.cwd(), "data");
const SWEEPS_DIR = path.join(DATA_DIR, "sweeps");
const REGISTRY_FILE = path.join(process.cwd(), "src", "data", "registries.json");

/** Kernel's free plan allows 5 browsers at once. */
export const MAX_CONCURRENCY = Number(process.env.SWEEP_CONCURRENCY ?? 5);

interface LiveSweep {
  sweep: Sweep;
  abort: AbortController;
  /** States with a run in flight, sweep or retry. */
  busy: Set<string>;
  /** One control per run in flight, so a person can take the browser and hand it back. */
  controls: Map<string, RunControl>;
}

// Survive hot reloads in `next dev`: keep running sweeps on globalThis.
const g = globalThis as unknown as { __sweeps?: Map<string, LiveSweep> };
const live = (g.__sweeps ??= new Map<string, LiveSweep>());

export function loadRegistries(): Registry[] {
  return JSON.parse(readFileSync(REGISTRY_FILE, "utf8")) as Registry[];
}

function newId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Spread the states across the map so the fill does not crawl in alphabetical order. */
function runOrder(regs: Registry[]): Registry[] {
  const out: Registry[] = [];
  const pool = [...regs];
  let i = 0;
  while (pool.length) {
    i = (i + 7) % pool.length;
    out.push(pool.splice(i, 1)[0]);
  }
  return out;
}

async function persist(sweep: Sweep) {
  const dir = path.join(SWEEPS_DIR, sweep.id);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `sweep.${process.pid}.tmp`);
  await fs.writeFile(tmp, JSON.stringify(sweep));
  await fs.rename(tmp, path.join(dir, "sweep.json"));
}

/** Apply agent events to the in-memory sweep so the polling UI sees progress inside a run. */
function applyEvent(sweep: Sweep, e: SweepEvent) {
  if (e.type === "run_started") {
    const run = sweep.runs[e.abbr];
    run.status = "running";
    run.startedAt = e.at;
    run.sessionId = e.sessionId;
    run.liveViewUrl = e.liveViewUrl;
  } else if (e.type === "run_step") {
    const run = sweep.runs[e.abbr];
    if (!run.steps.some((s) => s.index === e.step.index)) run.steps.push(e.step);
    run.finalShot = e.step.shot ?? run.finalShot;
    run.finalUrl = e.step.url;
  } else if (e.type === "run_waiting") {
    const run = sweep.runs[e.abbr];
    run.status = "waiting_human";
    run.waitingSince = e.at;
    run.waitReason = e.reason;
  } else if (e.type === "run_resumed") {
    const run = sweep.runs[e.abbr];
    run.status = "running";
    run.waitingSince = null;
    run.humanTurns = (run.humanTurns ?? 0) + 1;
  } else if (e.type === "run_judging") {
    sweep.runs[e.abbr].status = "judging";
  } else if (e.type === "run_finished") {
    sweep.runs[e.abbr] = e.run;
  }
}

function excludedRun(reg: Registry, query: string, mode: BrowserMode): RunResult {
  const run = emptyRun(reg, query, mode);
  run.status = "done";
  run.outcome = "excluded";
  run.excludedReason = reg.terms_quote ?? "The registry's terms of use forbid automated access.";
  run.startedAt = run.endedAt = Date.now();
  return run;
}

function failedRun(reg: Registry, query: string, mode: BrowserMode, message: string, base?: Partial<RunResult>): RunResult {
  const run = { ...emptyRun(reg, query, mode), ...base };
  run.status = "done";
  run.outcome = "error";
  run.error = message.slice(0, 400);
  run.endedAt = Date.now();
  return run;
}

export interface StartOptions {
  query: string;
  mode: BrowserMode;
  states?: string[];
  label?: string | null;
  concurrency?: number;
}

export function activeSweep(): Sweep | null {
  for (const l of live.values()) if (l.sweep.status === "running") return l.sweep;
  return null;
}

function busyCount(): number {
  let n = 0;
  for (const l of live.values()) n += l.busy.size;
  return n;
}

export async function startSweep(opts: StartOptions): Promise<Sweep> {
  const running = activeSweep();
  if (running) throw new Error(`A sweep for "${running.query}" is still running. Wait for it to finish or stop it.`);
  if (busyCount() > 0) throw new Error("Retries are still running. Wait for them to finish.");
  const query = opts.query.trim().slice(0, 80);
  if (!query) throw new Error("Type a business name to search.");

  const all = loadRegistries();
  const wanted = opts.states?.length ? new Set(opts.states.map((s) => s.toUpperCase())) : null;
  const regs = runOrder(all.filter((r) => !wanted || wanted.has(r.abbr)));
  if (!regs.length) throw new Error("No matching states.");

  const meta: SweepMeta = {
    id: newId(),
    query,
    mode: opts.mode,
    label: opts.label ?? null,
    createdAt: Date.now(),
    endedAt: null,
    status: "running",
    concurrency: Math.max(1, Math.min(MAX_CONCURRENCY, opts.concurrency ?? MAX_CONCURRENCY)),
    agentModel: AGENT_MODEL,
    judgeModel: JUDGE_MODEL,
  };
  const sweep: Sweep = { ...meta, runs: {} };
  // States whose terms forbid automated use are settled at once, so the map shows them from the first second.
  for (const r of regs) sweep.runs[r.abbr] = r.terms_automation === "prohibits" ? excludedRun(r, query, opts.mode) : emptyRun(r, query, opts.mode);

  const entry: LiveSweep = { sweep, abort: new AbortController(), busy: new Set(), controls: new Map() };
  live.set(meta.id, entry);
  await persist(sweep);

  // Worker pool. Each worker takes the next state until none are left.
  const queue = regs.filter((r) => r.terms_automation !== "prohibits");
  const worker = async () => {
    for (;;) {
      const reg = queue.shift();
      if (!reg) return;
      if (entry.abort.signal.aborted) continue;
      const relDir = `sweeps/${meta.id}/${reg.abbr}/a1`;
      entry.busy.add(reg.abbr);
      const control: RunControl = { takeoverRequested: false, release: null };
      entry.controls.set(reg.abbr, control);
      try {
        await runState({
          registry: reg,
          query,
          mode: opts.mode,
          dir: path.join(DATA_DIR, relDir),
          relDir,
          emit: (e) => applyEvent(sweep, e),
          signal: entry.abort.signal,
          control,
        });
      } catch (e) {
        sweep.runs[reg.abbr] = failedRun(reg, query, opts.mode, (e as Error).message);
      } finally {
        entry.busy.delete(reg.abbr);
        entry.controls.delete(reg.abbr);
      }
      await persist(sweep).catch(() => {});
    }
  };

  void (async () => {
    await Promise.all(Array.from({ length: meta.concurrency }, worker));
    sweep.status = entry.abort.signal.aborted ? "canceled" : "done";
    sweep.endedAt = Date.now();
    // States that never started stay queued in a stopped sweep. Mark them so the UI settles.
    for (const run of Object.values(sweep.runs)) {
      if (run.status !== "done") {
        run.status = "done";
        run.outcome ??= null;
      }
    }
    await persist(sweep).catch(() => {});
  })();

  return sweep;
}

export function cancelSweep(id: string): boolean {
  const entry = live.get(id);
  if (!entry || entry.sweep.status !== "running") return false;
  entry.abort.abort();
  return true;
}

async function entryFor(id: string): Promise<LiveSweep | null> {
  if (!/^[\w-]+$/.test(id)) return null;
  const existing = live.get(id);
  if (existing) {
    // An entry kept across a hot reload can predate a newer field.
    existing.controls ??= new Map();
    return existing;
  }
  const file = path.join(SWEEPS_DIR, id, "sweep.json");
  if (!existsSync(file)) return null;
  const sweep = JSON.parse(await fs.readFile(file, "utf8")) as Sweep;
  // A sweep left "running" on disk belongs to a process that died. Close it.
  if (sweep.status === "running") {
    sweep.status = "canceled";
    for (const run of Object.values(sweep.runs)) if (run.status !== "done") run.status = "done";
  }
  const entry: LiveSweep = { sweep, abort: new AbortController(), busy: new Set(), controls: new Map() };
  live.set(id, entry);
  return entry;
}

export async function getSweep(id: string): Promise<Sweep | null> {
  return (await entryFor(id))?.sweep ?? null;
}

/**
 * Run chosen states of a finished sweep again, usually with the other browser mode.
 * The earlier attempt is kept in `previous` so the UI can show what changed.
 */
export async function retryStates(
  id: string,
  abbrs: string[],
  mode: BrowserMode,
  assist = false,
): Promise<{ started: string[]; skipped: string[] }> {
  const entry = await entryFor(id);
  if (!entry) throw new Error("No sweep with that id.");
  const sweep = entry.sweep;
  if (sweep.status === "running") throw new Error("Wait for the sweep to finish before you retry states.");
  const other = activeSweep();
  if (other) throw new Error(`A sweep for "${other.query}" is running. Wait for it to finish.`);

  const regs = new Map(loadRegistries().map((r) => [r.abbr, r]));
  const started: string[] = [];
  const skipped: string[] = [];
  const queue: Registry[] = [];
  for (const raw of abbrs) {
    const abbr = raw.toUpperCase();
    const reg = regs.get(abbr);
    const run = sweep.runs[abbr];
    if (!reg || !run || entry.busy.has(abbr) || reg.terms_automation === "prohibits") {
      skipped.push(abbr);
      continue;
    }
    // Mark as queued at once so the UI shows the pending retry.
    const prior: PriorAttempt = {
      attempt: run.attempt,
      mode: run.mode,
      outcome: run.outcome,
      finalShot: run.finalShot,
      browserSeconds: run.browserSeconds,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      vendors: run.signals.vendors,
      steps: run.steps.length,
    };
    const next = emptyRun(reg, sweep.query, mode);
    next.attempt = run.attempt + 1;
    next.previous = [...run.previous, prior];
    next.assisted = assist;
    sweep.runs[abbr] = next;
    entry.busy.add(abbr);
    queue.push(reg);
    started.push(abbr);
  }

  const worker = async () => {
    for (;;) {
      const reg = queue.shift();
      if (!reg) return;
      const pending = sweep.runs[reg.abbr];
      const relDir = `sweeps/${sweep.id}/${reg.abbr}/a${pending.attempt}`;
      const control: RunControl = { takeoverRequested: false, release: null };
      entry.controls.set(reg.abbr, control);
      try {
        await runState({
          registry: reg,
          query: sweep.query,
          mode,
          dir: path.join(DATA_DIR, relDir),
          relDir,
          emit: (e) => applyEvent(sweep, e),
          attempt: pending.attempt,
          previous: pending.previous,
          assist,
          control,
        });
      } catch (e) {
        sweep.runs[reg.abbr] = failedRun(reg, sweep.query, mode, (e as Error).message, {
          attempt: pending.attempt,
          previous: pending.previous,
        });
      } finally {
        entry.busy.delete(reg.abbr);
        entry.controls.delete(reg.abbr);
      }
      await persist(sweep).catch(() => {});
    }
  };
  void Promise.all(Array.from({ length: Math.min(MAX_CONCURRENCY, queue.length) }, worker));
  return { started, skipped };
}

/**
 * A person's controls for one run in flight.
 *   take      ask the agent to pause at its next step and give up the browser
 *   handback  return the browser to the agent
 *   end       stop the run where it is; the judge reads the page as the person left it
 */
export async function controlRun(id: string, abbr: string, action: "take" | "handback" | "end"): Promise<{ ok: boolean; reason?: string }> {
  const entry = await entryFor(id);
  const key = abbr.toUpperCase();
  const control = entry?.controls.get(key);
  const run = entry?.sweep.runs[key];
  if (!entry || !control || !run) return { ok: false, reason: "No browser is open for this state right now." };
  if (action === "take") {
    if (run.status === "waiting_human") return { ok: true };
    if (run.status !== "running") return { ok: false, reason: "The agent is already finishing this state." };
    control.takeoverRequested = true;
    return { ok: true };
  }
  if (!control.release) return { ok: false, reason: "You do not have the browser for this state." };
  control.release(action === "handback" ? "resume" : "end");
  return { ok: true };
}

export interface SweepSummary extends SweepMeta {
  total: number;
  counts: Record<string, number>;
  browserSeconds: number;
}

export function summarize(sweep: Sweep): SweepSummary {
  const counts: Record<string, number> = {};
  let browserSeconds = 0;
  const runs: RunResult[] = Object.values(sweep.runs);
  for (const r of runs) {
    if (r.outcome) counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
    browserSeconds += r.browserSeconds + r.previous.reduce((n, p) => n + p.browserSeconds, 0);
  }
  return {
    id: sweep.id,
    query: sweep.query,
    mode: sweep.mode,
    label: sweep.label,
    createdAt: sweep.createdAt,
    endedAt: sweep.endedAt,
    status: sweep.status,
    concurrency: sweep.concurrency,
    agentModel: sweep.agentModel,
    judgeModel: sweep.judgeModel,
    total: runs.length,
    counts,
    browserSeconds,
  };
}

export async function listSweeps(): Promise<SweepSummary[]> {
  if (!existsSync(SWEEPS_DIR)) return [];
  const out: SweepSummary[] = [];
  for (const id of await fs.readdir(SWEEPS_DIR)) {
    if (id.startsWith("cli-")) continue;
    const sweep = await getSweep(id);
    if (sweep) out.push(summarize(sweep));
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}
