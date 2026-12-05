import { createHash } from "node:crypto";
import { Redis } from "@upstash/redis";
import { emptyRun, runState, type RunControl } from "./agent";
import { AGENT_MODEL, JUDGE_MODEL } from "./clients";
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
import type { BrowserMode, RunResult, Sweep, SweepMeta } from "./types";

/**
 * The hosted sweep engine.
 *
 * On your machine a sweep lives in the memory of one long-running server and its evidence is on the
 * local disk. A hosted function has neither. It can be a different instance on each request, it has
 * no disk to keep, and it stops after 300 seconds. So here:
 *   - the sweep, its queue, and its screenshots are in Redis
 *   - each state is searched by its own function call (POST /api/work), which then starts the next
 *   - takeover and stop requests are keys in Redis that the working function reads once a second
 */

/** True on Vercel. Set SWEEP_STORE=redis to try the hosted engine on your machine. */
export const HOSTED = process.env.VERCEL === "1" || process.env.SWEEP_STORE === "redis";

/** A function on Vercel's Hobby plan can run for 300 seconds. One state must fit with room to spare. */
const RUN_BUDGET_MS = 250_000;
/** A lease on one of the browser slots outlives the longest possible function call. */
const SLOT_SECONDS = 320;
/** Sweeps that visitors start are removed after this many days. Published sweeps stay. */
const TTL_SECONDS = Math.round(Number(process.env.SWEEP_TTL_DAYS ?? 3) * 86_400);
/** The most state searches that the hosted app starts in one day (UTC). It limits what a public link can spend. */
export const DAILY_RUN_LIMIT = Number(process.env.DAILY_RUN_LIMIT ?? 120);

const g = globalThis as unknown as { __redis?: Redis; __lastRepair?: Map<string, number> };

export function redis(): Redis {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error("The hosted store is not configured. KV_REST_API_URL and KV_REST_API_TOKEN are missing.");
  return (g.__redis ??= new Redis({ url, token }));
}

const K = {
  meta: (id: string) => `sw:${id}:meta`,
  runs: (id: string) => `sw:${id}:runs`,
  queue: (id: string) => `sw:${id}:queue`,
  cancel: (id: string) => `sw:${id}:cancel`,
  ctl: (id: string, abbr: string) => `sw:${id}:ctl:${abbr}`,
  kick: (id: string) => `sw:${id}:kick`,
  shot: (rel: string) => `shot:${rel}`,
  slot: (n: number) => `slot:${n}`,
  day: () => `day:${new Date().toISOString().slice(0, 10)}`,
  /** Sorted set of sweep ids by creation time. */
  index: "sweeps",
  /** Hash of sweep id to its summary, for the list of past sweeps. */
  summaries: "summaries",
  /** The id of the sweep that has browsers at work. One sweep at a time, because the plan allows 5 browsers. */
  active: "active",
};

interface Job {
  abbr: string;
  mode: BrowserMode;
  assist: boolean;
}

const SLOTS = Array.from({ length: MAX_CONCURRENCY }, (_, n) => n);
const validId = (id: string) => /^[\w-]+$/.test(id);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The secret that /api/work accepts. Derived from the store token, so no extra variable is needed. */
export function workSecret(): string {
  const seed = process.env.WORK_SECRET ?? process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN ?? "";
  return createHash("sha256").update(`registry-sweep-work:${seed}`).digest("hex");
}

/** Where the app calls itself. On Vercel, deployment URLs are protected, so use the public production domain. */
export function selfOrigin(requestUrl: string): string {
  if (process.env.VERCEL_ENV === "production" && process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  return new URL(requestUrl).origin;
}

/** Ask for `n` more worker calls. Each call answers at once and then works in the background. */
async function kick(origin: string, id: string, n = 1) {
  await Promise.all(
    Array.from({ length: n }, () =>
      fetch(`${origin}/api/work`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-work-secret": workSecret() },
        body: JSON.stringify({ id }),
      }).catch(() => null),
    ),
  );
}

async function expire(id: string, pinned: boolean | undefined) {
  if (pinned) return;
  const p = redis().pipeline();
  p.expire(K.meta(id), TTL_SECONDS);
  p.expire(K.runs(id), TTL_SECONDS);
  p.expire(K.queue(id), TTL_SECONDS);
  await p.exec();
}

async function readSweep(id: string): Promise<Sweep | null> {
  if (!validId(id)) return null;
  const p = redis().pipeline();
  p.get<SweepMeta>(K.meta(id));
  p.hgetall<Record<string, RunResult>>(K.runs(id));
  const [meta, runs] = await p.exec<[SweepMeta | null, Record<string, RunResult> | null]>();
  if (!meta) return null;
  return { ...meta, runs: runs ?? {} };
}

/** Count today's state searches before they start. Throws when the day's limit is used up. */
async function reserveRuns(n: number) {
  const r = redis();
  const key = K.day();
  const used = await r.incrby(key, n);
  await r.expire(key, 2 * 86_400);
  if (used > DAILY_RUN_LIMIT) {
    await r.decrby(key, n);
    throw new Error("This demo reached its limit of live searches for today. You can still replay any finished sweep. The limit resets at midnight UTC.");
  }
}

export async function runsLeftToday(): Promise<number> {
  const used = (await redis().get<number>(K.day())) ?? 0;
  return Math.max(0, DAILY_RUN_LIMIT - Number(used));
}

/** Take the single "browsers at work" marker for this sweep, or say who holds it. */
async function claimActive(id: string): Promise<void> {
  const r = redis();
  const ok = await r.set(K.active, id, { nx: true, ex: 1200 });
  if (ok) return;
  const holder = await r.get<string>(K.active);
  if (!holder || holder === id) {
    await r.set(K.active, id, { ex: 1200 });
    return;
  }
  const other = await r.get<SweepMeta>(K.meta(holder));
  throw new Error(`A sweep for "${other?.query ?? "another name"}" is running. Wait for it to finish.`);
}

export async function hostedActiveId(): Promise<string | null> {
  return (await redis().get<string>(K.active)) ?? null;
}

export async function hostedStart(opts: StartOptions, origin: string): Promise<Sweep> {
  const query = opts.query.trim().slice(0, 80);
  if (!query) throw new Error("Type a business name to search.");
  const all = loadRegistries();
  const wanted = opts.states?.length ? new Set(opts.states.map((s) => s.toUpperCase())) : null;
  const regs = runOrder(all.filter((r) => !wanted || wanted.has(r.abbr)));
  if (!regs.length) throw new Error("No matching states.");
  const todo = regs.filter((r) => r.terms_automation !== "prohibits");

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
  for (const reg of regs) sweep.runs[reg.abbr] = reg.terms_automation === "prohibits" ? excludedRun(reg, query, opts.mode) : emptyRun(reg, query, opts.mode);

  await claimActive(meta.id);
  try {
    await reserveRuns(todo.length);
  } catch (e) {
    await redis().del(K.active);
    throw e;
  }

  const r = redis();
  const p = r.pipeline();
  p.set(K.meta(meta.id), meta);
  p.hset(K.runs(meta.id), sweep.runs);
  if (todo.length) p.rpush(K.queue(meta.id), ...todo.map((reg): Job => ({ abbr: reg.abbr, mode: opts.mode, assist: false })));
  p.zadd(K.index, { score: meta.createdAt, member: meta.id });
  p.hset(K.summaries, { [meta.id]: summarize(sweep) });
  await p.exec();
  await expire(meta.id, false);

  if (todo.length) await kick(origin, meta.id, Math.min(meta.concurrency, todo.length));
  else await finalizeIfIdle(meta.id);
  return sweep;
}

export async function hostedRetry(id: string, abbrs: string[], mode: BrowserMode, assist: boolean, origin: string): Promise<{ started: string[]; skipped: string[] }> {
  const sweep = await readSweep(id);
  if (!sweep) throw new Error("No sweep with that id.");
  if (sweep.status === "running") throw new Error("Wait for the sweep to finish before you retry states.");
  await claimActive(id);

  const regs = new Map(loadRegistries().map((reg) => [reg.abbr, reg]));
  const started: string[] = [];
  const skipped: string[] = [];
  const next: Record<string, RunResult> = {};
  const jobs: Job[] = [];
  for (const raw of abbrs) {
    const abbr = raw.toUpperCase();
    const reg = regs.get(abbr);
    const run = sweep.runs[abbr];
    if (!reg || !run || run.status !== "done" || reg.terms_automation === "prohibits" || next[abbr]) {
      skipped.push(abbr);
      continue;
    }
    next[abbr] = nextAttempt(reg, run, sweep.query, mode, assist);
    jobs.push({ abbr, mode, assist });
    started.push(abbr);
  }
  if (!jobs.length) {
    await finalizeIfIdle(id);
    return { started, skipped };
  }
  try {
    await reserveRuns(jobs.length);
  } catch (e) {
    await finalizeIfIdle(id);
    throw e;
  }
  const p = redis().pipeline();
  p.hset(K.runs(id), next);
  p.rpush(K.queue(id), ...jobs);
  await p.exec();
  await expire(id, sweep.pinned);
  await kick(origin, id, Math.min(MAX_CONCURRENCY, jobs.length));
  return { started, skipped };
}

export async function hostedCancel(id: string): Promise<boolean> {
  if (!validId(id)) return false;
  const meta = await redis().get<SweepMeta>(K.meta(id));
  if (!meta || meta.status !== "running") return false;
  await redis().set(K.cancel(id), "1", { ex: 900 });
  return true;
}

export async function hostedControl(id: string, abbr: string, action: "take" | "handback" | "end"): Promise<{ ok: boolean; reason?: string }> {
  if (!validId(id)) return { ok: false, reason: "No sweep with that id." };
  const key = abbr.toUpperCase();
  const run = await redis().hget<RunResult>(K.runs(id), key);
  if (!run || run.status === "done" || run.status === "queued") return { ok: false, reason: "No browser is open for this state right now." };
  if (action === "take") {
    if (run.status === "waiting_human") return { ok: true };
    if (run.status !== "running") return { ok: false, reason: "The agent is already finishing this state." };
  } else if (run.status !== "waiting_human") {
    return { ok: false, reason: "You do not have the browser for this state." };
  }
  await redis().set(K.ctl(id, key), action, { ex: 120 });
  return { ok: true };
}

/**
 * Read a sweep for the UI. While browsers are at work this also repairs the sweep, at most every
 * few seconds: it starts workers for queued states that have none, and closes the sweep when
 * nothing is left. A viewer's polling so keeps a sweep moving if a worker call was lost.
 */
export async function hostedGet(id: string, origin: string): Promise<Sweep | null> {
  let sweep = await readSweep(id);
  if (!sweep) return null;
  const open = sweep.status === "running" || Object.values(sweep.runs).some((run) => run.status !== "done");
  if (open) {
    const last = (g.__lastRepair ??= new Map<string, number>());
    if (Date.now() - (last.get(id) ?? 0) > 3000) {
      last.set(id, Date.now());
      if (await repair(id, origin)) sweep = (await readSweep(id)) ?? sweep;
    }
  }
  return sweep;
}

/** Returns true when the stored sweep changed. */
async function repair(id: string, origin: string): Promise<boolean> {
  const r = redis();
  const p = r.pipeline();
  p.llen(K.queue(id));
  p.mget<(string | null)[]>(...SLOTS.map(K.slot));
  const [queued, slots] = await p.exec<[number, (string | null)[]]>();
  const free = slots.filter((s) => !s).length;
  const mine = slots.filter((s) => s === id).length;
  if (queued > 0 && free > 0) {
    // One repair kick per sweep every few seconds, across all instances.
    if (await r.set(K.kick(id), "1", { nx: true, ex: 4 })) await kick(origin, id, Math.min(free, queued));
    return false;
  }
  if (queued === 0 && mine === 0) return finalizeIfIdle(id);
  return false;
}

/**
 * Close the sweep when its queue is empty and no worker holds a browser slot for it.
 * Runs that are still open at that point lost their worker, so they are settled here.
 */
async function finalizeIfIdle(id: string): Promise<boolean> {
  const r = redis();
  const p = r.pipeline();
  p.llen(K.queue(id));
  p.mget<(string | null)[]>(...SLOTS.map(K.slot));
  p.exists(K.cancel(id));
  const [queued, slots, canceled] = await p.exec<[number, (string | null)[], number]>();
  if (queued > 0 || slots.some((s) => s === id)) return false;
  const sweep = await readSweep(id);
  if (!sweep) return false;

  const fixed: Record<string, RunResult> = {};
  for (const run of Object.values(sweep.runs)) {
    if (run.status === "done") continue;
    const reg = loadRegistries().find((x) => x.abbr === run.abbr)!;
    fixed[run.abbr] =
      run.status === "queued"
        ? { ...run, status: "done", outcome: null }
        : { ...failedRun(reg, run.query, run.mode, "The hosted worker stopped before this search finished.", run), liveViewUrl: null };
    sweep.runs[run.abbr] = fixed[run.abbr];
  }
  const closing = sweep.status === "running";
  if (closing) {
    sweep.status = canceled ? "canceled" : "done";
    sweep.endedAt = Date.now();
  }
  const { runs: _runs, ...meta } = sweep;
  void _runs;
  const w = r.pipeline();
  if (Object.keys(fixed).length) w.hset(K.runs(id), fixed);
  if (closing) w.set(K.meta(id), meta);
  w.hset(K.summaries, { [id]: summarize(sweep) });
  w.del(K.cancel(id));
  await w.exec();
  await expire(id, sweep.pinned);
  // Give up the "browsers at work" marker, but only if this sweep still holds it.
  if ((await r.get<string>(K.active)) === id) await r.del(K.active);
  return closing || Object.keys(fixed).length > 0;
}

async function acquireSlot(id: string): Promise<number | null> {
  for (const n of SLOTS) {
    if (await redis().set(K.slot(n), id, { nx: true, ex: SLOT_SECONDS })) return n;
  }
  return null;
}

/**
 * One worker call: take a browser slot, search one state, then ask for the next worker.
 * Called by POST /api/work after it answered, so the caller does not wait.
 */
export async function hostedWork(id: string, origin: string): Promise<void> {
  if (!validId(id)) return;
  const began = Date.now();
  const r = redis();
  const slot = await acquireSlot(id);
  if (slot === null) return;
  try {
    await r.expire(K.active, 1200);
    for (;;) {
      const job = await r.lpop<Job>(K.queue(id));
      if (!job) break;
      if (await r.exists(K.cancel(id))) {
        // The sweep was stopped. This state was not searched, which is different from a failure.
        const run = await r.hget<RunResult>(K.runs(id), job.abbr);
        if (run) await r.hset(K.runs(id), { [job.abbr]: { ...run, status: "done", outcome: null } });
        continue;
      }
      await searchOne(id, job, began);
      break;
    }
  } finally {
    await r.del(K.slot(slot));
  }
  if ((await r.llen(K.queue(id))) > 0) await kick(origin, id);
  else await finalizeIfIdle(id);
}

async function searchOne(id: string, job: Job, began: number) {
  const r = redis();
  const [meta, queuedRun] = await Promise.all([r.get<SweepMeta>(K.meta(id)), r.hget<RunResult>(K.runs(id), job.abbr)]);
  const reg = loadRegistries().find((x) => x.abbr === job.abbr);
  if (!meta || !queuedRun || !reg) return;
  const ttl = meta.pinned ? null : TTL_SECONDS;

  // A one-state view of the sweep. Agent events change it, and each change is written to the store in order.
  const view: { runs: Record<string, RunResult> } = { runs: { [job.abbr]: { ...queuedRun, status: "running", startedAt: Date.now() } } };
  let writes: Promise<unknown> = Promise.resolve();
  const write = () => {
    writes = writes.then(() => r.hset(K.runs(id), { [job.abbr]: view.runs[job.abbr] })).catch(() => {});
  };
  write();

  // The person's requests arrive as keys in the store. Read them once a second and pass them to the agent.
  const control: RunControl = { takeoverRequested: false, release: null };
  const abort = new AbortController();
  let watching = true;
  const watcher = (async () => {
    while (watching) {
      await sleep(1000);
      if (!watching) break;
      const [ctl, cancel] = await r.mget<[string | null, string | null]>(K.ctl(id, job.abbr), K.cancel(id)).catch(() => [null, null] as const);
      if (cancel) abort.abort();
      if (ctl === "take") {
        control.takeoverRequested = true;
        await r.del(K.ctl(id, job.abbr)).catch(() => {});
      } else if ((ctl === "handback" || ctl === "end") && control.release) {
        control.release(ctl === "handback" ? "resume" : "end");
        await r.del(K.ctl(id, job.abbr)).catch(() => {});
      }
    }
  })();

  try {
    await runState({
      registry: reg,
      query: meta.query,
      mode: job.mode,
      relDir: `sweeps/${id}/${job.abbr}/a${queuedRun.attempt}`,
      saveShot: async (rel, jpeg) => {
        await r.set(K.shot(rel), jpeg.toString("base64"), ttl ? { ex: ttl } : undefined);
      },
      emit: (e) => {
        applyEvent(view, e);
        write();
      },
      signal: abort.signal,
      control,
      assist: job.assist,
      attempt: queuedRun.attempt,
      previous: queuedRun.previous,
      deadlineAt: began + RUN_BUDGET_MS,
    });
  } catch (e) {
    view.runs[job.abbr] = failedRun(reg, meta.query, job.mode, (e as Error).message, { attempt: queuedRun.attempt, previous: queuedRun.previous });
    write();
  } finally {
    watching = false;
    await writes;
    await watcher.catch(() => {});
    await r.del(K.ctl(id, job.abbr)).catch(() => {});
  }
}

export async function hostedList(): Promise<SweepSummary[]> {
  const r = redis();
  const ids = await r.zrange<string[]>(K.index, 0, 39, { rev: true });
  if (!ids.length) return [];
  const p = r.pipeline();
  for (const id of ids) p.exists(K.meta(id));
  p.hgetall<Record<string, SweepSummary>>(K.summaries);
  const res = await p.exec<unknown[]>();
  const summaries = (res.at(-1) as Record<string, SweepSummary> | null) ?? {};
  const out: SweepSummary[] = [];
  const gone: string[] = [];
  ids.forEach((id, i) => {
    if (res[i] && summaries[id]) out.push(summaries[id]);
    else gone.push(id);
  });
  // Sweeps past their time to live leave the list.
  if (gone.length) {
    const w = r.pipeline();
    w.zrem(K.index, ...gone);
    w.hdel(K.summaries, ...gone);
    await w.exec().catch(() => {});
  }
  // Published sweeps first, then the newest.
  return out.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.createdAt - a.createdAt);
}

export async function hostedShot(rel: string): Promise<Buffer | null> {
  const b64 = await redis().get<string>(K.shot(rel));
  return b64 ? Buffer.from(b64, "base64") : null;
}

/** Copy a finished sweep and its screenshots into the hosted store, with no expiry. Used by scripts/publish-sweep.mts. */
export async function publishSweep(sweep: Sweep, readShot: (rel: string) => Promise<Buffer | null>): Promise<{ shots: number; missing: number }> {
  const r = redis();
  const runs: Record<string, RunResult> = {};
  const shots = new Set<string>();
  for (const run of Object.values(sweep.runs)) {
    runs[run.abbr] = { ...run, status: "done", liveViewUrl: null, sessionId: null };
    for (const step of run.steps) if (step.shot) shots.add(step.shot);
    if (run.finalShot) shots.add(run.finalShot);
    for (const prev of run.previous) if (prev.finalShot) shots.add(prev.finalShot);
  }
  const { runs: _runs, ...rest } = sweep;
  void _runs;
  const meta: SweepMeta = { ...rest, status: sweep.status === "running" ? "canceled" : sweep.status, pinned: true };
  let stored = 0;
  let missing = 0;
  const list = Array.from(shots);
  for (let i = 0; i < list.length; i += 20) {
    const p = r.pipeline();
    let any = false;
    for (const rel of list.slice(i, i + 20)) {
      const jpeg = await readShot(rel);
      if (!jpeg) {
        missing++;
        continue;
      }
      p.set(K.shot(rel), jpeg.toString("base64"));
      stored++;
      any = true;
    }
    if (any) await p.exec();
  }
  const p = r.pipeline();
  p.set(K.meta(meta.id), meta);
  p.del(K.runs(meta.id));
  p.hset(K.runs(meta.id), runs);
  p.persist(K.meta(meta.id));
  p.zadd(K.index, { score: meta.createdAt, member: meta.id });
  p.hset(K.summaries, { [meta.id]: summarize({ ...meta, runs }) });
  await p.exec();
  return { shots: stored, missing };
}

export async function unpublishSweep(id: string): Promise<number> {
  const r = redis();
  const sweep = await readSweep(id);
  if (!sweep) return 0;
  const keys = new Set<string>([K.meta(id), K.runs(id), K.queue(id)]);
  for (const run of Object.values(sweep.runs)) {
    for (const step of run.steps) if (step.shot) keys.add(K.shot(step.shot));
    if (run.finalShot) keys.add(K.shot(run.finalShot));
    for (const prev of run.previous) if (prev.finalShot) keys.add(K.shot(prev.finalShot));
  }
  const list = Array.from(keys);
  for (let i = 0; i < list.length; i += 100) await r.del(...list.slice(i, i + 100));
  await r.zrem(K.index, id);
  await r.hdel(K.summaries, id);
  return list.length;
}
