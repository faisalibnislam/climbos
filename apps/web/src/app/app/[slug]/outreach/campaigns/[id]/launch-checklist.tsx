// The campaign Overview's pre-launch checklist (lib/launch-checklist.ts), shown until the first email goes out.
import Link from "next/link";
import { IconAlert, IconCheck } from "@/components/icons";
import type { LaunchItem } from "@/lib/launch-checklist";
import { TestSendButton } from "./test-send";

export function LaunchChecklist({ slug, id, items, people, canEdit, testWaiting }: { slug: string; id: string; items: LaunchItem[]; people: number; canEdit: boolean; testWaiting: string | null }) {
  const done = items.filter((i) => i.state === "done").length;
  const next = items.find((i) => i.state !== "done");
  return (
    <section aria-label="Before you launch" className="flex flex-col gap-3 rounded-card border border-line bg-surface p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="text-section-title">Before you launch</h2>
        <span className="tnum text-meta text-fg-2">
          {done} of {items.length} ready
        </span>
      </div>
      <p className="text-ui text-fg-2">
        {people ? `${people.toLocaleString("en-GB")} ${people === 1 ? "person is" : "people are"} in this campaign. Results show here once the first emails go out.` : "Results show here once the first emails go out."}
      </p>
      <div className="h-1.5 overflow-hidden rounded-full bg-hover" role="progressbar" aria-label="Before you launch" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done}>
        <div className="h-full rounded-full bg-leaf" style={{ width: `${(done / Math.max(1, items.length)) * 100}%` }} />
      </div>
      <ol className="flex flex-col">
        {items.map((i) => (
          <li key={i.key} className="flex flex-wrap items-center gap-3 border-t border-line py-2.5 first:border-t-0">
            <span
              aria-hidden
              className={`flex size-5 shrink-0 items-center justify-center rounded-full ${i.state === "done" ? "bg-leaf text-white" : i.state === "warn" ? "text-amber" : "border border-line-2"}`}
            >
              {i.state === "done" ? <IconCheck className="size-3" /> : i.state === "warn" ? <IconAlert className="size-4" /> : null}
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="text-ui font-medium">
                {i.title}
                <span className="sr-only">{i.state === "done" ? " (ready)" : i.state === "warn" ? " (check this)" : " (to do)"}</span>
              </span>
              <span className="text-meta text-fg-2">{i.detail}</span>
            </div>
            {i.key === "test" && canEdit ? (
              <TestSendButton slug={slug} id={id} again={i.state === "done"} waiting={testWaiting} />
            ) : i.href && i.action ? (
              <Link href={i.href} className={`shrink-0 text-ui font-medium ${i === next ? "text-sage hover:text-fg" : "text-fg-2 hover:text-fg"}`}>
                {i.action}
              </Link>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
