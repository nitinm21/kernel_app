import type { JudgeVerdict, Outcome } from "./types";

export function mapAgentOutcome(agentOutcome: string | null): Outcome {
  if (agentOutcome === "no_results") return "no_match";
  if (agentOutcome === "gave_up" || !agentOutcome) return "agent_error";
  return agentOutcome as Outcome;
}

export interface FusedVerdict {
  outcome: Outcome;
  disputed: boolean;
  basis: "judge" | "agent" | "agent_and_judge";
}

/**
 * Combine the agent's own report with the judge's probabilities.
 *
 * The judge sees only the final page. It is strong on clear pages and weak on pages that look
 * normal but hide a failure (a search request that returned 502, a refused script). The agent saw
 * every step but can misread a page. So:
 *   1. A confident judge (top probability 0.75 or more) decides.
 *   2. An unsure judge defers to the agent, if the judge gives the agent's outcome at least 0.15.
 *   3. "Found" from one side only needs the judge to see results on the page.
 */
export function fuseVerdict(agentOutcome: string | null, judge: JudgeVerdict | null): FusedVerdict {
  const agent = mapAgentOutcome(agentOutcome);
  if (!judge) return { outcome: agent, disputed: false, basis: "agent" };

  const top = judge.outcomeProbabilities[0]?.probability ?? judge.confidence;
  const agentShare = judge.outcomeProbabilities.find((p) => p.value === agent)?.probability ?? 0;
  let outcome: Outcome = judge.outcome;
  let basis: FusedVerdict["basis"] = "judge";

  if (judge.outcome === agent) basis = "agent_and_judge";
  else if (top < 0.75 && agentShare >= 0.15) {
    outcome = agent;
    basis = "agent";
  }

  // No result list on the page means it is not "found", whoever claimed it.
  // Two cases keep "found" without that check: a confident judge, or the agent and the judge agreeing.
  const foundIsBacked = judge.outcome === "found" && (top >= 0.75 || agent === "found");
  if (outcome === "found" && judge.resultsVisible < 0.4 && !foundIsBacked) {
    outcome = agent !== "found" ? agent : "agent_error";
    basis = agent !== "found" ? "agent" : "judge";
  }
  // The agent read a result list and the judge sees one too: that is "found", even if the judge picked another label.
  if (outcome !== "found" && agent === "found" && judge.resultsVisible >= 0.9) {
    outcome = "found";
    basis = "agent_and_judge";
  }
  return { outcome, disputed: judge.outcome !== agent, basis };
}
