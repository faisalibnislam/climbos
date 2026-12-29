"use client";
// What the forms of the critics and of the desk tools share: which project something is saved in, and whether it reads the project's business brief.
import { hostOf, isPrivate, webAddress } from "@climbos/engine";
import { briefTold } from "@climbos/engine/brief-parts";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useData } from "@/lib/call";
import { projectsFor, type Home } from "@/lib/home";
import { Card, Row, Switch, textLink } from "@/ui/kit";
import { useApp } from "./app";

/** The same value once it has stood still for a moment, so that an address isn't asked about at every letter. */
export function useSettled<T extends string | number | null>(value: T, ms = 600): T | null { const [still, set] = useState(value); useEffect(() => { const t = setTimeout(() => set(value), ms); return () => clearTimeout(t); }, [value, ms]); return still === value ? still : null; }

const NOBODY: Home = { project: "", name: "no project", site: null };
/**
 * Where something is saved. `project` is what the form holds: a project's key, a new name or nothing. `url` is the address of the page it is about, when it is about one: then it belongs to that website.
 * `home` is the project as far as it is one already, which is where a brief can be. A new name has none yet.
 */
export function usePlace(project: string | null, url?: string) {
  const { team } = useApp(), { data: known } = useData("projects.names", { team }), { data: sites } = useData("projects.list", { team }), projects = projectsFor(sites ?? [], known);
  const place: Home = project === null ? NOBODY : (() => { const p = projects.find((x) => x.host === project || x.name === project); return { project, name: p?.name ?? project, site: p && p.host === p.name ? p.host : null }; })();
  const whole = url === undefined ? null : webAddress(url), home = useSettled(url !== undefined ? (whole && !isPrivate(whole) ? hostOf(whole).replace(/^www\./, "") : null) : projects.some((p) => p.host === project) ? project : null);
  return { projects, place, /** Whether a project was chosen. */ chosen: project !== null, home, homeName: url !== undefined ? home : place.name };
}
/** What the "Saved in" line of a check says. */
export const placeSaid = (place: Home) => (place.name === NOBODY.name ? "No project" : place.name);

/** Whether the tool gets the project's business brief, or the way to write one. Nothing without a project. `takes` says who reads it, such as "The critics take it". */
export function BriefRow({ host, name, on, onChange, takes, note }: { host: string; name: string; on: boolean; onChange: (on: boolean) => void; takes: string; /** What a brief is good for here, after the link that writes one. */ note: string }) {
  const { team } = useApp(), { data } = useData("briefs.get", { team, host }), page = `/app/critics/projects/${encodeURIComponent(host)}?tab=brief`;
  if (!data) return null;
  return briefTold(data.brief) ? <Card><Row title={`Use the business brief of ${name}`} note={<>{takes} as what you say, not as proof. <Link href={page} className={textLink}>Read or change it</Link></>}><Switch label={`Use the business brief of ${name}`} on={on} onChange={onChange} /></Row></Card>
    : <p className="text-fg-2"><Link href={page} className={textLink}>Add a business brief for {name}</Link>, {note}</p>;
}
