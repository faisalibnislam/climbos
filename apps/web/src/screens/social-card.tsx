// What people did in the feed, on the article, on the profile or through the screens, at the top of the overview. Counted from the pages they stood on.
import { bannerNames, bannerSummary, didNothing, feedNotes, feedSummary, judged, leftNote, nobodyMeans, screensNote, nobodyActed, profileSummary, screensMissing, screensSummary, type Persona, type Run } from "@climbos/engine";
import { plural } from "@/lib/format";
import { cx } from "@/ui/kit";
import { Badge } from "./visitors";

type Count = [name: string, n: number];
/** The numbers that matter most, each with who it is out of. */
function Tiles({ all, of }: { all: Count[]; of: number }) {
  return (
    <dl className={cx("grid grid-cols-2 gap-3", all.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-4")}>
      {all.map(([label, n]) => (
        <div key={label} className="flex min-w-0 flex-col gap-1.5 rounded-card border border-line-2 p-4">
          <dt className="text-meta text-fg-2">{label}</dt>
          <dd className="mt-auto text-figure tabular-nums">{n}<span className="text-meta text-fg-2"> of {of}</span></dd>
        </div>
      ))}
    </dl>
  );
}
/** Smaller rows: a name and what is said of it. */
export function Lines({ all }: { all: [name: string, says: string][] }) {
  return (
    <dl className="divide-y divide-line-2 rounded-card border border-line-2 px-4">
      {all.map(([name, says], i) => <div key={i} className="flex items-baseline justify-between gap-4 py-2"><dt className="min-w-0 [overflow-wrap:anywhere]">{name}</dt><dd className="shrink-0 text-right text-fg-2 tabular-nums">{says}</dd></div>)}
    </dl>
  );
}
export const outOf = (all: Count[], of: number) => all.map(([name, n]): [string, string] => [name, `${n} of ${of}`]);
export const Note = ({ children }: { children: React.ReactNode }) => <p className="text-meta text-fg-2">{children}</p>;
export function Frame({ title, note, children }: { title: string; note: string; children: React.ReactNode }) {
  return <section className="mt-10 flex min-w-0 flex-col gap-3"><div><h2 className="text-section-title">{title}</h2><Note>{note}</Note></div>{children}</section>;
}
function Wrote({ all }: { all: { persona: Persona; text: string }[] }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-semibold">What they wrote</h3>
      <ul className="flex flex-col gap-3 rounded-card border border-line-2 p-4">
        {all.map(({ persona, text }) => <li key={persona.id} className="flex items-start gap-3"><Badge person={persona} size={28} /><div className="min-w-0"><p className="[overflow-wrap:anywhere]"><bdi>“{text}”</bdi></p><Note>{persona.name}</Note></div></li>)}
      </ul>
    </div>
  );
}

/** One card, by the scene the test was met in. The hero above says what simulated people can't tell. Nothing for other tests, and for a prototype played from its link. */
export function SocialCard({ run }: { run: Run }) {
  const feed = feedSummary(run), article = bannerSummary(run), profile = profileSummary(run), screens = screensSummary(run);
  if (feed?.viewers) {
    const of = feed.viewers, nobody = nobodyActed(feed);
    return (
      <Frame title="In the feed" note={`Shown to ${plural(of, "viewer")}, among made-up posts. One person can be in several rows.`}>
        {nobody && <p><span className="font-semibold">{nobody}</span>{nobodyMeans(run) && ` ${nobodyMeans(run)}`}</p>}
        <Tiles of={of} all={[["Did something with it", feed.stopped], ["Liked, commented or shared", feed.engaged], ["Tapped through", feed.clicked], ...(feed.video ? [["Watched past 3 seconds", feed.watched] as Count] : [])]} />
        <Lines all={outOf([["Noticed it", judged(run).length], ["Did nothing with it", didNothing(run)], ["Read the whole text", feed.more], ...(feed.video ? [["Turned the sound on", feed.sound] as Count] : []), ["Liked it", feed.liked], ["Commented", feed.commented], ["Shared it", feed.shared], ["Hid it", feed.hid]], of)} />
        {feed.comments.length > 0 && <Wrote all={feed.comments} />}
        {feedNotes(run).map((n) => <Note key={n}>{n}</Note>)}
      </Frame>
    );
  }
  if (article?.readers) {
    const of = article.readers, names = bannerNames(article), left = leftNote(run);
    return (
      <Frame title="On the article" note={`Shown to ${plural(of, "reader")}, beside made-up ads. Each size is counted out of the readers who could see it.`}>
        <Lines all={[...outOf([["Clicked a banner", article.clicked], ["Clicked something else", article.others], ["Noticed the ad", judged(run).length]], of), ...article.sizes.map((s, i): [string, string] => [names[i]!, s.shown ? `${s.clicked} of ${s.shown} who could see it` : "Not shown"])]} />
        {left && <Note>{left}</Note>}
      </Frame>
    );
  }
  if (profile?.visitors) {
    const of = profile.visitors;
    return (
      <Frame title="On the profile" note={`Shown to ${plural(of, "visitor")}. One person can be in several rows.`}>
        <Tiles of={of} all={[["Followed", profile.followed], ["Opened the link", profile.linked], ["Opened a post", profile.opened], ["Opened a message", profile.messaged]]} />
        <Lines all={outOf([["Read the whole description", profile.more], ["Did none of these", profile.nothing]], of)} />
      </Frame>
    );
  }
  if (screens?.visitors) {
    const of = screens.visitors, lost = new Set(screensMissing(run).map((m) => m.n)), missing = screensNote(run);
    return (
      <Frame title="Through the screens" note={`Shown to ${plural(of, "visitor")}, one screen after another.`}>
        <Lines all={[["Reached the last screen", `${screens.finished} of ${of}`], ...screens.screens.map((s): [string, string] => [`Screen ${s.n}`, lost.has(s.n) ? `Couldn’t be shown, ${s.leftHere} left here` : `${s.saw} of ${of} saw it, ${s.leftHere} left here`])]} />
        {missing && <Note>{missing}</Note>}
      </Frame>
    );
  }
  return null;
}
