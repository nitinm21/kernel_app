import { HEADFUL_USD_PER_SECOND, type Outcome, type RunResult, type Sweep } from "./types";

/** What the map shows for a state: an outcome, or a progress state. */
export type Paint = Outcome | "queued" | "running" | "waiting_human" | "not_run";

/** Where the owner name in the header links. */
export const PORTFOLIO_URL = "https://github.com/nitinm21";

export const PAINT_ORDER: Paint[] = [
  "found",
  "no_match",
  "captcha",
  "blocked",
  "login_required",
  "site_error",
  "agent_error",
  "error",
  "excluded",
  "waiting_human",
  "running",
  "queued",
  "not_run",
];

export const PAINT: Record<Paint, { label: string; color: string; ink: string; soft: string; help: string }> = {
  found: { label: "Found", color: "#30a46c", ink: "#ffffff", soft: "#e6f6ec", help: "The results list shows the business." },
  no_match: { label: "No match", color: "#8ecfab", ink: "#113b29", soft: "#eaf6ef", help: "The search ran. The registry has no such name." },
  captcha: { label: "CAPTCHA", color: "#f5a524", ink: "#3d2700", soft: "#fef4dc", help: "A human-verification step stopped the search." },
  blocked: { label: "Blocked", color: "#e5484d", ink: "#ffffff", soft: "#fdecec", help: "The site refused the visit." },
  login_required: { label: "Login or fee", color: "#8e4ec6", ink: "#ffffff", soft: "#f4ecfb", help: "The search needs an account or a payment." },
  site_error: { label: "Site error", color: "#8b8d98", ink: "#ffffff", soft: "#f0f0f3", help: "The registry was down or broken." },
  agent_error: { label: "Agent error", color: "#3e63dd", ink: "#ffffff", soft: "#e9eefd", help: "The site worked. The agent did not finish." },
  error: { label: "Run failed", color: "#4a4b57", ink: "#ffffff", soft: "#ececf0", help: "A browser or model call failed on our side." },
  excluded: { label: "Excluded by terms", color: "#dedee5", ink: "#5d5e6c", soft: "#f3f3f6", help: "The registry's terms forbid automated use. Not searched." },
  waiting_human: { label: "Your turn", color: "#e93d82", ink: "#ffffff", soft: "#fde9f1", help: "The agent is paused. The browser is yours." },
  running: { label: "Searching", color: "#aab0f7", ink: "#1b1b20", soft: "#efeffd", help: "A browser is on this registry now." },
  queued: { label: "Waiting", color: "#ececf1", ink: "#5d5e6c", soft: "#f6f6f8", help: "Not started yet." },
  not_run: { label: "Not run", color: "#ececf1", ink: "#5d5e6c", soft: "#f6f6f8", help: "The sweep stopped before this state." },
};

export function paintOf(run: RunResult | undefined): Paint {
  if (!run) return "queued";
  if (run.status === "waiting_human") return "waiting_human";
  if (run.status === "running" || run.status === "judging") return "running";
  if (run.status === "queued") return "queued";
  return run.outcome ?? "not_run";
}

/** True while a browser is open for this state. */
export function isLive(run: RunResult | undefined): boolean {
  return !!run && (run.status === "running" || run.status === "judging" || run.status === "waiting_human");
}

/** True when a person held the browser during the attempt that reached the registry. */
export function reachedWithHelp(run: RunResult): boolean {
  return run.status === "done" && (run.humanTurns ?? 0) > 0 && (run.outcome === "found" || run.outcome === "no_match");
}

/** Outcomes where the website, not the agent, stopped the search. */
export const STOPPED_BY_SITE: Outcome[] = ["captcha", "blocked"];

const reached = (o: Outcome | null) => o === "found" || o === "no_match";

/** True when a retry reached the registry after the first attempt did not. */
export function isRescued(run: RunResult): boolean {
  if (!run.previous.length || run.status !== "done") return false;
  return !reached(run.previous[0].outcome) && reached(run.outcome);
}

export function fmtSeconds(s: number): string {
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s - m * 60)} s`;
}

/** Compact time for table cells: 42s, 1m 11s. */
export function fmtShort(s: number): string {
  if (s < 60) return `${Math.round(s)}s`;
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

export function fmtUsd(n: number): string {
  return "$" + (n < 0.01 ? n.toFixed(4) : n.toFixed(2));
}

export function pct(p: number): string {
  if (p > 0.995) return "100%";
  if (p < 0.005) return "0%";
  return `${Math.round(p * 100)}%`;
}

export interface Totals {
  total: number;
  done: number;
  counts: Partial<Record<Paint, number>>;
  browserSeconds: number;
  browserUsd: number;
  tokens: number;
  rescued: number;
  /** States a person helped the agent reach. */
  helped: number;
  elapsedMs: number;
}

export function totalsOf(sweep: Sweep, now: number): Totals {
  const counts: Partial<Record<Paint, number>> = {};
  let done = 0;
  let browserSeconds = 0;
  let tokens = 0;
  let rescued = 0;
  let helped = 0;
  const runs = Object.values(sweep.runs);
  for (const r of runs) {
    const p = paintOf(r);
    counts[p] = (counts[p] ?? 0) + 1;
    if (r.status === "done" && r.outcome) done++;
    browserSeconds += r.browserSeconds + r.previous.reduce((n, a) => n + a.browserSeconds, 0);
    tokens += r.modelTokens.input + r.modelTokens.output;
    if (reachedWithHelp(r)) helped++;
    else if (isRescued(r)) rescued++;
  }
  return {
    total: runs.length,
    done,
    counts,
    browserSeconds,
    browserUsd: browserSeconds * HEADFUL_USD_PER_SECOND,
    tokens,
    rescued,
    helped,
    elapsedMs: (sweep.endedAt ?? now) - sweep.createdAt,
  };
}

export function evidenceUrl(rel: string | null): string | null {
  return rel ? `/api/evidence/${rel}` : null;
}

export function timelineEnd(sweep: Sweep): number {
  let end = sweep.endedAt ?? sweep.createdAt;
  for (const r of Object.values(sweep.runs)) if (r.endedAt && r.endedAt > end) end = r.endedAt;
  return end;
}

/**
 * Rebuild what the sweep looked like at time `t`, from the timestamps stored on runs and steps.
 * Used by the replay control.
 */
export function sweepAt(sweep: Sweep, t: number): Sweep {
  const runs: Sweep["runs"] = {};
  for (const [abbr, run] of Object.entries(sweep.runs)) {
    const base: RunResult = { ...run, liveViewUrl: null };
    // Excluded states never ran, so they are known from the start.
    if (run.outcome === "excluded") {
      runs[abbr] = base;
      continue;
    }
    if (run.startedAt && run.startedAt <= t) {
      if (run.endedAt && run.endedAt <= t) runs[abbr] = base;
      else
        runs[abbr] = {
          ...base,
          status: "running",
          outcome: null,
          judge: null,
          matches: [],
          steps: run.steps.filter((s) => s.at <= t),
        };
      continue;
    }
    const prior = [...run.previous].reverse().find((p) => p.startedAt && p.startedAt <= t);
    if (prior) {
      const finished = !!prior.endedAt && prior.endedAt <= t;
      runs[abbr] = {
        ...base,
        mode: prior.mode,
        attempt: prior.attempt,
        previous: run.previous.filter((p) => p.attempt < prior.attempt),
        status: finished ? "done" : "running",
        outcome: finished ? prior.outcome : null,
        finalShot: finished ? prior.finalShot : null,
        browserSeconds: finished ? prior.browserSeconds : 0,
        judge: null,
        matches: [],
        steps: [],
        signals: { cookies: [], widgets: [], vendors: prior.vendors },
        startedAt: prior.startedAt,
        endedAt: prior.endedAt,
      };
      continue;
    }
    runs[abbr] = {
      ...base,
      status: "queued",
      outcome: null,
      judge: null,
      matches: [],
      steps: [],
      previous: [],
      attempt: 1,
      startedAt: null,
      endedAt: null,
      browserSeconds: 0,
      finalShot: null,
    };
  }
  const end = timelineEnd(sweep);
  return { ...sweep, runs, status: t >= end ? sweep.status : "running", endedAt: t >= end ? sweep.endedAt : null };
}
