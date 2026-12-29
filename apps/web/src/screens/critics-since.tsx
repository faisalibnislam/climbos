"use client";
// Marketing critics, a review that follows another: what was fixed since, what is still there and what is new.
import type { Compared, ComparedPoint, Fate, Take } from "@climbos/engine";
import Link from "next/link";
import { plural, when } from "@/lib/format";
import { cx, Icon, PANEL, textLink, type IconName } from "@/ui/kit";
import { reviewHref } from "./critics-list";
import { useCast } from "./critics-cast";
import type { StoredReview } from "./critics-points";
import { PART } from "./made-page";

const LOOK: Record<Fate | "new", { name: string; icon: IconName; tone: string }> = { still: { name: "Still there", icon: "triangle-exclamation", tone: "text-amber" }, new: { name: "New", icon: "plus", tone: "text-fg-2" }, fixed: { name: "Fixed", icon: "circle-check", tone: "text-sage" }, unclear: { name: "Can’t tell", icon: "circle-question", tone: "text-fg-2" } };
type Line = { key: string; title: string; /** Below it: words of the material, and what is said of it. */ quote?: string; says?: string; /** The point of this review it leads to. */ ref?: string };

export function Since({ c, r, takes, show }: { c: Compared; r: StoredReview; takes: Take[]; show: (critic: string, point?: number) => void }) {
  const { nameOf } = useCast(), at = (ref: string) => { const [critic, n] = ref.split(" "); return { critic: critic!, n: Number(n), p: takes.find((t) => t.critic === critic)?.points[Number(n) - 1] }; };
  const was = (now: Fate) => c.points.filter((p) => p.now === now).map((p: ComparedPoint): Line => ({ key: p.ref, title: p.title, ...(p.same ? { ref: p.same } : {}), ...(p.words ? { quote: p.words } : {}), ...(p.as && now === "still" ? { says: `You marked it ${p.as === "done" ? "Done" : "Later"}.` } : {}) }));
  const groups: [Fate | "new", Line[]][] = [["still", was("still")], ["new", c.fresh.flatMap((ref): Line[] => { const x = at(ref); return x.p ? [{ key: ref, title: x.p.title, says: nameOf(x.critic), ref }] : []; })], ["fixed", was("fixed")], ["unclear", was("unclear")]];
  const closed = r.follows?.closed ?? 0, nothing = c.points.length > 0 && c.points.every((p) => p.now === "unclear");
  return (
    <section aria-labelledby="since" className={PANEL}><h2 id="since" className={PART}>Since the last review</h2>
      <p className="mt-0.5 text-pretty text-fg-2">Beside {r.follows?.there ? <Link href={reviewHref(c.uuid)} className={textLink}>{c.title}</Link> : c.title}, {when(c.date)}{closed > 0 && `. The critics were told that ${plural(closed, "point")} ${closed === 1 ? "is" : "are"} Not for us. What had the same words, title or advice again was left out`}.</p>
      {nothing && <p className="mt-2 text-pretty">None of the earlier points could be looked up, because this review looked at something else or the pages couldn’t be read.</p>}
      <div className="mt-4 grid gap-x-8 gap-y-5 @min-[820px]/page:grid-cols-2">{groups.filter(([, all]) => all.length).map(([kind, all]) => <div key={kind}><h3 className="flex items-center gap-2 font-medium"><Icon name={LOOK[kind].icon} size={13} className={LOOK[kind].tone} />{LOOK[kind].name}<span className="font-normal tabular-nums text-fg-2">{all.length}</span></h3>
        <ul className="mt-1.5 flex flex-col gap-1.5 pl-[21px]">{all.map((x) => <li key={x.key}>{x.ref ? <button type="button" className={cx(textLink, "min-h-6 text-left text-pretty")} onClick={() => { const { critic, n } = at(x.ref!); show(critic, n); }}>{x.title}</button> : <span className="text-pretty">{x.title}</span>}{(x.quote || x.says) && <span className="block text-pretty text-meta text-fg-2">{x.quote && <bdi>“{x.quote}”</bdi>}{x.quote && x.says && " "}{x.says}</span>}</li>)}</ul></div>)}</div>
    </section>
  );
}
