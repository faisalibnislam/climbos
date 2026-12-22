"use client";
// The Technical tab's extras: what to fix with the exact elements and code, speed per page on desktop and phone,
// and how each check did across the site's earlier tests.
import { accessHtml, hintFor, hostOf, one, placeFix, type Check, type PageSpeed, type Run } from "@climbos/engine";
import { useMemo, useState } from "react";
import { call, useAct, useData, type Answer } from "@/lib/call";
import { useRunHost } from "@/lib/test-types";
import { when } from "@/lib/format";
import { Button, Card, Copy, cx, Icon, Notice, Pad, Select, textLink, Waiting } from "@/ui/kit";
import { useApp } from "./app";

const path = (url: string) => { try { const u = new URL(url); return u.pathname === "/" ? "Home page" : decodeURI(u.pathname); } catch { return url; } };
const order = { fail: 0, warning: 1, notChecked: 2, pass: 3 } as const;

/** Everything the Technical tab adds below the checks. `uuid` is absent on shared links, which show no history. */
export function TechnicalExtra({ run, uuid }: { run: Run; uuid?: string }) {
  const a = run.audit, host = useRunHost(run);
  if (!a) return null;
  return (
    <>
      <FixList checks={a.checks} />
      {a.speed && a.speed.length > 0 && <SpeedTable speed={a.speed} />}
      {uuid && host && <CheckHistory host={host} uuid={uuid} />}
    </>
  );
}

/** The report as a file, with the team's own name on it when its branding is on. */
export const accessFile = (run: Run, b: Answer<"teams.get">["branding"]) => ({
  name: `accessibility-${hostOf(run.setup.url)}-${run.date.slice(0, 10)}.html`,
  html: accessHtml(run, b?.on ? { company: b.company, color: b.color, website: b.website, footer: b.footer } : null),
});
/** Saves the accessibility report as one file, made here from the test on the page. Only a website has one. */
export function AccessReport({ run }: { run: Run }) {
  const app = useApp(), { busy, error, act } = useAct();
  if (!run.audit || run.setup.subject) return null;
  const save = () => act(async () => {
    // A team with its own branding gets its own name on it. Without an answer nothing is saved, so climbOS's name never slips in.
    const file = accessFile(run, (await call("teams.get", { team: app.team })).branding);
    const url = URL.createObjectURL(new Blob([file.html], { type: "text/html;charset=utf-8" })), a = document.createElement("a");
    a.href = url; a.download = file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
  return <div className="flex items-center gap-3">{error && <Notice text={error} />}<Button icon="arrow-up-from-bracket" disabled={busy} onClick={() => void save()}>{busy ? "Preparing the file" : "Accessibility report"}</Button></div>;
}

/** Each failed check, worst first, with the elements it was seen on and what to change. */
export function FixList({ checks }: { checks: Check[] }) {
  const bad = checks.filter((c) => c.result === "fail" || c.result === "warning").sort((x, y) => order[x.result] - order[y.result] || y.weight - x.weight);
  if (!bad.length) return null;
  return (
    <Card title="Fix list" note="What to change for each check that didn’t pass, with the elements it was seen on.">
      {bad.map((c) => <FixItem key={c.id} check={c} />)}
    </Card>
  );
}
function FixItem({ check: c }: { check: Check }) {
  const hint = hintFor(c), [open, setOpen] = useState(false), places = c.places ?? [];
  return (
    <Pad className="flex flex-col gap-2">
      <button type="button" className="flex items-start gap-2.5 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={c.result === "fail" ? "circle-xmark" : "circle-exclamation"} className={cx("mt-0.5", c.result === "fail" ? "text-red" : "text-amber")} label={c.result === "fail" ? "Problem" : "Could be better"} />
        <span className="min-w-0 flex-1"><span className="block font-semibold">{c.title}</span><span className="block text-fg-2">{hint?.fix ?? c.detail}</span></span>
        <Icon name="chevron-right" size={10} className={cx("mt-1.5 text-fg-3 transition-transform", open && "rotate-90")} />
      </button>
      {open && (
        <div className="flex flex-col gap-3 pl-7">
          <p className="text-meta text-fg-2">{c.detail}</p>
          {places.length > 0 && <ul className="flex flex-col gap-3">{places.map((p, n) => {
            const fixed = placeFix(c.id, p);
            return (
              <li key={`${p.selector}${n}`} className="flex flex-col gap-1.5 rounded-control border border-line-2 p-3">
                <div className="flex flex-wrap items-center gap-2 text-meta"><span className="text-fg-3">{path(p.page)}</span><code className="min-w-0 flex-1 break-all font-mono">{p.selector}</code><Copy text={p.selector} label="Copy selector" /></div>
                <Code text={p.snippet} />
                {fixed && <><p className="text-meta text-fg-3">Suggested change</p><Code text={fixed} copy /></>}
              </li>
            );
          })}</ul>}
          {!places.length && c.examples.length > 0 && <ul className="flex flex-col gap-1 text-meta text-fg-2">{c.examples.slice(0, 6).map((x) => <li key={x} className="line-clamp-3 break-all">{x}</li>)}</ul>}
          {hint?.code && <><p className="text-meta text-fg-3">Example</p><Code text={hint.code} copy /></>}
        </div>
      )}
    </Pad>
  );
}
const Code = ({ text, copy }: { text: string; copy?: boolean }) => (
  <div className="relative">
    <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-control bg-surface-2 p-2.5 pr-16 font-mono text-meta">{text}</pre>
    {copy && <div className="absolute right-1.5 top-1.5"><Copy text={text} /></div>}
  </div>
);

/** Load, first and largest paint, and layout shift for each page, as the test's browser measured them. */
export function SpeedTable({ speed }: { speed: PageSpeed[] }) {
  const pages = [...new Set(speed.map((s) => s.url))], at = (url: string, d: PageSpeed["device"]) => speed.find((s) => s.url === url && s.device === d);
  const noShift = speed.every((s) => s.cls === null);
  const sec = (v: number | null | undefined, good: number, fair: number) => v == null ? <span className="text-fg-3">–</span> : <span className={v <= good ? "text-sage" : v <= fair ? "text-amber" : "text-red"}>{one(v)} s</span>;
  const shift = (v: number | null | undefined) => v == null ? <span className="text-fg-3">–</span> : <span className={v <= 0.1 ? "text-sage" : v <= 0.25 ? "text-amber" : "text-red"}>{v.toFixed(2)}</span>;
  const cell = "px-3 py-2 text-right tabular-nums";
  return (
    <Card title="Speed per page" note={`Measured once in the test’s browser, not by real visitors.${noShift ? " Safari’s engine doesn’t report layout shift." : ""}`}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-meta">
          <thead className="text-fg-3"><tr><th className="px-3 py-2 text-left font-normal">Page</th><th className={cx(cell, "font-normal")}>Loaded</th><th className={cx(cell, "font-normal")}>Largest paint, desktop</th><th className={cx(cell, "font-normal")}>Largest paint, phone</th>{!noShift && <th className={cx(cell, "font-normal")}>Layout shift</th>}</tr></thead>
          <tbody>{pages.map((url) => { const d = at(url, "desktop"), p = at(url, "phone"); return (
            <tr key={url} className="border-t border-line-2">
              <td className="max-w-[260px] truncate px-3 py-2" title={url}>{path(url)}</td>
              <td className={cell}>{sec(d?.load ?? p?.load, 3, 6)}</td><td className={cell}>{sec(d?.lcp, 2.5, 4)}</td><td className={cell}>{sec(p?.lcp, 2.5, 4)}</td>
              {!noShift && <td className={cell}>{shift(Math.max(d?.cls ?? -1, p?.cls ?? -1) < 0 ? null : Math.max(d?.cls ?? 0, p?.cls ?? 0))}</td>}
            </tr>
          ); })}</tbody>
        </table>
      </div>
    </Card>
  );
}

const MARK: Record<string, [string, string]> = { pass: ["bg-sage", "Pass"], warning: ["bg-amber", "Could be better"], fail: ["bg-red", "Problem"], notChecked: ["bg-line-2", "Not checked"] };
/** Each check's result in the site's earlier tests, oldest on the left. */
export function CheckHistory({ host, uuid }: { host: string; uuid: string }) {
  const { team } = useApp(), { data, error } = useData("checks.history", { team, host }), [show, setShow] = useState<"changed" | "all">("changed");
  const rows = useMemo(() => {
    if (!data) return [];
    const list = data.checks.map((c) => ({ ...c, results: data.tests.map((t) => t.checks[c.id] ?? null) }));
    return show === "all" ? list : list.filter((c) => new Set(c.results.filter((r) => r !== null)).size > 1);
  }, [data, show]);
  if (error) return <Notice text={error.message} />;
  if (!data) return <Waiting text="Reading earlier tests of this website" />;
  const cut = data.more && <p className="text-meta text-fg-2">There are older tests that aren’t shown.</p>;
  if (data.tests.length < 2) return cut ? <Card title="Check history"><Pad>{cut}</Pad></Card> : null;
  return (
    <Card title="Check history" note={`The last ${data.tests.length} tests of ${host}, oldest first.`} action={<Select label="Show" value={show} options={["changed", "all"] as const} title={(s) => (s === "changed" ? "Checks that changed" : "Every check")} onChange={setShow} />}>
      {!rows.length ? <Pad><p className="text-fg-2">No check has changed across these tests.</p></Pad> : (
        <div className="overflow-x-auto">
          <table className="w-full text-meta">
            <thead><tr><th className="px-3 py-2 text-left font-normal text-fg-3">Check</th>{data.tests.map((t) => <th key={t.uuid} className="px-1 py-2 font-normal"><a href={`/app/tests/${t.uuid}?tab=technical`} className={cx(textLink, "whitespace-nowrap", t.uuid === uuid && "font-semibold")} title={`${when(t.date)} · ${t.pages} pages`}>{new Date(t.date).toLocaleDateString("en", { month: "short", day: "numeric" })}</a></th>)}</tr></thead>
            <tbody>{rows.map((c) => (
              <tr key={c.id} className="border-t border-line-2">
                <td className="px-3 py-2">{c.title}</td>
                {c.results.map((r, n) => <td key={n} className="px-1 py-2 text-center">{r ? <span role="img" aria-label={MARK[r]?.[1] ?? r} title={MARK[r]?.[1] ?? r} className={cx("inline-block size-3 rounded-full", MARK[r]?.[0] ?? "bg-line-2")} /> : <span className="text-fg-3" title="Not measured then">·</span>}</td>)}
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {cut && <Pad>{cut}</Pad>}
    </Card>
  );
}
