"use client";

import { AnimatePresence, motion } from "motion/react";
import type { RunResult, Sweep } from "@/lib/types";
import { PAINT, STOPPED_BY_SITE, fmtShort, isLive, isRescued, paintOf, reachedWithHelp } from "@/lib/ui";
import { Dot, EASE_OUT, Icon, SectionLabel } from "./kit";

interface Props {
  sweep: Sweep | null;
  replaying: boolean;
  onSelect: (abbr: string) => void;
  onOpenStage: (abbr: string) => void;
  onRetryStopped: (abbrs: string[]) => void;
  canRetry: boolean;
}

/** The right column when no state is selected: what needs you, live browsers, then the result feed. */
export default function SidePanel({ sweep, replaying, onSelect, onOpenStage, onRetryStopped, canRetry }: Props) {
  if (!sweep) {
    return (
      <div className="flex h-full flex-col justify-center px-8">
        <span className="grid h-9 w-9 place-items-center rounded-lg bg-accent-soft text-accent">
          <Icon name="search" size={16} />
        </span>
        <h2 className="mt-4 text-[18px] leading-snug font-semibold tracking-[-0.015em]">Search every state registry at once</h2>
        <p className="mt-2 text-[13.5px] text-fg-2">
          Type a business name and run the sweep. An agent opens each state’s official business search in its own Kernel cloud browser, five at a time.
        </p>
        <p className="mt-2 text-[13.5px] text-fg-2">
          Each state ends with a verdict and the screenshots behind it. If a site asks for a person, you can take the browser, pass the check, and hand it back.
        </p>
      </div>
    );
  }

  const runs = Object.values(sweep.runs);
  const waiting = runs.filter((r) => r.status === "waiting_human");
  const live = runs.filter((r) => isLive(r) && r.status !== "waiting_human");
  const done = runs.filter((r) => r.status === "done" && r.outcome && r.outcome !== "excluded").sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0));
  const stopped = runs.filter((r) => r.status === "done" && r.mode === "direct" && r.outcome && STOPPED_BY_SITE.includes(r.outcome));
  const idle = !runs.some(isLive) && sweep.status !== "running";

  return (
    <div className="flex h-full flex-col">
      <AnimatePresence initial={false}>
        {waiting.length > 0 && !replaying && (
          <motion.section
            key="waiting"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.24, ease: EASE_OUT }}
            className="overflow-hidden border-b border-line"
          >
            <div className="space-y-2 px-5 py-4">
              <SectionLabel>Waiting for you</SectionLabel>
              {waiting.map((r) => (
                <button
                  key={r.abbr}
                  onClick={() => onOpenStage(r.abbr)}
                  className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-transform duration-150 active:scale-[0.985]"
                  style={{ background: PAINT.waiting_human.soft }}
                >
                  <span className="pulse-dot" style={{ color: PAINT.waiting_human.color }} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-semibold">{r.state} asks for a person</span>
                    <span className="block truncate text-[12px] text-fg-2">{r.waitReason ?? "The agent is paused."}</span>
                  </span>
                  <span className="text-[12.5px] font-semibold" style={{ color: "#cb1d63" }}>
                    Open
                  </span>
                </button>
              ))}
            </div>
          </motion.section>
        )}

        {live.length > 0 && (
          <motion.section
            key="live"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.26, ease: EASE_OUT }}
            className="overflow-hidden border-b border-line"
          >
            <div className="px-5 py-4">
              <SectionLabel right={<span className="tnum text-[12px] text-fg-3">{live.length} of 5 browsers</span>}>Live browsers</SectionLabel>
              <div className="mt-2.5 grid grid-cols-2 gap-2.5">
                <AnimatePresence mode="popLayout" initial={false}>
                  {live.map((r) => (
                    <LiveTile key={r.abbr} run={r} replaying={replaying} onOpen={() => (replaying ? onSelect(r.abbr) : onOpenStage(r.abbr))} />
                  ))}
                </AnimatePresence>
              </div>
            </div>
          </motion.section>
        )}

        {idle && stopped.length > 0 && !replaying && (
          <motion.section
            key="stopped"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.24, ease: EASE_OUT }}
            className="overflow-hidden border-b border-line"
          >
            <div className="px-5 py-4">
              <p className="text-[13.5px]">
                <span className="font-semibold">
                  {stopped.length} {stopped.length === 1 ? "registry" : "registries"}
                </span>{" "}
                stopped the default browser with a CAPTCHA or a block page.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button disabled={!canRetry} onClick={() => onRetryStopped(stopped.map((r) => r.abbr))} className="btn btn-primary">
                  <Icon name="shield" />
                  Retry {stopped.length === 1 ? "it" : `all ${stopped.length}`} with stealth
                </button>
                <span className="text-[12.5px] text-fg-3">or open one and take over yourself</span>
              </div>
            </div>
          </motion.section>
        )}
      </AnimatePresence>

      <section className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 py-4">
        <div className="px-3">
          <SectionLabel right={done.length > 0 ? <span className="tnum text-[12px] text-fg-3">{done.length}</span> : null}>Results</SectionLabel>
        </div>
        {done.length === 0 && <p className="mt-2 px-3 text-[13px] text-fg-2">Nothing has finished yet. The first results take about 15 seconds.</p>}
        <ul className="mt-1.5">
          <AnimatePresence initial={false}>
            {done.map((r) => (
              <ResultRow key={`${r.abbr}-${r.attempt}`} run={r} onSelect={onSelect} />
            ))}
          </AnimatePresence>
        </ul>
      </section>
    </div>
  );
}

function ResultRow({ run, onSelect }: { run: RunResult; onSelect: (abbr: string) => void }) {
  const p = paintOf(run);
  const helped = reachedWithHelp(run);
  const how = helped ? "with your help" : isRescued(run) ? "stealth retry" : null;
  return (
    <motion.li layout="position" initial={{ opacity: 0, transform: "translateY(-6px)" }} animate={{ opacity: 1, transform: "translateY(0px)" }} transition={{ duration: 0.24, ease: EASE_OUT }}>
      <button onClick={() => onSelect(run.abbr)} className="row flex w-full items-center gap-2.5 rounded-lg px-3 py-[7px] text-left">
        <Dot paint={p} />
        <span className="shrink-0 text-[13.5px] font-medium">{run.state}</span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-fg-2">{PAINT[p].label.toLowerCase()}</span>
        {how ? (
          <span
            className="shrink-0 rounded-full px-1.5 py-px text-[11px] font-medium"
            style={helped ? { background: PAINT.waiting_human.soft, color: "#cb1d63" } : { background: "var(--hover)", color: "var(--fg-2)" }}
          >
            {how}
          </span>
        ) : (
          run.signals.vendors.length > 0 && <span className="hidden max-w-[130px] shrink-0 truncate text-[12px] text-fg-3 sm:block">{run.signals.vendors.slice(0, 2).join(", ")}</span>
        )}
        <span className="tnum w-[50px] shrink-0 text-right text-[12px] whitespace-nowrap text-fg-3">{fmtShort(run.browserSeconds)}</span>
        <Icon name="chevron" size={12} className="row-chevron shrink-0 text-fg-3" />
      </button>
    </motion.li>
  );
}

function LiveTile({ run, replaying, onOpen }: { run: RunResult; replaying: boolean; onOpen: () => void }) {
  const lastShot = run.steps.at(-1)?.shot;
  return (
    <motion.button
      layout
      initial={{ opacity: 0, transform: "scale(0.96)" }}
      animate={{ opacity: 1, transform: "scale(1)" }}
      exit={{ opacity: 0, transform: "scale(0.96)", transition: { duration: 0.14 } }}
      transition={{ duration: 0.24, ease: EASE_OUT }}
      onClick={onOpen}
      className="group overflow-hidden rounded-lg bg-surface text-left"
      style={{ boxShadow: "var(--shadow-sm)" }}
      title="Open this browser"
    >
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-subtle">
        {run.liveViewUrl && !replaying ? (
          <iframe src={`${run.liveViewUrl}?readOnly=true`} title={`Live browser: ${run.state}`} className="pointer-events-none absolute inset-0 h-full w-full" allow="autoplay" tabIndex={-1} />
        ) : lastShot ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={`/api/evidence/${lastShot}`} alt="" className="absolute inset-0 h-full w-full object-cover object-top" />
        ) : (
          <span className="shimmer absolute inset-0" />
        )}
        <span className="absolute inset-0 grid place-items-center bg-[#14141f]/0 opacity-0 transition-[opacity,background-color] duration-150 group-hover:bg-[#14141f]/30 group-hover:opacity-100">
          <span className="btn btn-secondary !h-7 !px-2.5 !text-[12px]">
            <Icon name="pointer" size={12} /> Open
          </span>
        </span>
      </div>
      <div className="px-2.5 py-2">
        <p className="text-[12.5px] leading-tight font-semibold">{run.state}</p>
        <p className="mt-0.5 truncate text-[11.5px] text-fg-3">{run.status === "judging" ? "Judging the final page" : (run.steps.at(-1)?.action ?? "Opening the registry")}</p>
      </div>
    </motion.button>
  );
}
