"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import type { BrowserMode, Outcome, Registry, RunResult, Sweep } from "@/lib/types";
import { fmtSeconds, fmtUsd, reachedWithHelp, totalsOf } from "@/lib/ui";
import { Badge } from "./kit";

interface Row {
  reg: Registry;
  run: RunResult | undefined;
  first: { mode: BrowserMode; outcome: Outcome | null } | null;
  retry: { mode: BrowserMode; outcome: Outcome | null } | null;
  vendors: string[];
  seconds: number;
}

const reached = (o: Outcome | null | undefined) => o === "found" || o === "no_match";

function Chip({ outcome }: { outcome: Outcome | null }) {
  if (!outcome) return <span className="text-fg-3">Not run</span>;
  return <Badge paint={outcome} />;
}

export default function Report() {
  const [sweep, setSweep] = useState<Sweep | null>(null);
  const [registries, setRegistries] = useState<Registry[]>([]);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      const regs = (await fetch("/api/registries").then((r) => r.json())) as Registry[];
      let id = new URLSearchParams(window.location.search).get("sweep");
      if (!id) {
        const body = (await fetch("/api/sweeps", { cache: "no-store" }).then((r) => r.json())) as { sweeps: { id: string }[] };
        id = body.sweeps[0]?.id ?? null;
      }
      const res = id ? await fetch(`/api/sweeps/${id}`, { cache: "no-store" }) : null;
      if (!alive) return;
      setRegistries(regs);
      if (res?.ok) setSweep((await res.json()) as Sweep);
      else setMissing(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  const rows = useMemo<Row[]>(() => {
    if (!sweep) return [];
    return registries
      .filter((reg) => sweep.runs[reg.abbr])
      .map((reg) => {
        const run = sweep.runs[reg.abbr];
        const prior = run.previous[0];
        const first = prior ? { mode: prior.mode, outcome: prior.outcome } : { mode: run.mode, outcome: run.outcome };
        const retry = prior ? { mode: run.mode, outcome: run.outcome } : null;
        const vendors = Array.from(new Set([...(prior?.vendors ?? []), ...run.signals.vendors]));
        const seconds = run.browserSeconds + run.previous.reduce((n, p) => n + p.browserSeconds, 0);
        return { reg, run, first, retry, vendors, seconds };
      });
  }, [sweep, registries]);

  if (missing) {
    return (
      <Shell>
        <p className="text-fg-2">
          There is no sweep to report on yet. <Link className="text-accent" href="/">Run a sweep</Link> first.
        </p>
      </Shell>
    );
  }
  if (!sweep) {
    return (
      <Shell>
        <p className="text-fg-2">Loading the sweep.</p>
      </Shell>
    );
  }

  const totals = totalsOf(sweep, sweep.endedAt ?? sweep.createdAt);
  const searched = rows.filter((r) => r.run?.outcome !== "excluded" && r.run?.outcome);
  const excluded = rows.filter((r) => r.run?.outcome === "excluded");
  const firstReached = searched.filter((r) => reached(r.first?.outcome));
  const rescued = searched.filter((r) => r.retry && !reached(r.first?.outcome) && reached(r.retry.outcome));
  const stillOut = searched.filter((r) => !reached(r.retry ? r.retry.outcome : r.first?.outcome));
  const helped = searched.filter((r) => r.run && reachedWithHelp(r.run));
  const firstMode = sweep.mode === "stealth" ? "stealth" : "default";
  // A retry that ended in a hard block after the first attempt only met a CAPTCHA, or lost a registry the first attempt reached.
  const worse = searched.filter((r) => r.retry && ((r.first?.outcome === "captcha" && r.retry.outcome === "blocked") || (reached(r.first?.outcome) && !reached(r.retry.outcome))));

  // Group the first attempts that failed, by what stopped them.
  const causes = new Map<Outcome, Row[]>();
  for (const r of searched) {
    const o = r.first?.outcome;
    if (!o || reached(o)) continue;
    causes.set(o, [...(causes.get(o) ?? []), r]);
  }

  // Protection vendors and how the first attempt fared behind each one.
  const vendors = new Map<string, { seen: Row[]; reachedFirst: number; reachedFinal: number }>();
  for (const r of searched) {
    for (const v of r.vendors) {
      const e = vendors.get(v) ?? { seen: [], reachedFirst: 0, reachedFinal: 0 };
      e.seen.push(r);
      if (reached(r.first?.outcome)) e.reachedFirst++;
      if (reached(r.retry ? r.retry.outcome : r.first?.outcome)) e.reachedFinal++;
      vendors.set(v, e);
    }
  }
  const vendorRows = Array.from(vendors.entries()).sort((a, b) => b[1].seen.length - a[1].seen.length);

  return (
    <Shell sweepId={sweep.id}>
      <h2 className="text-[26px] leading-tight font-semibold tracking-[-0.025em]">
        Can an agent search the state business registries?
      </h2>
      <p className="mt-2 max-w-[70ch] text-fg-2">
        One search for “{sweep.query}” on each registry, run on {new Date(sweep.createdAt).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" })} with
        Kernel cloud browsers. The first attempt used a {firstMode} browser. The agent model was {sweep.agentModel}, and the OpenAI Decisions API ({sweep.judgeModel})
        judged each final page.
      </p>

      <dl className="mt-7 grid grid-cols-2 gap-x-8 gap-y-5 border-y border-line py-5 sm:grid-cols-5 lg:grid-flow-col lg:auto-cols-fr lg:grid-cols-none">
        <Stat value={searched.length} label="registries searched" />
        <Stat value={firstReached.length} label={`reached with a ${firstMode} browser`} />
        <Stat value={rescued.length - helped.length} label="more reached on a stealth retry" />
        {helped.length > 0 && <Stat value={helped.length} label="more reached with a person's help" />}
        <Stat value={stillOut.length} label="still not reached" />
        <Stat value={excluded.length} label="left out because their terms forbid automation" />
      </dl>
      <p className="tnum mt-3 text-[13px] text-fg-2">
        Total browser time {fmtSeconds(totals.browserSeconds)}, about {fmtUsd(totals.browserUsd)} at Kernel’s headful rate. {Math.round(totals.tokens / 1000)}k agent model
        tokens.
      </p>
      {worse.length > 0 && (
        <p className="mt-3 max-w-[72ch] rounded-md bg-[#fbe9e7] px-3.5 py-2.5 text-[14px] text-[#7d2018]">
          The stealth browser did worse on {worse.length === 1 ? "one registry" : `${worse.length} registries`}: {worse.map((r) => r.reg.state).join(" and ")}. The default
          browser met a CAPTCHA there, and the stealth browser, which connects through a proxy, was refused outright.
        </p>
      )}

      <section className="mt-10 grid gap-10 lg:grid-cols-2">
        <div>
          <h3 className="text-[14px] font-semibold">What stopped the {firstMode} browser</h3>
          {causes.size === 0 ? (
            <p className="mt-2 text-fg-2">Nothing. Every searched registry was reached on the first attempt.</p>
          ) : (
            <table className="mt-3 w-full text-left text-[14px]">
              <tbody>
                {Array.from(causes.entries())
                  .sort((a, b) => b[1].length - a[1].length)
                  .map(([o, list]) => (
                    <tr key={o} className="border-t border-line align-top">
                      <td className="py-2 pr-3">
                        <Chip outcome={o} />
                      </td>
                      <td className="tnum py-2 pr-3 font-semibold">{list.length}</td>
                      <td className="py-2 text-fg-2">{list.map((r) => r.reg.state).join(", ")}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </div>
        <div>
          <h3 className="text-[14px] font-semibold">Protection seen, and access behind it</h3>
          {vendorRows.length === 0 ? (
            <p className="mt-2 text-fg-2">No known bot-protection vendor was detected on the searched registries.</p>
          ) : (
            <table className="mt-3 w-full text-left text-[14px]">
              <thead>
                <tr className="text-[12.5px] text-fg-2">
                  <th className="pb-1.5 font-semibold">Vendor or widget</th>
                  <th className="pb-1.5 font-semibold">Registries</th>
                  <th className="pb-1.5 font-semibold">Reached first try</th>
                  <th className="pb-1.5 font-semibold">Reached in the end</th>
                </tr>
              </thead>
              <tbody>
                {vendorRows.map(([v, e]) => (
                  <tr key={v} className="tnum border-t border-line">
                    <td className="py-2 pr-3 font-semibold">{v}</td>
                    <td className="py-2 pr-3">{e.seen.length}</td>
                    <td className="py-2 pr-3">{e.reachedFirst}</td>
                    <td className="py-2">{e.reachedFinal}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="mt-2 text-[12.5px] text-fg-3">Detected from cookie names, response headers, and challenge markup. A registry can sit behind more than one.</p>
        </div>
      </section>

      <section className="mt-10">
        <h3 className="text-[14px] font-semibold">Every registry</h3>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-[13.5px]">
            <thead>
              <tr className="text-[12.5px] text-fg-2">
                <th className="pb-1.5 font-semibold">State</th>
                <th className="pb-1.5 font-semibold">First attempt</th>
                <th className="pb-1.5 font-semibold">Retry</th>
                <th className="pb-1.5 font-semibold">Protection seen</th>
                <th className="pb-1.5 font-semibold">Browser time</th>
                <th className="pb-1.5 font-semibold">Published rules</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.reg.abbr} className="border-t border-line align-top">
                  <td className="py-2 pr-3">
                    <Link href={`/?sweep=${sweep.id}`} className="font-semibold">
                      {r.reg.state}
                    </Link>
                  </td>
                  <td className="py-2 pr-3">
                    <Chip outcome={r.first?.outcome ?? null} />
                    {r.first && r.run?.outcome !== "excluded" && <span className="ml-1.5 text-[12px] text-fg-3">{r.first.mode === "stealth" ? "stealth" : "default"}</span>}
                  </td>
                  <td className="py-2 pr-3">
                    {r.retry ? (
                      <>
                        <Chip outcome={r.retry.outcome} />
                        <span className="ml-1.5 text-[12px] text-fg-3">{r.retry.mode === "stealth" ? "stealth" : "default"}</span>
                      </>
                    ) : (
                      <span className="text-fg-3">{r.run?.outcome === "excluded" ? "" : "None"}</span>
                    )}
                  </td>
                  <td className="py-2 pr-3 text-fg-2">{r.run?.outcome === "excluded" ? <span className="text-fg-3">Not searched</span> : r.vendors.join(", ") || "None detected"}</td>
                  <td className="tnum py-2 pr-3 text-fg-2">{r.seconds ? fmtSeconds(r.seconds) : ""}</td>
                  <td className="py-2 text-fg-2">
                    {r.reg.terms_automation === "prohibits" ? (
                      <>
                        Terms forbid automation.{" "}
                        {r.reg.terms_url && (
                          <a className="text-accent" href={r.reg.terms_url} target="_blank" rel="noreferrer">
                            Source
                          </a>
                        )}
                      </>
                    ) : r.reg.terms_automation === "restricts" ? (
                      "Terms restrict disruptive automation"
                    ) : r.reg.terms_automation === "silent" ? (
                      "Terms silent on automation"
                    ) : (
                      "No terms found"
                    )}
                    {r.reg.robots === "disallows" ? "; robots.txt disallows the path" : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mt-10 max-w-[72ch] text-[14px] text-fg-2">
        <h3 className="text-[14px] font-semibold text-fg">How to read this</h3>
        <p className="mt-2">
          Each registry got one public name search. “Reached” means the registry answered the search, with results or with a clear “no records” message. “Stopped” means a
          CAPTCHA or a block page stood between the browser and the results. A default browser is a plain Kernel browser with a direct connection. A stealth browser adds
          Kernel’s managed proxy and CAPTCHA solver.
        </p>
        <p className="mt-2">
          One search per registry is a small sample, and sites change their rules often. Treat the counts as a snapshot of one day, not a rate. The screenshots behind every
          verdict are on the map view.
        </p>
      </section>
    </Shell>
  );
}

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <div>
      <dt className="sr-only">{label}</dt>
      <dd>
        <span className="tnum block text-[32px] leading-none font-semibold tracking-[-0.03em]">{value}</span>
        <span className="mt-1.5 block text-[13px] leading-snug text-fg-2">{label}</span>
      </dd>
    </div>
  );
}

function Shell({ children, sweepId }: { children: React.ReactNode; sweepId?: string }) {
  return (
    <div className="min-h-dvh bg-surface">
      <header className="sticky top-0 z-10 flex h-[52px] items-center gap-4 border-b border-line bg-surface/90 px-4 backdrop-blur">
        <div className="flex items-center gap-2.5">
          <p className="text-[14px] font-semibold tracking-[-0.01em]">Registry Sweep</p>
        </div>
        <nav className="flex h-full items-stretch gap-1 text-[13px]" aria-label="Views">
          <Link href={sweepId ? `/?sweep=${sweepId}` : "/"} className="flex items-center px-2 text-fg-2 transition-colors duration-150 hover:text-fg">
            Map
          </Link>
          <span className="relative flex items-center px-2 font-medium">
            Report
            <span className="absolute inset-x-2 -bottom-px h-[2px] rounded-full bg-fg" />
          </span>
        </nav>
      </header>
      <main className="mx-auto max-w-[1080px] px-5 py-10">{children}</main>
    </div>
  );
}
