"use client";
// What the newest report of a project says to fix first, when that report isn't of its website: an email's, a document's, an ad's.
// Its problems aren't followed from test to test, so Home, the project's page and Problems show the report itself, always with the test it comes from.
import Link from "next/link";
import { letter, title, type Severity, type SubjectType } from "@climbos/engine";
import { useData } from "@/lib/call";
import { day, lower, plural } from "@/lib/format";
import { typeLook } from "@/lib/type-looks";
import { fixText } from "@/lib/website";
import { projectHref } from "@/lib/where";
import { ButtonLink, Card, Copy, cx, Notice, Pad, Tag, textLink, Waiting } from "@/ui/kit";
import { useApp } from "./app";
import { Item } from "./problem-item";
import type { Site } from "./project-bits";
import { useCalled } from "@/lib/use-called";
import { isNamed } from "@climbos/cloud/named";

export type OtherReport = NonNullable<Site["report"]>;
/** Which test it was, such as Newsletter “Spring sale”. */
export const calledReport = (r: Pick<OtherReport, "subject" | "title" | "name">) => { const type = typeLook(r.subject as SubjectType).title, name = r.name ?? r.title; return name ? `${type} “${name}”` : type; };
export const gradeOf = (r: Pick<OtherReport, "score">) => (r.score === null ? "No grade" : `Grade ${letter(r.score)}, ${Math.round(r.score)} of 100`);
const reportHref = (r: Pick<OtherReport, "uuid">) => `/app/tests/${r.uuid}`;

/** The three to fix first, each with its fix. */
function Fixes({ host, report }: { host: string; report: OtherReport }) {
  const name = useCalled();
  const { team } = useApp(), { data, error } = useData("problems.ofReport", { team, uuid: report.uuid });
  if (error) return <Notice text={error.message} />;
  if (data === undefined) return <Waiting text="Reading the report" />;
  if (!data) return <p className="text-fg-2">Open the report to see what it found.</p>;
  if (!data.total) return <p className="text-fg-2">This test found nothing to fix.</p>;
  return (
    <div className="flex flex-col gap-3">
      <ol className="flex flex-col gap-3">{data.first.map((f) => (
        <li key={f.id} className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1"><Link href={`${reportHref(report)}?tab=findings#${f.id}`} className="min-h-6 font-medium hover:underline">{f.title}</Link><Tag text={title("severity", f.severity as Severity)} tone={f.severity === "critical" || f.severity === "high" ? "red" : f.severity === "medium" ? "amber" : "gray"} /></div>
          {f.fix && <p className="max-w-[72ch] text-pretty"><span className="font-medium">Fix:</span> {f.fix}</p>}
          {f.fix && <div><Copy text={fixText({ host, project: isNamed(host) ? name(host) : null, title: f.title, fix: f.fix })} label="Copy the fix" /></div>}
        </li>
      ))}</ol>
      {data.total > data.first.length && <Link href={`${reportHref(report)}?tab=findings`} className={cx(textLink, "self-start text-meta")}>{data.total - data.first.length} more in the report</Link>}
    </div>
  );
}

/** On Home, among what needs someone. */
export function ReportItem({ host, report, first }: { host: string; report: OtherReport; first: boolean }) {
  const name = useCalled();
  return (
    <Item icon={typeLook(report.subject as SubjectType).icon} tone="gray" name={calledReport(report)} href={reportHref(report)}
      where={<><Link href={projectHref(host)} className="inline-flex min-h-6 items-center hover:underline">{name(host)}</Link>. Tested {day(report.date)}. {gradeOf(report)}</>}
      actions={<ButtonLink kind={first ? "primary" : undefined} href={reportHref(report)}>Read the report</ButtonLink>}>
      <Fixes host={host} report={report} />
    </Item>
  );
}
/** On the project's own page and in Problems. `named`: the page is about more than this project. */
export function ReportCard({ host, report, named }: { host: string; report: OtherReport; named?: boolean }) {
  const name = useCalled();
  return (
    <Card title={named ? name(host) : "Fix these first"} note={`From the ${lower(calledReport(report))}, tested ${day(report.date)}. ${gradeOf(report)}.`} action={<Link href={reportHref(report)} className={cx(textLink, "text-meta font-medium")}>Read the report</Link>}>
      <Pad><Fixes host={host} report={report} /></Pad>
    </Card>
  );
}
/** How many of these a page shows: each is read by itself. */
export const MOST_REPORTS = 5;
/** Whether lists may not say that a project has nothing open: its newest test, or its newest report, isn't of its website. */
export const offSite = (s: { report: unknown; latest: { subject: string | null } }) => Boolean(s.report) || Boolean(s.latest.subject);
