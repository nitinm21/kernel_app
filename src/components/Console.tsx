"use client";

import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { Session } from "@/lib/access";
import { api } from "@/lib/client";
import type { SweepSummary } from "@/lib/sweepShared";
import type { BrowserMode, Registry, Sweep } from "@/lib/types";
import { PAINT, PAINT_ORDER, PORTFOLIO_URL, fmtSeconds, fmtUsd, isLive, sweepAt, timelineEnd, totalsOf, type Paint, type Totals } from "@/lib/ui";
import { Dot, EASE_OUT, Icon, Segmented, Ticker } from "./kit";
import SidePanel from "./SidePanel";
import StatePanel from "./StatePanel";
import TakeoverStage from "./TakeoverStage";
import UsMap from "./UsMap";

function isBusy(s: Sweep | null): boolean {
  return !!s && (s.status === "running" || Object.values(s.runs).some((r) => r.status !== "done"));
}

export default function Console() {
  const [registries, setRegistries] = useState<Registry[]>([]);
  const [list, setList] = useState<SweepSummary[]>([]);
  const [sweep, setSweep] = useState<Sweep | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [stage, setStage] = useState<string | null>(null);
  const [filter, setFilter] = useState<Paint | null>(null);
  const [query, setQuery] = useState("Walmart");
  const [mode, setMode] = useState<BrowserMode>("direct");
  const [starting, setStarting] = useState(false);
  const [now, setNow] = useState(0);
  const [replay, setReplay] = useState<{ t: number; playing: boolean; speed: number } | null>(null);
  const [zoom, setZoom] = useState<{ src: string; caption: string } | null>(null);
  const [session, setSession] = useState<Session | null>(null);

  const loadSweep = useCallback(async (id: string) => {
    const res = await api(`/api/sweeps/${id}`, { cache: "no-store" });
    if (!res.ok) return null;
    const s = (await res.json()) as Sweep;
    setSweep(s);
    setNow(Date.now());
    return s;
  }, []);

  const loadList = useCallback(async () => {
    const res = await api("/api/sweeps", { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as { active: string | null; sweeps: SweepSummary[] };
    setList(body.sweeps);
    return body;
  }, []);

  // First load: registries, past sweeps, and the sweep named in the URL (or the running one, or the latest).
  useEffect(() => {
    let alive = true;
    (async () => {
      const [regs, body] = await Promise.all([api("/api/registries").then((r) => r.json() as Promise<Registry[]>), loadList()]);
      if (!alive) return;
      setRegistries(regs);
      void api("/api/session")
        .then((r) => (r.ok ? (r.json() as Promise<Session>) : null))
        .then((v) => alive && v && setSession(v))
        .catch(() => {});
      const wanted = new URLSearchParams(window.location.search).get("sweep");
      const id = wanted ?? body?.active ?? body?.sweeps[0]?.id;
      if (id) {
        const s = await loadSweep(id);
        if (alive && s) {
          setQuery(s.query);
          setMode(s.mode);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [loadList, loadSweep]);

  // Poll while browsers are at work.
  const busy = isBusy(sweep);
  const sweepId = sweep?.id;
  useEffect(() => {
    if (!busy || !sweepId) return;
    const timer = setInterval(() => {
      void loadSweep(sweepId);
    }, 1000);
    return () => {
      clearInterval(timer);
      void loadList();
    };
  }, [busy, sweepId, loadSweep, loadList]);

  // One toast when the work settles, with the number that matters.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy && sweep) {
      const t = totalsOf(sweep, sweep.endedAt ?? sweep.createdAt);
      const reached = (t.counts.found ?? 0) + (t.counts.no_match ?? 0);
      const searched = t.total - (t.counts.excluded ?? 0);
      toast.success(`${reached} of ${searched} registries reached`, {
        description: t.helped > 0 ? `${t.helped} with your help, ${t.rescued} on a stealth retry.` : t.rescued > 0 ? `${t.rescued} of them on a stealth retry.` : `Search for “${sweep.query}”.`,
      });
    }
    wasBusy.current = busy;
  }, [busy, sweep]);

  // Replay clock. It skips idle gaps, for example the pause before a stealth retry.
  const raf = useRef(0);
  const playing = replay?.playing ?? false;
  useEffect(() => {
    if (!playing || !sweep) return;
    let last = performance.now();
    const end = timelineEnd(sweep);
    const spans = Object.values(sweep.runs).flatMap((r) => [[r.startedAt, r.endedAt] as const, ...r.previous.map((p) => [p.startedAt, p.endedAt] as const)]);
    const starts = spans
      .map(([a]) => a)
      .filter((n): n is number => !!n)
      .sort((a, b) => a - b);
    const tick = (ts: number) => {
      const dt = ts - last;
      last = ts;
      setReplay((prev) => {
        if (!prev || !prev.playing) return prev;
        let t = prev.t + dt * prev.speed;
        const active = spans.some(([a, b]) => a && b && a <= t && t < b);
        if (!active) {
          const next = starts.find((s) => s > t);
          if (next && next - t > 1500) t = next - 300;
        }
        if (t >= end) return { ...prev, t: end, playing: false };
        return { ...prev, t };
      });
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [playing, sweep]);

  // Escape steps back: the zoomed screenshot first, then the selected state.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || stage) return;
      if (zoom) setZoom(null);
      else setSelected(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stage, zoom]);

  const view = useMemo(() => (sweep && replay ? sweepAt(sweep, replay.t) : sweep), [sweep, replay]);
  const totals = useMemo(() => (view ? totalsOf(view, replay ? replay.t : now) : null), [view, now, replay]);
  const abbrs = useMemo(() => registries.map((r) => r.abbr), [registries]);
  const registryOf = useMemo(() => new Map(registries.map((r) => [r.abbr, r])), [registries]);
  const excluded = useMemo(() => registries.filter((r) => r.terms_automation === "prohibits").map((r) => r.abbr), [registries]);
  const searchable = Math.max(registries.length - excluded.length, 0);

  async function start() {
    setStarting(true);
    try {
      const res = await api("/api/sweeps", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, mode }) });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "The sweep did not start.");
      setReplay(null);
      setSelected(null);
      setFilter(null);
      setSweep(body as Sweep);
      setNow(Date.now());
      void loadList();
      window.history.replaceState(null, "", `/?sweep=${body.id}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setStarting(false);
    }
  }

  async function stop() {
    if (sweep) await api(`/api/sweeps/${sweep.id}`, { method: "DELETE" });
  }

  async function retry(states: string[], retryMode: BrowserMode, assist = false) {
    if (!sweep) return false;
    setReplay(null);
    const res = await api(`/api/sweeps/${sweep.id}/retry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ states, mode: retryMode, assist }),
    });
    const body = await res.json();
    if (!res.ok) toast.error(body.error ?? "The retry did not start.");
    await loadSweep(sweep.id);
    return res.ok;
  }

  /** Start an attempt where the agent drives to the wall and then gives the person the browser. */
  async function takeOver(abbr: string) {
    const current = sweep?.runs[abbr];
    const ok = await retry([abbr], current?.mode ?? "direct", true);
    if (ok) setStage(abbr);
  }

  async function control(abbr: string, action: "take" | "handback" | "end") {
    if (!sweep) return;
    const res = await api(`/api/sweeps/${sweep.id}/control`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ abbr, action }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      toast.error(body.reason ?? "That did not work.");
    }
    await loadSweep(sweep.id);
  }

  async function pick(id: string) {
    setReplay(null);
    setSelected(null);
    setFilter(null);
    const s = await loadSweep(id);
    if (s) {
      setQuery(s.query);
      setMode(s.mode);
      window.history.replaceState(null, "", `/?sweep=${id}`);
    }
  }

  const running = sweep?.status === "running";
  // On the hosted app, a visitor without an invite link can look at and replay sweeps but not start browsers.
  const viewOnly = !!session && !session.canRun;
  const canRetry = !!sweep && !replay && !Object.values(sweep.runs).some(isLive) && !running && !viewOnly;
  const selectedRun = selected && view ? view.runs[selected] : undefined;
  const stageRegistry = stage ? registryOf.get(stage) : undefined;

  return (
    <div className="flex min-h-dvh flex-col lg:h-dvh">
      <header className="flex h-[52px] shrink-0 items-center gap-4 border-b border-line bg-surface px-4">
        <div className="flex min-w-0 items-center gap-1.5">
          <a
            href={PORTFOLIO_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Nitin Murali, portfolio (opens in a new tab)"
            className="-mx-1.5 shrink-0 rounded-md px-1.5 py-1 text-[14px] font-medium text-fg-2 transition-colors duration-150 hover:bg-hover hover:text-fg"
          >
            Nitin Murali
          </a>
          <Icon name="chevron" size={12} className="ml-1.5 shrink-0 text-fg-3" />
          <h1 className="truncate text-[14px] font-semibold tracking-[-0.01em]">Registry Search</h1>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {list.length > 0 && (
            <label className="relative hidden items-center sm:flex">
              <span className="sr-only">Past sweeps</span>
              <select
                name="sweep"
                value={sweep?.id ?? ""}
                onChange={(e) => void pick(e.target.value)}
                className="btn btn-secondary max-w-[280px] cursor-pointer appearance-none !justify-start !pr-7 !font-medium"
              >
                {list.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.query}, {new Date(s.createdAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                  </option>
                ))}
              </select>
              <Icon name="chevron" size={11} className="pointer-events-none absolute right-2.5 rotate-90 text-fg-3" />
            </label>
          )}
        </div>
      </header>

      <main className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1fr)_420px]">
        <div className="flex min-h-0 min-w-0 flex-col">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!running && !busy && !viewOnly) void start();
            }}
            className="flex flex-wrap items-center gap-2.5 px-5 pt-4"
          >
            <label className="field flex min-w-[220px] flex-1 items-center gap-2 px-3">
              <Icon name="search" className="text-fg-3" />
              <span className="sr-only">Business name</span>
              <input
                name="business"
                autoComplete="off"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                maxLength={80}
                placeholder="Business name, for example Walmart"
                className="h-full w-full bg-transparent text-[14px] font-medium placeholder:font-normal placeholder:text-fg-3"
              />
            </label>
            <Segmented
              id="mode"
              value={mode}
              onChange={setMode}
              options={[
                { value: "direct", label: "Default", title: "A plain Kernel browser with a direct connection" },
                { value: "stealth", label: "Stealth", title: "Kernel stealth mode: managed proxy and CAPTCHA solver" },
              ]}
            />
            {running && !viewOnly ? (
              <button type="button" onClick={() => void stop()} className="btn btn-secondary btn-lg">
                <Icon name="stop" size={12} />
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={starting || busy || !query.trim() || viewOnly}
                title={viewOnly ? "Live searches on this hosted demo need an invite link" : undefined}
                className="btn btn-primary btn-lg"
              >
                {starting ? <span className="spinner" /> : null}
                Search {searchable} registries
                <kbd className="ml-1 rounded bg-white/15 px-1 text-[11px] font-medium">↵</kbd>
              </button>
            )}
          </form>
          {viewOnly && (
            <p className="px-5 pt-2 text-[12.5px] text-fg-2">
              You are looking at stored sweeps of the real registries. Select a state for its evidence, or press Replay. Live searches and browser takeover need an
              invite link, because each one uses paid browser time.
            </p>
          )}

          <div className="relative min-h-[300px] flex-1 px-3 py-2">
            <UsMap sweep={view} abbrs={abbrs} excluded={excluded} selected={selected} filter={filter} onSelect={setSelected} />
          </div>

          <div className="border-t border-line bg-surface px-5 py-3.5">
            {view && totals ? (
              <Summary
                sweep={view}
                totals={totals}
                filter={filter}
                onFilter={setFilter}
                replay={replay}
                canReplay={!!sweep && !busy}
                onReplay={setReplay}
                start={sweep?.createdAt ?? 0}
                end={sweep ? timelineEnd(sweep) : 0}
              />
            ) : (
              <p className="text-[13px] text-fg-2">
                {searchable} registries will be searched. {excluded.length} forbid automated searches in their terms and are left out.
              </p>
            )}
          </div>
        </div>

        <aside className="relative min-h-[420px] overflow-hidden border-t border-line bg-surface lg:min-h-0 lg:border-t-0 lg:border-l">
          <AnimatePresence mode="popLayout" initial={false}>
            {selected ? (
              <motion.div
                key={`state-${selected}`}
                className="absolute inset-0 bg-surface"
                initial={{ opacity: 0, transform: "translateX(18px)" }}
                animate={{ opacity: 1, transform: "translateX(0px)" }}
                exit={{ opacity: 0, transform: "translateX(18px)", transition: { duration: 0.12 } }}
                transition={{ duration: 0.24, ease: EASE_OUT }}
              >
                <StatePanel
                  registry={registryOf.get(selected)}
                  run={selectedRun}
                  canRetry={canRetry}
                  onRetry={(m) => void retry([selected], m)}
                  onTakeOver={() => void takeOver(selected)}
                  onOpenStage={() => !viewOnly && setStage(selected)}
                  onClose={() => setSelected(null)}
                  onZoom={(src, caption) => setZoom({ src, caption })}
                />
              </motion.div>
            ) : (
              <motion.div
                key="feed"
                className="absolute inset-0 bg-surface"
                initial={{ opacity: 0, transform: "translateX(-12px)" }}
                animate={{ opacity: 1, transform: "translateX(0px)" }}
                exit={{ opacity: 0, transition: { duration: 0.1 } }}
                transition={{ duration: 0.22, ease: EASE_OUT }}
              >
                <SidePanel sweep={view} replaying={!!replay} onSelect={setSelected} onOpenStage={viewOnly ? setSelected : setStage} onRetryStopped={(a) => void retry(a, "stealth")} canRetry={canRetry} />
              </motion.div>
            )}
          </AnimatePresence>
        </aside>
      </main>

      <AnimatePresence>
        {stage && stageRegistry && sweep && (
          <TakeoverStage
            key="stage"
            registry={stageRegistry}
            run={sweep.runs[stage]}
            onControl={(action) => control(stage, action)}
            onClose={() => {
              setSelected(stage);
              setStage(null);
            }}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {zoom && (
          <motion.div
            key="zoom"
            role="dialog"
            aria-modal="true"
            aria-label={zoom.caption}
            className="fixed inset-0 z-50 grid place-items-center bg-[#14141f]/60 p-6 backdrop-blur-[2px]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ duration: 0.18 }}
            onClick={() => setZoom(null)}
          >
            <motion.figure
              className="max-h-full max-w-5xl"
              initial={{ transform: "scale(0.96)" }}
              animate={{ transform: "scale(1)" }}
              exit={{ transform: "scale(0.98)" }}
              transition={{ duration: 0.22, ease: EASE_OUT }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={zoom.src} alt={zoom.caption} className="max-h-[82vh] w-auto rounded-xl" style={{ boxShadow: "var(--shadow-dialog)" }} />
              <figcaption className="mt-3 text-center text-[13px] text-white/90">{zoom.caption}</figcaption>
            </motion.figure>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

type ReplayState = { t: number; playing: boolean; speed: number } | null;

function Summary({
  sweep,
  totals,
  filter,
  onFilter,
  replay,
  canReplay,
  onReplay,
  start,
  end,
}: {
  sweep: Sweep;
  totals: Totals;
  filter: Paint | null;
  onFilter: (p: Paint | null) => void;
  replay: ReplayState;
  canReplay: boolean;
  onReplay: (fn: ReplayState | ((r: ReplayState) => ReplayState)) => void;
  start: number;
  end: number;
}) {
  const c = totals.counts;
  const reached = (c.found ?? 0) + (c.no_match ?? 0);
  const searched = totals.total - (c.excluded ?? 0);
  const stopped = (c.captcha ?? 0) + (c.blocked ?? 0);
  const inFlight = (c.running ?? 0) + (c.queued ?? 0) + (c.waiting_human ?? 0);
  const live = sweep.status === "running" || inFlight > 0;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-x-9 gap-y-3">
        <Metric label={`Reached, “${sweep.query}”`}>
          <Ticker value={reached} />
          <span className="text-fg-3"> / {searched}</span>
        </Metric>
        <Metric label="Stopped by the site">
          <Ticker value={stopped} />
        </Metric>
        {inFlight > 0 && (
          <Metric label="Still to go">
            <Ticker value={inFlight} />
          </Metric>
        )}
        <Metric label="Left out by terms">
          <Ticker value={c.excluded ?? 0} />
        </Metric>
        <div className="tnum ml-auto text-right text-[12px] leading-relaxed text-fg-3">
          <p>
            {live ? `${fmtSeconds(totals.elapsedMs / 1000)} elapsed` : `First pass ${fmtSeconds(totals.elapsedMs / 1000)}`}
          </p>
          <p>
            {fmtSeconds(totals.browserSeconds)} of browser time, {fmtUsd(totals.browserUsd)}
          </p>
        </div>
      </div>

      <div className="flex h-1.5 gap-[2px] overflow-hidden rounded-full" aria-hidden>
        {PAINT_ORDER.map((p) =>
          c[p] ? (
            <motion.div
              key={p}
              layout
              className="h-full rounded-full"
              style={{ background: p === "excluded" ? "#dcdce3" : PAINT[p].color, flexGrow: c[p], flexBasis: 0 }}
              transition={{ duration: 0.45, ease: EASE_OUT }}
            />
          ) : null,
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {PAINT_ORDER.filter((p) => c[p]).map((p) => (
          <button
            key={p}
            onClick={() => onFilter(filter === p ? null : p)}
            aria-pressed={filter === p}
            title={PAINT[p].help}
            className={`btn !h-7 !gap-1.5 !px-2 !text-[12px] !font-medium ${filter === p ? "bg-hover text-fg" : "btn-ghost"}`}
          >
            <Dot paint={p} size={7} />
            {PAINT[p].label}
            <span className="tnum text-fg-3">{c[p]}</span>
          </button>
        ))}
        {totals.rescued > 0 && (
          <span className="flex h-7 items-center gap-1.5 px-2 text-[12px] text-fg-2">
            <span className="h-[9px] w-[9px] rounded-full border-[1.5px] border-fg bg-white" />
            Stealth retry <span className="tnum text-fg-3">{totals.rescued}</span>
          </span>
        )}
        {totals.helped > 0 && (
          <span className="flex h-7 items-center gap-1.5 px-2 text-[12px] text-fg-2">
            <span className="h-[9px] w-[9px] rounded-full" style={{ background: PAINT.waiting_human.color }} />
            With your help <span className="tnum text-fg-3">{totals.helped}</span>
          </span>
        )}

        {canReplay && (
          <div className="ml-auto flex items-center gap-2">
            {!replay ? (
              <button onClick={() => onReplay({ t: start, playing: true, speed: 8 })} className="btn btn-secondary !h-7 !px-2.5 !text-[12px]">
                <Icon name="play" size={11} />
                Replay
              </button>
            ) : (
              <>
                <button
                  onClick={() => onReplay((r) => (r ? { ...r, playing: !r.playing, t: r.t >= end ? start : r.t } : r))}
                  className="btn btn-primary !h-7 !w-7 !p-0"
                  aria-label={replay.playing ? "Pause the replay" : "Play the replay"}
                >
                  <Icon name={replay.playing ? "pause" : "play"} size={11} />
                </button>
                <input
                  type="range"
                  name="replay-position"
                  className="replay w-[150px]"
                  aria-label="Replay position"
                  min={start}
                  max={end}
                  value={replay.t}
                  onChange={(e) => onReplay((r) => (r ? { ...r, t: Number(e.target.value), playing: false } : r))}
                />
                <Segmented
                  id="speed"
                  size="sm"
                  value={String(replay.speed)}
                  onChange={(s) => onReplay((r) => (r ? { ...r, speed: Number(s) } : r))}
                  options={[
                    { value: "4", label: "4×" },
                    { value: "8", label: "8×" },
                    { value: "16", label: "16×" },
                  ]}
                />
                <button onClick={() => onReplay(null)} className="btn btn-ghost !h-7 !px-2 !text-[12px]">
                  Done
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Metric({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[12px] text-fg-3">{label}</p>
      <p className="mt-0.5 text-[22px] leading-none font-semibold tracking-[-0.02em]">{children}</p>
    </div>
  );
}
