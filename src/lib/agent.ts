import { AGENT_MODEL, kernel, openai } from "./clients";
import { judgeRun } from "./judge";
import { buildStepCode, inferVendors, type Observation, type PageAction } from "./pageTools";
import type { BrowserMode, Match, Registry, RunResult, StepRecord, SweepEvent } from "./types";
import { fuseVerdict } from "./verdict";

const MAX_STEPS = Number(process.env.AGENT_MAX_STEPS ?? 12);

interface Decision {
  thought: string;
  action: "fill" | "click" | "select" | "press" | "goto" | "wait" | "finish";
  ref: string | null;
  text: string | null;
  key: string | null;
  url: string | null;
  seconds: number | null;
  outcome: "found" | "no_results" | "blocked" | "captcha" | "login_required" | "site_error" | "gave_up" | null;
  matches: Match[];
  note: string | null;
  evidence_ref: string | null;
}

const DECISION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["thought", "action", "ref", "text", "key", "url", "seconds", "outcome", "matches", "note", "evidence_ref"],
  properties: {
    thought: { type: "string", description: "One short sentence: what you see and why this action." },
    action: { type: "string", enum: ["fill", "click", "select", "press", "goto", "wait", "finish"] },
    ref: { type: ["string", "null"], description: "Element ref from the snapshot, for example f1e23. For fill, click, select." },
    text: { type: ["string", "null"], description: "Text to type (fill) or option label to choose (select)." },
    key: { type: ["string", "null"], description: "Key for press, for example Enter." },
    url: { type: ["string", "null"], description: "Absolute URL for goto. Same website only." },
    seconds: { type: ["number", "null"], description: "Seconds for wait, 1 to 15." },
    outcome: {
      type: ["string", "null"],
      enum: ["found", "no_results", "blocked", "captcha", "login_required", "site_error", "gave_up", null],
      description: "Only with action=finish.",
    },
    matches: {
      type: "array",
      description: "With outcome=found: up to 5 entities from the results list. Otherwise empty.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "entity_id", "status"],
        properties: {
          name: { type: "string" },
          entity_id: { type: ["string", "null"] },
          status: { type: ["string", "null"] },
        },
      },
    },
    note: { type: ["string", "null"], description: "With action=finish: one sentence of evidence, quoting the page where possible." },
    evidence_ref: {
      type: ["string", "null"],
      description:
        "With action=finish: the ref of the one element that best proves the outcome, for example the results table or list, the 'no records' message, the CAPTCHA widget, or the block message. Pick the smallest element that contains the proof, never the whole page or a page-wide container. It is scrolled to the top of the final screenshot.",
    },
  },
} as const;

function instructions(mode: BrowserMode): string {
  return [
    "You drive a web browser to run ONE business-name search on an official U.S. state business registry, then report what happened.",
    "Each turn you get the current page as an accessibility snapshot. Elements carry refs like [ref=f1e23]. Reply with exactly one action.",
    "",
    "Actions: fill (ref, text), click (ref), select (ref, text = option label), press (key), goto (url), wait (seconds), finish (outcome, matches, note).",
    "",
    "How to search:",
    "- Find the business or entity NAME search. If the page is a landing page, follow the link to the business entity search.",
    "- If a search-type choice exists, prefer 'contains' or 'starts with' on the entity name. Leave other filters at their defaults.",
    "- Type the name, then submit with the search button, or press Enter if there is no button.",
    "- Accept a terms or disclaimer checkbox or button only when the search cannot proceed without it.",
    "- Finish as soon as a results list or a 'no records' message is visible. Do not open entity detail pages. Do not page through results.",
    "",
    "Hard rules:",
    "- Stay on this state's official website. Never use a search engine or a third-party site.",
    "- Never create an account, log in, or pay.",
    "- Never try to solve a CAPTCHA or human-verification puzzle yourself and never click its checkbox.",
    mode === "stealth"
      ? "- This browser has a managed CAPTCHA solver. If a challenge is visible, use wait (8 seconds) up to two times to let it clear, then continue. When the challenge shows as passed (for example a ticked 'I'm not a robot' box), you may click the form's own Submit, Continue, or Search button to go on. If the challenge is still there after two waits, finish with outcome captcha."
      : "- If a CAPTCHA or human-verification step blocks the search, finish at once with outcome captcha.",
    "- If the page is an access-denied, forbidden, or bot-block page, finish with outcome blocked. If the site is down or shows a server error, finish with site_error.",
    "- If the form does nothing and the page's own scripts or stylesheets were refused (403), the site blocked the browser's resources: finish with outcome blocked.",
    "- A verification widget that keeps the search button disabled or hidden counts as captcha.",
    "- If you submitted the search and no results appear, look at the background requests. If the search request returned 403 or 429, or its body is a bot-protection challenge, the site blocked the search without saying so: finish with outcome blocked and name that request in the note.",
    "- If the same action failed twice, try a different element or finish with gave_up. Never repeat a failing action a third time.",
    "- A person may take control of the browser during the run, for example to pass a verification step. The step list says when that happened. Afterwards, continue from the page as it is now. If the results are already on the page, finish with found.",
    "",
    "Outcomes: found (results list contains the name; list up to 5 matches), no_results (the registry says nothing matched), blocked, captcha, login_required, site_error, gave_up.",
  ].join("\n");
}

function describe(d: Decision): string {
  switch (d.action) {
    case "fill":
      return `Type "${d.text ?? ""}" into ${d.ref}`;
    case "click":
      return `Click ${d.ref}`;
    case "select":
      return `Select "${d.text ?? ""}" in ${d.ref}`;
    case "press":
      return `Press ${d.key ?? "Enter"}`;
    case "goto":
      return `Open ${d.url}`;
    case "wait":
      return `Wait ${d.seconds ?? 5}s`;
    case "finish":
      return `Finish: ${d.outcome}`;
  }
}

/** Take the first complete JSON object from the model's text. Guards against a reply with trailing text. */
function parseDecision(text: string): Decision {
  try {
    return JSON.parse(text) as Decision;
  } catch {
    let depth = 0;
    let inString = false;
    let escaped = false;
    const start = text.indexOf("{");
    for (let i = start; i >= 0 && i < text.length; i++) {
      const c = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) return JSON.parse(text.slice(start, i + 1)) as Decision;
    }
    throw new Error("the agent model did not return a JSON action");
  }
}

/** Ask the agent model for the next action. One retry covers a bad reply or a transient API error. */
async function decide(system: string, user: string, tokens: RunResult["modelTokens"]): Promise<Decision> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await openai().responses.create({
        model: AGENT_MODEL,
        instructions: system,
        input: user,
        reasoning: { effort: "low" },
        text: { format: { type: "json_schema", name: "browser_action", schema: DECISION_SCHEMA, strict: true } },
        prompt_cache_key: "registry-sweep-agent",
      });
      tokens.input += resp.usage?.input_tokens ?? 0;
      tokens.output += resp.usage?.output_tokens ?? 0;
      tokens.cached += resp.usage?.input_tokens_details?.cached_tokens ?? 0;
      return parseDecision(resp.output_text);
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}

/** Find the snapshot line for a ref so the UI can show a label instead of "f1e23". */
function labelFor(snapshot: string, ref: string | null): string | null {
  if (!ref) return null;
  const line = snapshot.split("\n").find((l) => l.includes(`[ref=${ref}]`));
  if (!line) return null;
  return line
    .replace(/^(\s*-\s*)generic\b/, "$1page section")
    .replace(/\[ref=[^\]]+\]/g, "")
    .replace(/\[cursor=pointer\]/g, "")
    .replace(/^\s*-\s*/, "")
    .replace(/:\s*$/, "")
    .trim()
    .slice(0, 80);
}

function toAction(d: Decision): PageAction | null {
  switch (d.action) {
    case "fill":
      return d.ref && d.text != null ? { type: "fill", ref: d.ref, text: d.text } : null;
    case "click":
      return d.ref ? { type: "click", ref: d.ref } : null;
    case "select":
      return d.ref && d.text != null ? { type: "select", ref: d.ref, value: d.text } : null;
    case "press":
      return { type: "press", key: d.key || "Enter" };
    case "goto":
      return d.url ? { type: "goto", url: d.url } : null;
    case "wait":
      return { type: "wait", seconds: d.seconds ?? 6 };
    default:
      return null;
  }
}

export interface RunOptions {
  registry: Registry;
  query: string;
  mode: BrowserMode;
  /** Path prefix stored in results, relative to the data root. */
  relDir: string;
  /** Store one screenshot. `rel` is the path that the results keep. */
  saveShot: (rel: string, jpeg: Buffer) => Promise<void>;
  /** Called once with the finished run, for example to write it to disk. */
  onDone?: (run: RunResult) => Promise<void>;
  /** Epoch ms by which the run must be finished. A hosted function has a fixed lifetime. */
  deadlineAt?: number;
  emit?: (e: SweepEvent) => void;
  signal?: AbortSignal;
  attempt?: number;
  previous?: RunResult["previous"];
  /** When the agent meets a CAPTCHA, a block, or a login wall, pause and give a person the browser. */
  assist?: boolean;
  control?: RunControl;
}

/** Shared between the agent loop and the API, so a person can take the browser and give it back. */
export interface RunControl {
  /** Set by the API when a person asks for the browser while the agent works. */
  takeoverRequested: boolean;
  /** Present only while the run waits for the person. "resume" hands the browser back, "end" stops the run. */
  release: ((how: "resume" | "end") => void) | null;
}

/** A person who walks away must not hold a paid browser forever. */
const HUMAN_TURN_LIMIT_MS = 6 * 60_000;
/** With a deadline, keep this much time for the agent to finish after the person hands back. */
const AFTER_HUMAN_RESERVE_MS = 70_000;
/** With a deadline, stop taking new steps this long before it, so the evidence and the judge still fit. */
const WRAP_UP_MS = 60_000;

export function emptyRun(registry: Registry, query: string, mode: BrowserMode): RunResult {
  return {
    abbr: registry.abbr,
    state: registry.state,
    mode,
    query,
    status: "queued",
    outcome: null,
    agentOutcome: null,
    agentNote: null,
    matches: [],
    steps: [],
    signals: { cookies: [], widgets: [], vendors: [] },
    judge: null,
    disputed: false,
    finalUrl: null,
    finalShot: null,
    sessionId: null,
    liveViewUrl: null,
    startedAt: null,
    endedAt: null,
    browserSeconds: 0,
    modelTokens: { input: 0, output: 0, cached: 0 },
    error: null,
    attempt: 1,
    previous: [],
  };
}

/** Create the browser. Waits and retries when the plan's concurrency or rate limit is hit. */
async function createBrowser(mode: BrowserMode, abbr: string) {
  let lastError: unknown;
  for (let i = 0; i < 6; i++) {
    try {
      return await kernel().browsers.create({
        // Generous, because a person may hold the browser for a while. The run always deletes it at the end.
        timeout_seconds: 420,
        viewport: { width: 1280, height: 800 },
        ...(mode === "stealth" ? { stealth: true } : {}),
        tags: { app: "registry-sweep", state: abbr, mode },
      });
    } catch (e) {
      lastError = e;
      const status = (e as { status?: number }).status;
      if (status !== 429 && status !== 409 && status !== 503) throw e;
      await new Promise((r) => setTimeout(r, 2500 * (i + 1)));
    }
  }
  throw lastError;
}

/** Run one state: open a Kernel browser, let the agent search, judge the final page, clean up. */
export async function runState(opts: RunOptions): Promise<RunResult> {
  const { registry, query, mode, emit } = opts;
  const run = emptyRun(registry, query, mode);
  run.status = "running";
  run.startedAt = Date.now();
  run.attempt = opts.attempt ?? 1;
  run.previous = opts.previous ?? [];
  run.assisted = !!opts.assist;
  run.humanTurns = 0;
  run.humanSeconds = 0;
  const control = opts.control;
  /** How long a person can hold the browser if a turn starts now. */
  const humanLimitMs = () => (opts.deadlineAt ? Math.min(HUMAN_TURN_LIMIT_MS, opts.deadlineAt - Date.now() - AFTER_HUMAN_RESERVE_MS) : HUMAN_TURN_LIMIT_MS);

  const k = kernel();
  let sessionId: string | null = null;
  let createdAt = 0;
  let last: Observation | null = null;
  let lastShot: string | null = null;
  const history: string[] = [];
  const allNavs: StepRecord["navs"] = [];
  const allXhrs: NonNullable<StepRecord["xhrs"]> = [];
  const cookieSet = new Set<string>();
  const widgetSet = new Set<string>();
  const vendorSet = new Set<string>();

  const refusedAssets = () => allXhrs.filter((x) => (x.kind === "script" || x.kind === "stylesheet") && x.status >= 400).slice(0, 4);

  const exec = async (action: PageAction): Promise<Observation> => {
    const res = await k.browsers.playwright.execute(sessionId!, {
      code: buildStepCode(action, { screenshot: true }),
      timeout_sec: 75,
    });
    if (!res.success) throw new Error(`playwright execute failed: ${String(res.error ?? "unknown").slice(0, 300)}`);
    const obs = res.result as Observation;
    obs.cookies.forEach((c) => cookieSet.add(c));
    obs.widgets.forEach((w) => widgetSet.add(w));
    inferVendors(obs).forEach((v) => vendorSet.add(v));
    allNavs.push(...obs.navs);
    allXhrs.push(...obs.xhrs);
    return obs;
  };

  const record = async (index: number, action: string, thought: string, obs: Observation, t0: number): Promise<StepRecord> => {
    let shot: string | null = null;
    if (obs.shot) {
      const file = `step-${String(index).padStart(2, "0")}.jpg`;
      shot = `${opts.relDir}/${file}`;
      await opts.saveShot(shot, Buffer.from(obs.shot, "base64"));
      lastShot = obs.shot;
      run.finalShot = shot;
    }
    const step: StepRecord = {
      index,
      action,
      thought,
      url: obs.url,
      title: obs.title,
      error: obs.actionError,
      navs: obs.navs,
      xhrs: obs.xhrs,
      shot,
      ms: Date.now() - t0,
      at: Date.now(),
    };
    run.steps.push(step);
    run.finalUrl = obs.url;
    emit?.({ type: "run_step", at: step.at, abbr: registry.abbr, step });
    return step;
  };

  try {
    const browser = await createBrowser(mode, registry.abbr);
    sessionId = browser.session_id;
    createdAt = Date.now();
    run.sessionId = sessionId;
    run.liveViewUrl = browser.browser_live_view_url ?? null;
    emit?.({ type: "run_started", at: Date.now(), abbr: registry.abbr, sessionId, liveViewUrl: run.liveViewUrl });

    // Step 0: open the registry's search page.
    let t0 = Date.now();
    last = await exec({ type: "goto", url: registry.search_url });
    await record(run.steps.length, `Open ${new URL(registry.search_url).host}`, "Go to the registry's business search page.", last, t0);
    history.push(`0. goto ${registry.search_url} -> ${last.actionError ? "ERROR " + last.actionError : "ok"}`);

    // Pause the agent, let a person drive the live browser, then look at the page they left.
    const humanTurn = async (reason: string): Promise<"resume" | "end"> => {
      if (control) control.takeoverRequested = false;
      const began = Date.now();
      const limit = humanLimitMs();
      run.status = "waiting_human";
      emit?.({ type: "run_waiting", at: began, abbr: registry.abbr, reason, limitSeconds: Math.round(limit / 1000) });
      const how = await new Promise<"resume" | "end">((resolve) => {
        const timer = setTimeout(() => resolve("end"), limit);
        opts.signal?.addEventListener("abort", () => resolve("end"), { once: true });
        if (control) {
          control.release = (h) => {
            clearTimeout(timer);
            resolve(h);
          };
        }
      });
      if (control) control.release = null;
      const seconds = Math.round((Date.now() - began) / 1000);
      run.humanTurns = (run.humanTurns ?? 0) + 1;
      run.humanSeconds = (run.humanSeconds ?? 0) + seconds;
      run.status = "running";
      emit?.({ type: "run_resumed", at: Date.now(), abbr: registry.abbr });
      const tObserve = Date.now();
      last = await exec({ type: "observe" });
      await record(
        run.steps.length,
        `A person had the browser for ${seconds} s`,
        how === "resume" ? "The person handed the browser back to the agent." : "The person ended the run here.",
        last,
        tObserve,
      );
      history.push(
        `${history.length}. A human took control of the browser for ${seconds}s and ${how === "resume" ? "handed it back" : "ended the run"}. The page may have changed, so trust the snapshot below. If a verification step was in the way, the human has dealt with it.`,
      );
      return how;
    };

    let final: Decision | null = null;
    let endedByPerson = false;
    let outOfTime = false;
    let budget = MAX_STEPS;
    for (let i = 1; budget > 0; i++, budget--) {
      if (opts.signal?.aborted) throw new Error("canceled");
      if (opts.deadlineAt && Date.now() > opts.deadlineAt - WRAP_UP_MS) {
        outOfTime = true;
        break;
      }
      // Too little time is left for a useful turn, so the request is dropped.
      if (control?.takeoverRequested && humanLimitMs() < 30_000) control.takeoverRequested = false;
      if (control?.takeoverRequested) {
        const how = await humanTurn("You asked for the browser.");
        if (how === "end") {
          endedByPerson = true;
          break;
        }
        budget = Math.max(budget, 8);
      }
      t0 = Date.now();
      const navLine = last.navs.length ? last.navs.map((n) => `${n.status} ${n.url}`).join(" | ") : "none";
      const user = [
        `State: ${registry.state}. Business name to search: "${query}".`,
        registry.hint ? `Site hint: ${registry.hint}` : null,
        `Steps so far:\n${history.join("\n")}`,
        `Step ${i}. At most ${budget} steps remain.`,
        `Current URL: ${last.url}`,
        `Page title: ${last.title}`,
        `Main document responses in the last step: ${navLine}`,
        last.xhrs.length
          ? `Failed or posted background requests in the last step: ${last.xhrs.map((x) => `${x.kind} ${x.method} ${x.url} -> ${x.status}${x.challenge ? " (body is a bot-protection challenge, not data)" : ""}`).join(" | ")}`
          : null,
        last.widgets.length ? `Challenge widgets detected in the page: ${last.widgets.join(", ")}` : null,
        refusedAssets().length
          ? `Since the page loaded, the site refused these page resources: ${refusedAssets().map((x) => `${x.kind} ${x.url} -> ${x.status}`).join(" | ")}. A refused script usually means the form cannot work.`
          : null,
        last.actionError ? `The last action FAILED: ${last.actionError}` : null,
        `Accessibility snapshot:\n${last.snapshot}`,
      ]
        .filter(Boolean)
        .join("\n\n");

      const d = await decide(instructions(mode), user, run.modelTokens);

      if (d.action === "finish") {
        const wall = d.outcome === "captcha" || d.outcome === "blocked" || d.outcome === "login_required";
        // In an assisted run the wall is the person's cue. Two turns at most, so a wall that never clears still ends.
        if (opts.assist && wall && (run.humanTurns ?? 0) < 2 && humanLimitMs() >= 30_000) {
          const how = await humanTurn(d.note ?? "The site asks for a person.");
          if (how === "resume") {
            budget = Math.max(budget, 8);
            continue;
          }
          endedByPerson = true;
        }
        final = d;
        break;
      }
      const action = toAction(d);
      if (!action) {
        history.push(`${i}. ${d.action} -> INVALID (missing ref, text, or url)`);
        continue;
      }
      const label = labelFor(last.snapshot, d.ref);
      const human =
        d.action === "fill"
          ? `Type "${d.text}" into ${label ?? d.ref}`
          : d.action === "click"
            ? `Click ${label ?? d.ref}`
            : d.action === "select"
              ? `Select "${d.text}" in ${label ?? d.ref}`
              : describe(d);
      last = await exec(action);
      await record(run.steps.length, human, d.thought, last, t0);
      history.push(`${i}. ${human} -> ${last.actionError ? "ERROR " + last.actionError : "ok, now at " + last.url}`);
    }

    // Bring the proof into view and take the evidence screenshot the judge and the UI will use.
    t0 = Date.now();
    const proofLabel = labelFor(last.snapshot, final?.evidence_ref ?? null);
    try {
      const proof = await exec({ type: "evidence", ref: final?.evidence_ref ?? null });
      // Keep the snapshot-based fields from the last real step; the evidence step adds text and a screenshot.
      last = { ...proof, actionError: last.actionError };
      await record(run.steps.length, proofLabel ? `Capture the evidence: ${proofLabel}` : "Capture the final page", final?.note ?? "Final state of the page.", proof, t0);
    } catch {
      /* the earlier screenshot stays as the evidence */
    }

    run.agentOutcome = final?.outcome ?? "gave_up";
    run.agentNote = final?.note ?? (final
        ? null
        : endedByPerson
          ? "The person ended the run before the agent finished."
          : outOfTime
            ? "Stopped because the hosted run reached its time limit."
            : `Stopped after ${MAX_STEPS} steps without finishing.`);
    run.matches = (final?.matches ?? []).slice(0, 5);

    // Judge the final page with the Decisions API.
    run.status = "judging";
    emit?.({ type: "run_judging", at: Date.now(), abbr: registry.abbr });
    run.signals = { cookies: Array.from(cookieSet), widgets: Array.from(widgetSet), vendors: Array.from(vendorSet) };
    try {
      run.judge = await judgeRun({
        state: registry.state,
        query,
        mode,
        finalUrl: last.url,
        title: last.title,
        pageText: last.evidenceText ? `EVIDENCE ELEMENT TEXT:\n${last.evidenceText}\n\nPAGE TEXT:\n${last.text}` : last.text,
        navs: allNavs,
        xhrs: allXhrs,
        signals: run.signals,
        agentOutcome: run.agentOutcome,
        agentNote: run.agentNote,
        stepCount: run.steps.length,
        lastActionError: last.actionError,
        shot: lastShot,
      });
    } catch (e) {
      run.error = `judge failed: ${(e as Error).message.slice(0, 200)}`;
    }

    const fused = fuseVerdict(run.agentOutcome, run.judge);
    run.outcome = fused.outcome;
    run.disputed = fused.disputed;
    run.verdictBasis = fused.basis;
  } catch (e) {
    const msg = (e as Error).message ?? String(e);
    if (msg === "canceled") {
      // The person stopped the sweep. This state was not searched, which is different from a failure.
      run.outcome = null;
    } else {
      run.error = msg.slice(0, 400);
      run.outcome = "error";
    }
    run.signals = { cookies: Array.from(cookieSet), widgets: Array.from(widgetSet), vendors: Array.from(vendorSet) };
  } finally {
    if (sessionId) {
      try {
        await k.browsers.deleteByID(sessionId);
      } catch {
        /* the browser times out on its own */
      }
      run.browserSeconds = Math.round((Date.now() - createdAt) / 100) / 10;
    }
    run.liveViewUrl = null;
    run.status = "done";
    run.endedAt = Date.now();
    await opts.onDone?.(run).catch(() => {});
    emit?.({ type: "run_finished", at: Date.now(), abbr: registry.abbr, run });
  }
  return run;
}
