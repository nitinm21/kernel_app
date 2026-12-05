import { JUDGE_MODEL, openai } from "./clients";
import { OUTCOME_QUESTION, RESULTS_VISIBLE_QUESTION, SITE_STOPPED_DETAIL, SITE_STOPPED_QUESTION } from "./judgeQuestions";
import type { JudgeVerdict, NavResponse, Outcome, ProtectionSignals, XhrResponse } from "./types";

export interface JudgeInput {
  state: string;
  query: string;
  mode: string;
  finalUrl: string;
  title: string;
  pageText: string;
  navs: NavResponse[];
  xhrs: XhrResponse[];
  signals: ProtectionSignals;
  agentOutcome: string | null;
  agentNote: string | null;
  stepCount: number;
  lastActionError: string | null;
  /** Base64 JPEG of the last page, or null when no screenshot exists. */
  shot: string | null;
}

const OUTCOMES: { value: Outcome; description: string }[] = [
  {
    value: "found",
    description:
      "The page shows business search results, or an entity record, with at least one entity whose name contains the searched name.",
  },
  {
    value: "no_match",
    description:
      "The search ran and the registry itself reports zero results or no matching records for the searched name.",
  },
  {
    value: "blocked",
    description:
      "The website refused the visit outright, with no puzzle to solve: access denied, forbidden, 'you have been blocked', request rejected, rate limit, or the site refused the page's own scripts (listed in page_scripts_or_styles_the_site_refused with status 403) so the search form cannot work. Also a silent block: the form was submitted, the page shows no results and no message, and the recorded background search request came back 403, 429, or flagged as a bot-protection challenge.",
  },
  {
    value: "captcha",
    description:
      "A CAPTCHA or human-verification step stands between the visitor and the search results and was not passed: reCAPTCHA, hCaptcha, Turnstile, an image or text puzzle, a 'verify you are human' or 'security verification' interstitial, or a verification widget that keeps the search button disabled or hidden.",
  },
  {
    value: "login_required",
    description: "The search needs an account, a login, a subscription, or a payment before results are shown.",
  },
  {
    value: "site_error",
    description:
      "The website is broken or down: server error, timeout, maintenance notice, blank or error page not caused by a block.",
  },
  {
    value: "agent_error",
    description:
      "The website is working and nothing blocks the visitor, but the search was not completed: wrong page, form not submitted, wrong field, or the page still shows an empty search form.",
  },
];

/**
 * Ask the Decisions API what happened on the final page.
 * It returns probabilities, not explanations, so the evidence we pass is also what the UI shows.
 */
export async function judgeRun(input: JudgeInput): Promise<JudgeVerdict> {
  const t0 = Date.now();
  const facts = {
    state_registry: input.state,
    searched_business_name: input.query,
    browser_mode: input.mode,
    final_url: input.finalUrl,
    page_title: input.title,
    main_document_responses: input.navs.slice(-6),
    page_scripts_or_styles_the_site_refused: input.xhrs.filter((x) => (x.kind === "script" || x.kind === "stylesheet") && x.status >= 400).slice(0, 4),
    background_requests_failed_or_posted: input.xhrs.filter((x) => x.kind !== "script" && x.kind !== "stylesheet").slice(-8),
    protection_signals: input.signals,
    agent_report: { outcome: input.agentOutcome, note: input.agentNote, steps: input.stepCount, last_action_error: input.lastActionError },
    visible_page_text: input.pageText.slice(0, 4200),
  };
  const content: Array<
    | { type: "input_text"; text: string }
    | { type: "input_json"; data: Record<string, unknown> }
    | { type: "input_image"; image_url: string; detail: "high" }
  > = [
    {
      type: "input_text",
      text:
        "An automated browser agent tried to run one business-name search on an official U.S. state business registry. " +
        "Judge what happened from the final screenshot and the recorded facts. The agent's own report may be wrong; trust the page evidence over it.",
    },
    { type: "input_json", data: facts },
  ];
  if (input.shot) content.push({ type: "input_image", image_url: `data:image/jpeg;base64,${input.shot}`, detail: "high" });

  const decision = await openai().decisions.create({
    model: JUDGE_MODEL,
    input: [{ role: "user", content }],
    questions: [
      {
        type: "choice",
        name: "outcome",
        instructions: OUTCOME_QUESTION,
        choices: OUTCOMES,
      },
      {
        type: "predicate",
        name: "results_visible",
        instructions: RESULTS_VISIBLE_QUESTION,
      },
      {
        type: "predicate",
        name: "site_stopped_agent",
        instructions: `${SITE_STOPPED_QUESTION} ${SITE_STOPPED_DETAIL}`,
      },
    ],
  });

  let outcome: Outcome = "agent_error";
  let confidence = 0;
  let outcomeProbabilities: { value: string; probability: number }[] = [];
  let resultsVisible = 0;
  let siteStoppedAgent = 0;
  for (const a of decision.answers) {
    if (a.type === "choice" && a.name === "outcome") {
      outcome = String(a.choice) as Outcome;
      confidence = a.confidence;
      outcomeProbabilities = a.probabilities
        .map((p) => ({ value: String(p.value), probability: p.probability }))
        .sort((x, y) => y.probability - x.probability);
    } else if (a.type === "predicate" && a.name === "results_visible") {
      resultsVisible = a.probability;
    } else if (a.type === "predicate" && a.name === "site_stopped_agent") {
      siteStoppedAgent = a.probability;
    }
  }
  return {
    outcome,
    confidence,
    outcomeProbabilities,
    resultsVisible,
    siteStoppedAgent,
    model: decision.model,
    inputTokens: decision.usage?.input_tokens ?? 0,
    ms: Date.now() - t0,
  };
}
