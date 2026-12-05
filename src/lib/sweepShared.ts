import registryData from "@/data/registries.json";
import { emptyRun } from "./agent";
import type { BrowserMode, PriorAttempt, Registry, RunResult, Sweep, SweepEvent, SweepMeta } from "./types";

// Parts of the sweep logic that do not depend on where the sweep runs or where it is stored.

/** Kernel's free plan allows 5 browsers at once. */
export const MAX_CONCURRENCY = Number(process.env.SWEEP_CONCURRENCY ?? 5);

export function loadRegistries(): Registry[] {
  return registryData as Registry[];
}

export function newId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

/** Spread the states across the map so the fill does not crawl in alphabetical order. */
export function runOrder(regs: Registry[]): Registry[] {
  const out: Registry[] = [];
  const pool = [...regs];
  let i = 0;
  while (pool.length) {
    i = (i + 7) % pool.length;
    out.push(pool.splice(i, 1)[0]);
  }
  return out;
}

/** Apply agent events to a sweep so the polling UI sees progress inside a run. */
export function applyEvent(sweep: Pick<Sweep, "runs">, e: SweepEvent) {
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
    run.waitLimitSeconds = e.limitSeconds;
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

export function excludedRun(reg: Registry, query: string, mode: BrowserMode): RunResult {
  const run = emptyRun(reg, query, mode);
  run.status = "done";
  run.outcome = "excluded";
  run.excludedReason = reg.terms_quote ?? "The registry's terms of use forbid automated access.";
  run.startedAt = run.endedAt = Date.now();
  return run;
}

export function failedRun(reg: Registry, query: string, mode: BrowserMode, message: string, base?: Partial<RunResult>): RunResult {
  const run = { ...emptyRun(reg, query, mode), ...base };
  run.status = "done";
  run.outcome = "error";
  run.error = message.slice(0, 400);
  run.endedAt = Date.now();
  return run;
}

/** The placeholder for a new attempt on a state. The finished attempt moves to `previous`. */
export function nextAttempt(reg: Registry, run: RunResult, query: string, mode: BrowserMode, assist: boolean): RunResult {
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
  const next = emptyRun(reg, query, mode);
  next.attempt = run.attempt + 1;
  next.previous = [...run.previous, prior];
  next.assisted = assist;
  return next;
}

export interface StartOptions {
  query: string;
  mode: BrowserMode;
  states?: string[];
  label?: string | null;
  concurrency?: number;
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
    pinned: sweep.pinned,
    total: runs.length,
    counts,
    browserSeconds,
  };
}
