"use client";

import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import type { Registry, RunResult } from "@/lib/types";
import { PAINT, evidenceUrl, fmtSeconds, paintOf } from "@/lib/ui";
import { Badge, EASE_OUT, Icon } from "./kit";

interface Props {
  registry: Registry;
  run: RunResult | undefined;
  onControl: (action: "take" | "handback" | "end") => Promise<void>;
  onClose: () => void;
}

/**
 * The large live browser for one state. The agent drives until it meets a wall or the person asks
 * for control. Then the same browser accepts the person's mouse and keyboard, until they hand it back.
 */
export default function TakeoverStage({ registry, run, onControl, onClose }: Props) {
  // A click stays "pending" only for the turn it was made in, so a second handover starts with fresh buttons.
  const [pending, setPending] = useState<{ action: "take" | "handback" | "end"; turn: string } | null>(null);
  const [now, setNow] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);

  const status = run?.status ?? "queued";
  const yours = status === "waiting_human";
  const done = status === "done";
  const paint = paintOf(run);

  const turn = `${status}:${run?.waitingSince ?? ""}`;
  const shownPending = pending && pending.turn === turn ? pending.action : null;

  useEffect(() => {
    if (!yours) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [yours]);

  // Give the browser the keyboard as soon as it is the person's turn.
  useEffect(() => {
    if (yours) frame.current?.focus();
  }, [yours]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const act = async (action: "take" | "handback" | "end") => {
    setPending({ action, turn });
    await onControl(action);
  };

  const held = yours && run?.waitingSince && now ? Math.max(0, Math.round((now - run.waitingSince) / 1000)) : 0;
  const reached = run?.outcome === "found" || run?.outcome === "no_match";

  return (
    <motion.div
      className="fixed inset-0 z-50 grid place-items-center p-4 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={`Live browser on the ${registry.state} registry`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.14 } }}
      transition={{ duration: 0.2 }}
    >
      <div className="absolute inset-0 bg-[#14141f]/45 backdrop-blur-[3px]" onClick={onClose} />

      <motion.div
        className="relative flex max-h-full w-full max-w-[1160px] flex-col overflow-hidden rounded-2xl bg-surface"
        style={{ boxShadow: "var(--shadow-dialog)" }}
        initial={{ transform: "scale(0.965) translateY(8px)" }}
        animate={{ transform: "scale(1) translateY(0px)" }}
        exit={{ transform: "scale(0.98) translateY(4px)", transition: { duration: 0.14 } }}
        transition={{ duration: 0.26, ease: EASE_OUT }}
      >
        <header className="flex items-center gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="text-[14px] leading-tight font-semibold">{registry.state}</p>
            <p className="truncate text-[12px] text-fg-3">{new URL(registry.search_url).host}</p>
          </div>
          <StatusChip yours={yours} done={done} paint={paint} judging={status === "judging"} />
          <button onClick={onClose} className="btn btn-ghost ml-auto !h-8 !w-8 !p-0" aria-label="Close the live browser">
            <Icon name="x" />
          </button>
        </header>

        <div className="relative bg-[#f1f1f5]">
          <div className="relative mx-auto aspect-[16/10] max-h-[calc(100dvh-230px)] w-full">
            {done ? (
              <Result run={run!} reached={reached} />
            ) : run?.liveViewUrl ? (
              <iframe
                ref={frame}
                // Remount when control changes hands, so the stream reconnects with or without input.
                key={yours ? "control" : "watch"}
                src={yours ? run.liveViewUrl : `${run.liveViewUrl}?readOnly=true`}
                title={`Live browser on the ${registry.state} registry`}
                className="absolute inset-0 h-full w-full"
                allow="autoplay; clipboard-read; clipboard-write"
              />
            ) : (
              <div className="shimmer absolute inset-0 grid place-items-center">
                <span className="flex items-center gap-2 text-[13px] text-fg-2">
                  <span className="spinner" /> Starting a Kernel browser
                </span>
              </div>
            )}

            {/* A frame around the browser shows whose hands are on it. */}
            {!done && (
              <motion.div
                className="pointer-events-none absolute inset-0"
                animate={{ boxShadow: yours ? "inset 0 0 0 3px #e93d82" : "inset 0 0 0 0px rgba(233,61,130,0)" }}
                transition={{ duration: 0.25, ease: EASE_OUT }}
              />
            )}
          </div>
        </div>

        <footer className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-line px-4 py-3">
          <div className="min-w-0 flex-1 basis-[280px]">
            {done ? (
              <p className="text-[13px] text-fg-2">
                {reached
                  ? (run?.humanTurns ?? 0) > 0
                    ? "You handed the browser back and the agent finished the search."
                    : "The agent finished the search by itself."
                  : "The run ended without results. The evidence is in the state panel."}
              </p>
            ) : yours ? (
              <>
                <p className="text-[13px] font-medium">The browser is yours. Click inside it and do what the site asks.</p>
                <p className="mt-0.5 truncate text-[12.5px] text-fg-2">
                  {run?.waitReason ? `Why the agent stopped: ${run.waitReason}` : "The agent is paused."}
                  <span className="tnum text-fg-3">
                    {" "}
                    You have had it for {fmtSeconds(held)}. The run ends by itself after 6 minutes.
                  </span>
                </p>
              </>
            ) : (
              <>
                <p className="text-[13px] font-medium">{status === "judging" ? "The judge is reading the final page." : "The agent is driving."}</p>
                <p className="mt-0.5 truncate text-[12.5px] text-fg-2">{run?.steps.at(-1)?.action ?? "Opening the registry"}</p>
              </>
            )}
          </div>

          <div className="flex items-center gap-2">
            {done ? (
              <button className="btn btn-primary" onClick={onClose} autoFocus>
                See the evidence
              </button>
            ) : yours ? (
              <>
                <button className="btn btn-ghost" disabled={!!shownPending} onClick={() => void act("end")}>
                  {shownPending === "end" ? <span className="spinner" /> : <Icon name="stop" size={12} />}
                  End the run here
                </button>
                <button className="btn btn-accent btn-lg" disabled={!!shownPending} onClick={() => void act("handback")}>
                  {shownPending === "handback" ? <span className="spinner" /> : <Icon name="bot" size={15} />}
                  Hand back to the agent
                </button>
              </>
            ) : (
              <button className="btn btn-secondary btn-lg" disabled={!!shownPending || status !== "running"} onClick={() => void act("take")}>
                {shownPending === "take" ? <span className="spinner" /> : <Icon name="pointer" size={15} />}
                {shownPending === "take" ? "Pausing after this step" : "Take control"}
              </button>
            )}
          </div>
        </footer>
      </motion.div>
    </motion.div>
  );
}

function StatusChip({ yours, done, paint, judging }: { yours: boolean; done: boolean; paint: ReturnType<typeof paintOf>; judging: boolean }) {
  if (done) return <Badge paint={paint} />;
  return (
    <motion.span
      key={yours ? "you" : "agent"}
      initial={{ opacity: 0, filter: "blur(3px)", transform: "translateY(3px)" }}
      animate={{ opacity: 1, filter: "blur(0px)", transform: "translateY(0px)" }}
      transition={{ duration: 0.22, ease: EASE_OUT }}
      className="inline-flex h-[24px] items-center gap-2 rounded-full px-2.5 text-[12px] font-medium"
      style={yours ? { background: PAINT.waiting_human.soft, color: "#cb1d63" } : { background: "var(--accent-soft)", color: "#4747b8" }}
    >
      {yours ? <span className="pulse-dot" /> : <span className="spinner" style={{ width: 10, height: 10 }} />}
      {yours ? "Your turn" : judging ? "Judging" : "Agent is driving"}
    </motion.span>
  );
}

function Result({ run, reached }: { run: RunResult; reached: boolean }) {
  const shot = evidenceUrl(run.finalShot);
  return (
    <div className="absolute inset-0">
      {shot && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={shot} alt="Final page" className="absolute inset-0 h-full w-full object-cover object-top" />
      )}
      <div className="absolute inset-0 grid place-items-center bg-[#14141f]/25 backdrop-blur-[1.5px]">
        <motion.div
          initial={{ opacity: 0, transform: "scale(0.94)" }}
          animate={{ opacity: 1, transform: "scale(1)" }}
          transition={{ duration: 0.3, ease: EASE_OUT }}
          className="flex flex-col items-center rounded-2xl bg-surface px-10 py-8 text-center"
          style={{ boxShadow: "var(--shadow-pop)" }}
        >
          <span className="grid h-12 w-12 place-items-center rounded-full" style={{ background: reached ? PAINT.found.soft : PAINT[run.outcome ?? "not_run"].soft }}>
            {reached ? (
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#18794e" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <path d="m5 12.5 4.5 4.5L19 7" className="draw-check" />
              </svg>
            ) : (
              <Icon name="shield" size={22} />
            )}
          </span>
          <p className="mt-3 text-[17px] font-semibold tracking-[-0.01em]">{reached ? `${run.state} reached` : PAINT[run.outcome ?? "not_run"].label}</p>
          <p className="mt-1 max-w-[340px] text-[13px] text-fg-2">
            {reached && run.matches[0] ? `The results list shows ${run.matches[0].name}${run.matches.length > 1 ? ` and ${run.matches.length - 1} more` : ""}.` : (run.agentNote ?? "")}
          </p>
          {(run.humanTurns ?? 0) > 0 && (
            <p className="tnum mt-3 text-[12px] text-fg-3">
              You held the browser for {fmtSeconds(run.humanSeconds ?? 0)} of {fmtSeconds(run.browserSeconds)}.
            </p>
          )}
        </motion.div>
      </div>
    </div>
  );
}
