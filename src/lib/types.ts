// Shared types for the registry sweep. Used by the server, the scripts, and the UI.

export type BrowserMode = "direct" | "stealth";

/** Final outcome of one state run, after the judge has looked at the evidence. */
export type Outcome =
  | "found" // results list shows the business
  | "no_match" // search ran, registry says no such name
  | "blocked" // block page, access denied, rate limit
  | "captcha" // human verification stopped the search
  | "login_required" // account or payment needed
  | "site_error" // outage, 5xx, broken page
  | "agent_error" // the site worked, the agent failed to finish
  | "excluded" // not run, the registry's terms forbid automated use
  | "error"; // our own infrastructure failed (Kernel or OpenAI call)

/** "waiting_human" means the agent is paused and a person controls the browser. */
export type RunStatus = "queued" | "running" | "waiting_human" | "judging" | "done";

export interface Registry {
  abbr: string;
  state: string;
  agency: string;
  search_url: string;
  free_no_login: boolean | "unknown";
  captcha: string;
  terms_url: string | null;
  terms_automation: "prohibits" | "restricts" | "silent" | "not_found";
  terms_quote: string | null;
  robots: "disallows" | "allows" | "none" | "unreachable";
  notes: string;
  /** Optional hint for the agent, written after a failed run was inspected. */
  hint?: string;
}

export interface Match {
  name: string;
  entity_id: string | null;
  status: string | null;
}

export interface NavResponse {
  url: string;
  status: number;
  server: string | null;
  mitigated: string | null;
}

export interface XhrResponse {
  method: string;
  url: string;
  status: number;
  bytes: number | null;
  /** True when the response body looks like a bot-protection challenge, not data. */
  challenge: boolean;
  /** Request type: xhr, fetch, script, or stylesheet. */
  kind?: string;
}

export interface ProtectionSignals {
  /** Cookie names only. Values are never stored. */
  cookies: string[];
  /** Challenge widgets seen in the DOM, for example "recaptcha" or "turnstile". */
  widgets: string[];
  /** Vendors inferred from headers, cookies, and challenge markers. */
  vendors: string[];
}

export interface StepRecord {
  index: number;
  action: string; // human readable, for example: fill "Walmart" into Business Name
  thought: string;
  url: string;
  title: string;
  error: string | null;
  navs: NavResponse[];
  xhrs?: XhrResponse[];
  shot: string | null; // evidence path relative to the data dir
  ms: number; // wall time of the step, model call included
  at: number; // epoch ms when the step ended
}

export interface JudgeVerdict {
  outcome: Outcome;
  confidence: number;
  /** Probability per outcome label, from the Decisions API. */
  outcomeProbabilities: { value: string; probability: number }[];
  /** P(the results on screen include the searched business). */
  resultsVisible: number;
  /** P(the website, not the agent, stopped the search). */
  siteStoppedAgent: number;
  model: string;
  inputTokens: number;
  ms: number;
}

export interface RunResult {
  abbr: string;
  state: string;
  mode: BrowserMode;
  query: string;
  status: RunStatus;
  outcome: Outcome | null;
  /** What the agent itself reported before the judge ran. */
  agentOutcome: string | null;
  agentNote: string | null;
  matches: Match[];
  steps: StepRecord[];
  signals: ProtectionSignals;
  judge: JudgeVerdict | null;
  /** True when the agent and the judge disagree on the outcome. */
  disputed: boolean;
  /** Whose reading the final outcome follows. See fuseVerdict in src/lib/verdict.ts. */
  verdictBasis?: "judge" | "agent" | "agent_and_judge";
  finalUrl: string | null;
  finalShot: string | null;
  sessionId: string | null;
  liveViewUrl: string | null;
  startedAt: number | null;
  endedAt: number | null;
  browserSeconds: number;
  modelTokens: { input: number; output: number; cached: number };
  error: string | null;
  excludedReason?: string | null;
  /** True when this attempt was started so that a person can help the agent past a wall. */
  assisted?: boolean;
  /** How many times a person held the browser during this attempt, and for how long in total. */
  humanTurns?: number;
  humanSeconds?: number;
  /** Set while the run waits for the person. */
  waitingSince?: number | null;
  waitReason?: string | null;
  /** How long the person can hold the browser in this turn before the run ends by itself. */
  waitLimitSeconds?: number;
  /** 1 for the first try. A retry (for example with a stealth browser) increments it. */
  attempt: number;
  /** Earlier attempts for this state in the same sweep, oldest first. */
  previous: PriorAttempt[];
}

export interface PriorAttempt {
  attempt: number;
  mode: BrowserMode;
  outcome: Outcome | null;
  finalShot: string | null;
  browserSeconds: number;
  startedAt: number | null;
  endedAt: number | null;
  vendors: string[];
  steps: number;
}

export interface SweepMeta {
  id: string;
  query: string;
  mode: BrowserMode;
  label: string | null;
  createdAt: number;
  endedAt: number | null;
  status: "running" | "done" | "canceled";
  concurrency: number;
  agentModel: string;
  judgeModel: string;
  /** Hosted store only: a published sweep that never expires. */
  pinned?: boolean;
}

export interface Sweep extends SweepMeta {
  runs: Record<string, RunResult>;
}

/** Events streamed to the UI and stored for replay. */
export type SweepEvent =
  | { type: "sweep_started"; at: number; sweep: SweepMeta }
  | { type: "run_started"; at: number; abbr: string; sessionId: string; liveViewUrl: string | null }
  | { type: "run_step"; at: number; abbr: string; step: StepRecord }
  | { type: "run_waiting"; at: number; abbr: string; reason: string; limitSeconds: number }
  | { type: "run_resumed"; at: number; abbr: string }
  | { type: "run_judging"; at: number; abbr: string }
  | { type: "run_finished"; at: number; abbr: string; run: RunResult }
  | { type: "sweep_finished"; at: number; status: "done" | "canceled" };

/** Headful browser price per second, from Kernel's pricing page on 2026-12-02. */
export const HEADFUL_USD_PER_SECOND = 0.0001333336;

export const OUTCOME_LABEL: Record<Outcome, string> = {
  found: "Found",
  no_match: "No match",
  blocked: "Blocked",
  captcha: "CAPTCHA",
  login_required: "Login or fee",
  site_error: "Site error",
  agent_error: "Agent error",
  excluded: "Excluded by terms",
  error: "Run failed",
};
