"use client";

import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useId, useState } from "react";
import { OUTCOME_QUESTION, RESULTS_VISIBLE_QUESTION, SITE_STOPPED_DETAIL, SITE_STOPPED_QUESTION } from "@/lib/judgeQuestions";
import type { BrowserMode, JudgeVerdict, Registry, RunResult } from "@/lib/types";
import { PAINT, evidenceUrl, fmtSeconds, isLive, isRescued, paintOf, pct, reachedWithHelp } from "@/lib/ui";
import { Badge, EASE_OUT, Icon, SectionLabel } from "./kit";

interface Props {
  registry: Registry | undefined;
  run: RunResult | undefined;
  canRetry: boolean;
  onRetry: (mode: BrowserMode) => void;
  onTakeOver: () => void;
  onOpenStage: () => void;
  onClose: () => void;
  onZoom: (src: string, caption: string) => void;
}

function Bar({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[12.5px] text-fg-2">{label}</span>
        <span className="tnum text-[12.5px] font-medium">{pct(value)}</span>
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-hover">
        <motion.div
          className="h-full origin-left rounded-full"
          style={{ background: color }}
          initial={{ transform: "scaleX(0)" }}
          animate={{ transform: `scaleX(${Math.max(value, value > 0 ? 0.02 : 0)})` }}
          transition={{ duration: 0.5, ease: EASE_OUT, delay: 0.05 }}
        />
      </div>
    </div>
  );
}

function Question({ n, text, detail, children }: { n: number; text: string; detail?: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-[12.5px] leading-snug text-fg-2">
        <span className="tnum text-fg-3">{n}. </span>
        {text}
      </p>
      {detail && <p className="mt-1 text-[11.5px] leading-snug text-fg-3">{detail}</p>}
      <div className="mt-2 space-y-2.5">{children}</div>
    </div>
  );
}

/** The judge's questions and answers, folded away by default. */
function JudgeDetails({ judge }: { judge: JudgeVerdict }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const top = judge.outcomeProbabilities[0];
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={id}
        className="group flex w-full items-center justify-between gap-3 text-left"
      >
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-fg-3 transition-colors duration-150 group-hover:text-fg-2">
          Judge verdict
          <Icon name="chevron" size={11} className={`transition-transform duration-200 ${open ? "rotate-90" : ""}`} />
        </span>
        {top && (
          <span className="tnum text-[11.5px] text-fg-3">
            {PAINT[top.value as keyof typeof PAINT]?.label ?? top.value}, {pct(top.probability)}
          </span>
        )}
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            id={id}
            className="overflow-hidden"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.25, ease: EASE_OUT }}
          >
            <p className="tnum mt-1 text-[12px] text-fg-3">
              The Decisions API read the final screenshot and the page facts, then answered three questions in {judge.ms} ms.
            </p>
            <div className="mt-3 space-y-4">
              <Question n={1} text={OUTCOME_QUESTION}>
                {judge.outcomeProbabilities.slice(0, 3).map((p) => (
                  <Bar key={p.value} label={PAINT[p.value as keyof typeof PAINT]?.label ?? p.value} value={p.probability} color={PAINT[p.value as keyof typeof PAINT]?.color ?? "var(--fg)"} />
                ))}
              </Question>
              <Question n={2} text={RESULTS_VISIBLE_QUESTION}>
                <Bar label="Yes" value={judge.resultsVisible} color="var(--fg)" />
              </Question>
              <Question n={3} text={SITE_STOPPED_QUESTION} detail={SITE_STOPPED_DETAIL}>
                <Bar label="Yes" value={judge.siteStoppedAgent} color="var(--fg)" />
              </Question>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function sentence(run: RunResult): string {
  const browser = run.mode === "stealth" ? "stealth browser" : "default browser";
  switch (run.outcome) {
    case "found":
      return `The agent reached the results list in ${run.steps.length} steps with a ${browser}.`;
    case "no_match":
      return `The search ran with a ${browser}. The registry reports no entity with this name.`;
    case "captcha":
      return `A human-verification step stopped the ${browser} before any results.`;
    case "blocked":
      return `The site refused the ${browser}.`;
    case "login_required":
      return "The registry asks for an account or a payment before it shows results.";
    case "site_error":
      return "The registry did not respond correctly. This looks like an outage, not a block.";
    case "agent_error":
      return "The site was reachable, but the agent did not complete the search.";
    case "error":
      return "The run failed on our side before the search could finish.";
    default:
      return "";
  }
}

export default function StatePanel({ registry, run, canRetry, onRetry, onTakeOver, onOpenStage, onClose, onZoom }: Props) {
  if (!registry) return null;
  const paint = paintOf(run);
  const live = isLive(run);
  const finished = run?.status === "done" && run.outcome !== "excluded" && !!run.outcome;
  const reached = run?.outcome === "found" || run?.outcome === "no_match";
  const otherMode: BrowserMode = run?.mode === "stealth" ? "direct" : "stealth";

  return (
    <section className="flex h-full flex-col" aria-label={`${registry.state} detail`}>
      <header className="flex items-center gap-3 border-b border-line px-5 py-3.5">
        <button onClick={onClose} className="btn btn-ghost -ml-2 !h-8 !w-8 !p-0" aria-label="Back to the results">
          <Icon name="arrow-left" />
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] leading-tight font-semibold tracking-[-0.01em]">{registry.state}</h2>
          <p className="truncate text-[12px] text-fg-3">{registry.agency}</p>
        </div>
        <Badge paint={paint} live={live && paint !== "waiting_human"} />
      </header>

      <div className="scroll-thin flex-1 space-y-6 overflow-y-auto px-5 py-5">
        {!run && <p className="text-[13.5px] text-fg-2">This state has not been searched yet. Run a sweep to see what happens here.</p>}

        {run?.outcome === "excluded" && (
          <div>
            <p className="text-[13.5px]">This registry was not searched. Its terms of use forbid automated access, so the sweep leaves it out.</p>
            <blockquote className="mt-3 rounded-lg bg-subtle px-3.5 py-3 text-[13px] leading-relaxed text-fg-2">“{run.excludedReason}”</blockquote>
            {registry.terms_url && (
              <a href={registry.terms_url} target="_blank" rel="noreferrer" className="mt-2.5 inline-flex items-center gap-1 text-[12.5px] font-medium text-accent">
                Read the terms <Icon name="external" size={12} />
              </a>
            )}
          </div>
        )}

        {run && run.outcome !== "excluded" && (
          <>
            {live && (
              <button onClick={onOpenStage} className="group block w-full overflow-hidden rounded-xl text-left" style={{ boxShadow: "var(--shadow-sm)" }}>
                <div className="relative aspect-[16/10] w-full bg-subtle">
                  {run.liveViewUrl ? (
                    <iframe src={`${run.liveViewUrl}?readOnly=true`} title={`Live browser on the ${registry.state} registry`} className="pointer-events-none absolute inset-0 h-full w-full" allow="autoplay" tabIndex={-1} />
                  ) : (
                    <span className="shimmer absolute inset-0" />
                  )}
                </div>
                <div className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <p className="min-w-0 truncate text-[12.5px] text-fg-2">
                    {run.status === "waiting_human" ? "Paused. The browser waits for you." : (run.steps.at(-1)?.action ?? "Opening the registry")}
                  </p>
                  <span className="shrink-0 text-[12.5px] font-semibold text-accent">{run.status === "waiting_human" ? "Take the browser" : "Open large"}</span>
                </div>
              </button>
            )}

            {finished && (
              <div>
                <p className="text-[14px] leading-relaxed">{sentence(run)}</p>
                {reachedWithHelp(run) && (
                  <Note tone="pink">
                    You held the browser for {fmtSeconds(run.humanSeconds ?? 0)}. After that the agent finished the search by itself.
                  </Note>
                )}
                {!reachedWithHelp(run) && isRescued(run) && (
                  <Note tone="green">
                    The first attempt with a {run.previous[0].mode === "stealth" ? "stealth" : "default"} browser ended as{" "}
                    <strong>{PAINT[run.previous[0].outcome ?? "not_run"].label}</strong>. The retry reached the registry.
                  </Note>
                )}
                {run.previous.length > 0 && !reached && (
                  <Note tone="gray">
                    The first attempt with a {run.previous[0].mode === "stealth" ? "stealth" : "default"} browser ended as{" "}
                    <strong className="text-fg">{PAINT[run.previous[0].outcome ?? "not_run"].label}</strong>. This attempt did not reach the registry either.
                  </Note>
                )}
                {run.error && <p className="mt-2 text-[12.5px] text-danger">{run.error}</p>}
              </div>
            )}

            {finished && run.finalShot && (
              <button
                onClick={() => onZoom(evidenceUrl(run.finalShot)!, `${registry.state}: final page`)}
                className="block w-full overflow-hidden rounded-xl transition-transform duration-150 active:scale-[0.99]"
                style={{ boxShadow: "var(--shadow-sm)" }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={evidenceUrl(run.finalShot)!} alt={`Final page on the ${registry.state} registry`} className="block w-full" />
              </button>
            )}

            {run.matches.length > 0 && (
              <div>
                <SectionLabel>Entities the agent read from the results</SectionLabel>
                <ul className="mt-2 divide-y divide-line rounded-lg" style={{ boxShadow: "0 0 0 1px var(--line)" }}>
                  {run.matches.map((m, i) => (
                    <li key={i} className="flex items-baseline gap-3 px-3 py-2 text-[12.5px]">
                      <span className="min-w-0 flex-1 font-medium">{m.name}</span>
                      <span className="tnum shrink-0 text-fg-3">{m.entity_id ?? ""}</span>
                      <span className="w-[62px] shrink-0 truncate text-right text-fg-2">{m.status ?? ""}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {run.judge && (
              <div>
                <JudgeDetails judge={run.judge} />
                {run.disputed && (
                  <Note tone="amber">
                    The agent reported “{(run.agentOutcome ?? "nothing").replace("_", " ")}” and the judge leaned to “{PAINT[run.judge.outcome].label.toLowerCase()}”.{" "}
                    {run.verdictBasis === "agent"
                      ? "The judge was not confident, so the map follows the agent, who saw every step."
                      : run.verdictBasis === "agent_and_judge"
                        ? "The judge does see results on the page, so the map shows found."
                        : "The judge was confident, so the map follows the judge."}
                  </Note>
                )}
                {run.agentNote && <p className="mt-3 text-[12.5px] text-fg-2">Agent’s note: {run.agentNote}</p>}
              </div>
            )}

            {run.steps.length > 0 && (
              <div>
                <SectionLabel right={<span className="tnum text-[11.5px] text-fg-3">{run.steps.length} steps</span>}>What happened in the browser</SectionLabel>
                <ol className="mt-2.5 space-y-3">
                  {run.steps.map((s) => {
                    const person = s.action.startsWith("A person");
                    return (
                      <li key={s.index} className="grid grid-cols-[68px_1fr] gap-3">
                        {s.shot ? (
                          <button
                            onClick={() => onZoom(evidenceUrl(s.shot)!, `${registry.state}, step ${s.index + 1}: ${s.action}`)}
                            className="overflow-hidden rounded-md transition-transform duration-150 active:scale-[0.97]"
                            style={{ boxShadow: person ? "0 0 0 1.5px #e93d82" : "0 0 0 1px var(--line)" }}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={evidenceUrl(s.shot)!} alt="" className="block w-full" loading="lazy" />
                          </button>
                        ) : (
                          <div className="rounded-md bg-subtle" />
                        )}
                        <div className="min-w-0">
                          <p className="text-[13px] leading-snug font-medium" style={person ? { color: "#cb1d63" } : undefined}>
                            {s.action}
                          </p>
                          <p className="mt-0.5 text-[12px] leading-snug text-fg-2">{s.thought}</p>
                          <p className="tnum mt-0.5 text-[11.5px] text-fg-3">
                            {s.navs.length > 0 && <>HTTP {s.navs.map((n) => n.status).join(" → ")}, </>}
                            {(s.ms / 1000).toFixed(1)} s{s.error ? ", action failed" : ""}
                          </p>
                          {(s.xhrs ?? [])
                            .filter((x) => x.status >= 400 || x.challenge)
                            .slice(0, 2)
                            .map((x, i) => (
                              <p key={i} className="tnum mt-0.5 text-[11.5px] font-medium text-danger">
                                {x.kind === "script" ? "A page script" : `A background ${x.method} request`} returned {x.status}
                                {x.challenge ? " with a bot-protection challenge" : ""}
                              </p>
                            ))}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}

            {(run.signals.vendors.length > 0 || run.signals.cookies.length > 0) && (
              <div>
                <SectionLabel>Protection seen on the site</SectionLabel>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {run.signals.vendors.length === 0 && <span className="text-[12.5px] text-fg-2">No known bot-protection vendor detected.</span>}
                  {run.signals.vendors.map((v) => (
                    <span key={v} className="rounded-md bg-subtle px-2 py-0.5 text-[12px] font-medium">
                      {v}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <footer className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
        {finished && !reached && (
          <button disabled={!canRetry} onClick={onTakeOver} className="btn btn-accent" title="The agent drives to the wall, then you take the browser">
            <Icon name="pointer" />
            Take over
          </button>
        )}
        {finished && (
          <button disabled={!canRetry} onClick={() => onRetry(otherMode)} className={`btn ${reached ? "btn-primary" : "btn-secondary"}`}>
            <Icon name={otherMode === "stealth" ? "shield" : "retry"} />
            Retry with {otherMode === "stealth" ? "stealth" : "default"}
          </button>
        )}
        {finished && reached && (
          <button disabled={!canRetry} onClick={() => onRetry(run!.mode)} className="btn btn-secondary">
            <Icon name="retry" />
            Run again
          </button>
        )}
        {live && (
          <button onClick={onOpenStage} className="btn btn-accent">
            <Icon name="pointer" />
            {run?.status === "waiting_human" ? "Take the browser" : "Open the live browser"}
          </button>
        )}
        <a href={registry.search_url} target="_blank" rel="noreferrer" className="btn btn-ghost ml-auto">
          Registry <Icon name="external" size={12} />
        </a>
      </footer>
    </section>
  );
}

function Note({ tone, children }: { tone: "green" | "pink" | "amber" | "gray"; children: React.ReactNode }) {
  const styles = {
    green: { background: PAINT.found.soft, color: "#18794e" },
    pink: { background: PAINT.waiting_human.soft, color: "#a81a55" },
    amber: { background: PAINT.captcha.soft, color: "#7a4d06" },
    gray: { background: "var(--subtle)", color: "var(--fg-2)" },
  }[tone];
  return (
    <p className="mt-2.5 rounded-lg px-3 py-2 text-[12.5px] leading-relaxed" style={styles}>
      {children}
    </p>
  );
}
