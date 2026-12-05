import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { emptyRun, runState, type RunControl } from "./agent";
import { AGENT_MODEL, JUDGE_MODEL } from "./clients";
import { HOSTED, hostedActiveId, hostedCancel, hostedControl, hostedGet, hostedList, hostedRetry, hostedStart } from "./hosted";
import { DATA_DIR, localFiles } from "./localFiles";
import {
  MAX_CONCURRENCY,
  applyEvent,
  excludedRun,
  failedRun,
  loadRegistries,
  newId,
  nextAttempt,
  runOrder,
  summarize,
  type StartOptions,
  type SweepSummary,
} from "./sweepShared";
import type { BrowserMode, Registry, Sweep, SweepMeta } from "./types";

// The sweep manager. On your machine a sweep lives in this server's memory and is saved under data/.
// On Vercel every function below hands over to the hosted engine in ./hosted.ts.

export { DATA_DIR, MAX_CONCURRENCY, loadRegistries, summarize };
export type { StartOptions, SweepSummary };

const SWEEPS_DIR = path.join(DATA_DIR, "sweeps");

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

async function persist(sweep: Sweep) {
  const dir = path.join(SWEEPS_DIR, sweep.id);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `sweep.${process.pid}.tmp`);
  await fs.writeFile(tmp, JSON.stringify(sweep));
  await fs.rename(tmp, path.join(dir, "sweep.json"));
}

function activeSweep(): Sweep | null {
  for (const l of live.values()) if (l.sweep.status === "running") return l.sweep;
  return null;
}

/** The id of the sweep that has browsers at work, if any. */
export async function activeSweepId(): Promise<string | null> {
  if (HOSTED) return hostedActiveId();
  return activeSweep()?.id ?? null;
}

function busyCount(): number {
  let n = 0;
  for (const l of live.values()) n += l.busy.size;
  return n;
}

/** `origin` is the app's own address. The hosted engine calls itself there to start workers. */
export async function startSweep(opts: StartOptions, origin: string): Promise<Sweep> {
  if (HOSTED) return hostedStart(opts, origin);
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
          relDir,
          ...localFiles(relDir),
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

export async function cancelSweep(id: string): Promise<boolean> {
  if (HOSTED) return hostedCancel(id);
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

export async function getSweep(id: string, origin: string): Promise<Sweep | null> {
  if (HOSTED) return hostedGet(id, origin);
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
  assist: boolean,
  origin: string,
): Promise<{ started: string[]; skipped: string[] }> {
  if (HOSTED) return hostedRetry(id, abbrs, mode, assist, origin);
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
    const next = nextAttempt(reg, run, sweep.query, mode, assist);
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
          relDir,
          ...localFiles(relDir),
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
  if (HOSTED) return hostedControl(id, abbr, action);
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

export async function listSweeps(): Promise<SweepSummary[]> {
  if (HOSTED) return hostedList();
  if (!existsSync(SWEEPS_DIR)) return [];
  const out: SweepSummary[] = [];
  for (const id of await fs.readdir(SWEEPS_DIR)) {
    if (id.startsWith("cli-")) continue;
    const sweep = (await entryFor(id))?.sweep;
    if (sweep) out.push(summarize(sweep));
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}
