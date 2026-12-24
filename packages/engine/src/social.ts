// What people did in the feed, on the article, on the profile and through the screens, read from the pages they stood on. No extra question is asked of them.
import { actedOnIt, adShown, judged, neverReached } from "./ad.ts";
import { stoodInNote } from "./adCodes.ts";
import { block, escapeHtml as e, mark, plural, portrait, type FaceSource } from "./figures.ts";
import { scenePath, stepBefore, underPath } from "./inbox.ts";
import { hiddenAs, kindOf, type Kind } from "./kinds/index.ts";
import { BOARD, readDoc } from "./doc.ts";
import { isVideo, ARTICLE, BANNER_SIZES, bannersShown, cutText, FEED, isPicture, missingScreen, MOST_SCREENS, PROFILE, readBanner, readPost, SCREENS } from "./post.ts";
import { completed, madeSince, type Persona, type Run, type Setup, type Visit } from "./types.ts";

/** The scene a test is met in. Undefined for the other kinds, and for a prototype played on the open web. */
function sceneOf(setup: Setup): Kind["scene"] {
  const kind = kindOf(setup);
  return setup.subject && !kind.live?.(setup.subject) ? kind.scene : undefined;
}
const pathsOf = (v: Visit) => v.steps.map((s) => scenePath(s.url));
/** The number at the end of a path such as /post/3, or null for any other path. */
const numberAt = (path: string, page: string) => (path.startsWith(page) && /^[1-9]\d*$/.test(path.slice(page.length)) ? Number(path.slice(page.length)) : null);
const numbersAt = (paths: string[], page: string) => [...new Set(paths.flatMap((p) => numberAt(p, page) ?? []))];

/** How many made-up posts someone tapped: anything done to one is under its own path, and it counts once. */
const postsAt = (paths: string[]) => new Set(paths.flatMap((p) => /^\/post\/([1-9]\d*)(?:\/|$)/.exec(p)?.[1] ?? [])).size;

/** `stopped` is having done something with it: reading a whole post without a tap leaves no trace, so a report never says who scrolled past. `stoppedAt` is the first step on a page that led to. Hiding it doesn't count. */
export type FeedActs = { stopped: boolean; stoppedAt: number | null; more: boolean; watched: boolean; sound: boolean; slides: number; liked: boolean; commented: boolean; comment: string | null; shared: boolean; hid: boolean; profile: boolean; clicked: boolean; others: number };
const MOST_COMMENT = 280;
/** What a person typed, on one line and without characters nobody sees. */
const typed = (text: string) => cutText(text.replace(/\s+/g, " ").replace(/\p{Cc}/gu, "").trim(), MOST_COMMENT);

export function feedActs(v: Visit): FeedActs {
  const paths = pathsOf(v), on = (page: string) => paths.includes(page), sound = on(FEED.sound);
  // Opening the comment box is stopping too, posted or not.
  const at = paths.findIndex((p) => underPath(p, FEED.go) || underPath(p, FEED.comment) || p.startsWith(FEED.slide) || ([FEED.more, FEED.watch, FEED.sound, FEED.like, FEED.share, FEED.profile] as string[]).includes(p));
  const comment = v.steps.flatMap((s, i) => (paths[i] === FEED.comment && s.act.action === "type" && typed(s.act.text)) || []).at(-1) ?? null;
  return {
    stopped: at >= 0, stoppedAt: at < 0 ? null : at, more: on(FEED.more), watched: sound || on(FEED.watch), sound, slides: numbersAt(paths, FEED.slide).length, liked: on(FEED.like),
    commented: on(FEED.sent) || v.steps.some((s, i) => paths[i] === FEED.comment && s.stoppedAt != null), comment,
    shared: on(FEED.share), hid: on(FEED.hide), profile: on(FEED.profile), clicked: paths.some((p) => underPath(p, FEED.go)), others: postsAt(paths),
  };
}
const engaged = (a: FeedActs) => a.liked || a.commented || a.shared;

export type FeedSummary = { viewers: number; stopped: number; more: number; watched: number; sound: number; liked: number; commented: number; shared: number; engaged: number; clicked: number; hid: number; video: boolean; comments: { persona: Persona; text: string }[] };
/** How many of the finished viewers did each thing. Null when this kind of test has no feed. */
export function feedSummary(run: Run): FeedSummary | null {
  if (sceneOf(run.setup) !== "feed") return null;
  const done = completed(run).map((v) => ({ persona: v.persona, acts: feedActs(v) })), n = (f: (a: FeedActs) => boolean) => done.filter((d) => f(d.acts)).length;
  return {
    viewers: done.length, stopped: n((a) => a.stopped), more: n((a) => a.more), watched: n((a) => a.watched), sound: n((a) => a.sound), liked: n((a) => a.liked), commented: n((a) => a.commented), shared: n((a) => a.shared),
    engaged: n(engaged), clicked: n((a) => a.clicked), hid: n((a) => a.hid), video: readPost(run.setup.subject!).video !== null,
    comments: done.flatMap(({ persona, acts }) => (acts.commented && acts.comment ? [{ persona, text: acts.comment }] : [])),
  };
}

/** How many finished people left before what was tested was ever on their screen. Null where nobody can, and when that wasn't looked at for everyone. */
export function leftBefore(run: Run): number | null {
  const done = completed(run);
  const { scene } = kindOf(run.setup);
  return (scene !== "feed" && scene !== "article" && scene !== "board" && scene !== "shelf") || done.some((v) => v.onScreen === undefined && !actedOnIt(v)) ? null : done.filter(neverReached).length;
}
/** The same as a sentence. Null when nobody did, or it isn't known. */
export function leftNote(run: Run): string | null {
  const before = leftBefore(run);
  return before ? `${before} of ${plural(completed(run).length, kindOf(run.setup).reader)} left before reaching it.` : null;
}
/** What to know when reading a feed's numbers: who left before reaching the post. Before engine 4 it also said that a real picture stood out among drawn posts: the others have photographs of their own since December 22, 2026. */
export function feedNotes(run: Run): string[] {
  const feed = feedSummary(run), before = leftNote(run), stood = stoodInNote(run);
  if (!feed) return [];
  const post = readPost(run.setup.subject!), stoodOut = !madeSince(run, 4) && (post.style === "photo" || post.style === "video") && (post.video !== null || post.pictures.length > 0);
  return [
    ...(before ? [before] : []),
    ...(stoodOut ? ["Yours was the only real picture or video in this feed, so more people may have noticed it here than in a real one."] : []),
    ...(stood ? [stood] : []),
  ];
}
/** How many viewers neither did anything with the post nor hid it. */
export const didNothing = (run: Run) => completed(run).map(feedActs).filter((a) => !a.stopped && !a.hid).length;
/** What each banner's row is called. Two banners of one size are told apart by their order. */
export function bannerNames(article: NonNullable<ReturnType<typeof bannerSummary>>): string[] {
  const names = article.sizes.map((s) => (s.slot ? `${s.name}, ${s.slot.replace("x", " × ")}` : s.name)), seen = new Map<string, number>();
  return names.map((name) => { const n = (seen.get(name) ?? 0) + 1; seen.set(name, n); return names.filter((x) => x === name).length > 1 ? `${name} (${n})` : name; });
}
/** Which screens of a design couldn't be shown, and what to do about it. Null when all could. */
export function screensNote(run: Run): string | null {
  const missing = screensMissing(run), one = missing.length === 1, list = missing.map((m) => (m.name ? `${m.n} (${m.name})` : `${m.n}`)).join(", ");
  return missing.length ? `${one ? "This screen" : "These screens"} couldn’t be shown, so nobody saw ${one ? "it" : "them"}: ${list}. Upload ${one ? "it" : "them"} again as PNG or JPEG.` : null;
}
/** Said when nobody did anything with the post. Null when someone did. */
export const nobodyActed = (feed: FeedSummary) => (feed.stopped ? null : feed.hid ? "Nobody did anything with it except hide it." : "Nobody tapped, liked or opened it.");

/** Whether that nobody did anything says something about the post. It doesn't when nobody reached it. */
export const isFinding = (run: Run) => { const n = completed(run).length; return n > 0 && leftBefore(run) !== n; };
/** What it means that nobody did anything with an ad or a post. Null when nobody reached it, so there is nothing to read. With so few people it says nothing against it; reports from before engine 4 called it the finding. */
export function nobodyMeans(run: Run): string | null {
  if (!isFinding(run)) return null;
  const n = completed(run).length, it = hiddenAs(kindOf(run.setup)) ?? "post";
  return madeSince(run, 4) ? `With ${n === 1 ? "1 person" : `${n} people`}, that is normal even for a good ${it}. Read their reason${n === 1 ? "" : "s"} for passing.` : "That is the finding.";
}

export type FeedVersus = { sides: { stopped: number; engaged: number; clicked: number }[]; people: { persona: Persona; stopped: boolean[] }[]; dropped: number; /** How many of those finished every side but left one before reaching it. */ gone: number };
/** Sides compared on the same people. Anyone who didn't finish every side, or left one before the post was on their screen, says nothing about which is better: they are left out, and counted. */
export function feedVersus(runs: Run[]): FeedVersus | null {
  if (runs.length < 2 || runs.some((r) => sceneOf(r.setup) !== "feed")) return null;
  const finished = runs.map((r) => new Map(completed(r).map((v) => [v.persona.id, feedActs(v)]))), everyone = new Map(runs.flatMap((r) => r.visits.map((v) => [v.persona.id, v.persona] as const)));
  const all = [...everyone.keys()].filter((id) => finished.every((m) => m.has(id)));
  const early = new Set(runs.flatMap((r) => completed(r).filter(neverReached).map((v) => v.persona.id))), keep = all.filter((id) => !early.has(id));
  return {
    sides: finished.map((m) => { const acts = keep.map((id) => m.get(id)!); return { stopped: acts.filter((a) => a.stopped).length, engaged: acts.filter(engaged).length, clicked: acts.filter((a) => a.clicked).length }; }),
    people: keep.map((id) => ({ persona: everyone.get(id)!, stopped: finished.map((m) => m.get(id)!.stopped) })),
    dropped: everyone.size - keep.length, gone: all.length - keep.length,
  };
}

/** The numbers of the banners under test that someone clicked, in the order they did, and how many of the made-up ads and the article's own links. */
export function bannerActs(v: Visit): { clicked: number[]; others: number } {
  const paths = pathsOf(v);
  return { clicked: numbersAt(paths, ARTICLE.go), others: numbersAt(paths, ARTICLE.other).length + numbersAt(paths, ARTICLE.more).length };
}
/** Every banner under test with its number, which is its place among the subject's files. */
function bannersOf(setup: Setup): { n: number; name: string; slot: string | null }[] {
  const subject = setup.subject!, numbers = subject.files.flatMap((f, i) => (isPicture(f.mime) ? [i + 1] : []));
  return readBanner(subject).banners.map((b, i) => ({ n: numbers[i]!, name: (b.slot && BANNER_SIZES[b.slot]) || (b.size ? b.size.join("x") : b.file.name), slot: b.slot }));
}
/** The numbers of the banners this reader could see: the ones on the page drawn for them, by the same turn the runner gives them. Clicking one is proof it was there. */
function bannersSeen(setup: Setup, v: Visit): number[] {
  if (neverReached(v)) return [];
  return bannersOn(setup, v);
}
/** The same, wherever on the page they stood. */
function bannersOn(setup: Setup, v: Visit): number[] {
  const turn = kindOf(setup).rotates ? adShown(setup, v.persona.id, v.device).turn : 0;
  return [...new Set([...bannersShown(setup.subject!, v.device, turn), ...bannerActs(v).clicked])];
}
/** `others` is how many readers clicked something else, and `shown` how many could see that banner: not every size fits every page. */
export type BannerSummary = { readers: number; clicked: number; others: number; sizes: { name: string; slot: string | null; clicked: number; shown: number }[] };
export function bannerSummary(run: Run): BannerSummary | null {
  if (sceneOf(run.setup) !== "article") return null;
  const acts = completed(run).map((v) => ({ ...bannerActs(v), seen: bannersSeen(run.setup, v) }));
  return { readers: acts.length, clicked: acts.filter((a) => a.clicked.length).length, others: acts.filter((a) => a.others).length, sizes: bannersOf(run.setup).map(({ n, name, slot }) => ({ name, slot, clicked: acts.filter((a) => a.clicked.includes(n)).length, shown: acts.filter((a) => a.seen.includes(n)).length })) };
}

/** How many clicked a banner under test on each side, of the people who finished every side and reached one on each. `gone` is how many finished them all and left one before that. */
export function bannerVersus(runs: Run[]): { clicked: number[]; people: number; gone: number } | null {
  if (runs.length < 2 || runs.some((r) => sceneOf(r.setup) !== "article")) return null;
  const finished = runs.map((r) => new Map(completed(r).map((v) => [v.persona.id, bannerActs(v).clicked.length > 0]))), all = [...finished[0]!.keys()].filter((id) => finished.every((m) => m.has(id)));
  const early = new Set(runs.flatMap((r) => completed(r).filter(neverReached).map((v) => v.persona.id))), keep = all.filter((id) => !early.has(id));
  return { clicked: finished.map((m) => keep.filter((id) => m.get(id)).length), people: keep.length, gone: all.length - keep.length };
}

/**
 * Who counts when versions of an ad, a post or banners are compared, and which of them did what decides it, by person: whoever finished and, in a
 * feed or an article, had it on their screen. The decision is a like, comment or share for a post, and a click for an ad or a banner. Null for every other kind.
 */
export function whoDecided(run: Run): { counted: string[]; did: string[] } | null {
  const scene = sceneOf(run.setup), post = run.setup.subject?.type === "socialPost", done = completed(run);
  if (scene !== "feed" && scene !== "article" && scene !== "board") return null;
  const early = new Set(done.filter(neverReached).map((v) => v.persona.id)), people = [...new Map(done.map((v) => [v.persona.id, v])).values()].filter((v) => !early.has(v.persona.id));
  const act = (v: Visit) => (scene === "board" ? pathsOf(v).some((p) => underPath(p, BOARD.own)) : scene === "article" ? bannerActs(v).clicked.length > 0 : post ? engaged(feedActs(v)) : feedActs(v).clicked);
  return { counted: people.map((v) => v.persona.id), did: people.filter(act).map((v) => v.persona.id) };
}

export type ProfileActs = { more: boolean; linked: boolean; followed: boolean; messaged: boolean; posts: number };
export function profileActs(v: Visit): ProfileActs {
  const paths = pathsOf(v), on = (page: string) => paths.includes(page);
  return { more: on(PROFILE.more), linked: on(PROFILE.link), followed: on(PROFILE.follow), messaged: on(PROFILE.message), posts: numbersAt(paths, PROFILE.post).length };
}
export type ProfileSummary = { visitors: number; followed: number; linked: number; messaged: number; opened: number; more: number; nothing: number };
export function profileSummary(run: Run): ProfileSummary | null {
  if (sceneOf(run.setup) !== "profile") return null;
  const acts = completed(run).map(profileActs), n = (f: (a: ProfileActs) => boolean) => acts.filter(f).length;
  return { visitors: acts.length, followed: n((a) => a.followed), linked: n((a) => a.linked), messaged: n((a) => a.messaged), opened: n((a) => a.posts > 0), more: n((a) => a.more), nothing: n((a) => !a.followed && !a.linked && !a.messaged && !a.posts && !a.more) };
}

/** The screen each step was on, in order. The page after the last screen isn't one. */
const screensOf = (v: Visit) => pathsOf(v).flatMap((p) => { const n = p === SCREENS.first ? 1 : numberAt(p, SCREENS.screen); return n && n <= MOST_SCREENS ? [n] : []; });
export type ScreenActs = { reached: number; finished: boolean; dead: number };
export const screenActs = (v: Visit): ScreenActs => ({ reached: Math.max(1, ...screensOf(v)), finished: pathsOf(v).includes(SCREENS.end), dead: v.steps.filter((s) => s.act.action === "click" && s.nothingHappened).length });
export type ScreensSummary = { visitors: number; finished: number; screens: { n: number; saw: number; leftHere: number }[] };
/** The screens someone came to that couldn't be shown: their pages say so in their title. */
const missedBy = (v: Visit) => { const paths = pathsOf(v); return [...new Set(v.steps.flatMap((s, i) => { const n = paths[i] === SCREENS.first ? 1 : numberAt(paths[i]!, SCREENS.screen); return n && s.pageTitle === missingScreen(n) ? [n] : []; }))]; };
/**
 * The uploaded screens that couldn't be shown to anyone who came to them, for the report to name. `name` is the file, or null after a PDF, whose pages make the numbers part ways.
 * One that nobody came to isn't known from a run, and isn't here.
 */
export function screensMissing(run: Run): { n: number; name: string | null }[] {
  if (sceneOf(run.setup) !== "screens") return [];
  const files = run.setup.subject!.files;
  return [...new Set(run.visits.flatMap(missedBy))].sort((a, b) => a - b).map((n) => ({ n, name: files.slice(0, n).every((f) => isPicture(f.mime)) ? files[n - 1]?.name ?? null : null }));
}
/** One row per screen, up to the furthest anyone reached. Someone who got to the end left on no screen. */
export function screensSummary(run: Run): ScreensSummary | null {
  if (sceneOf(run.setup) !== "screens") return null;
  const done = completed(run).map((v) => ({ ...screenActs(v), last: screensOf(v).at(-1) ?? 1 })), most = Math.max(0, ...done.map((d) => d.reached));
  return { visitors: done.length, finished: done.filter((d) => d.finished).length, screens: Array.from({ length: most }, (_, i) => ({ n: i + 1, saw: done.filter((d) => d.reached > i).length, leftHere: done.filter((d) => !d.finished && d.last === i + 1).length })) };
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** What one person did, in a line for the analyst. Only what happened is said. Null for a kind without a scene of its own. */
export function didLine(setup: Setup, v: Visit): string | null {
  const scene = sceneOf(setup), said = (parts: (string | false)[], none: string) => parts.filter(Boolean).join(", ") || none;
  if (scene === "feed") {
    const a = feedActs(v), paths = pathsOf(v);
    // The step named is the one where they acted, which is before the page it led to.
    const did = said([
      a.stopped && `first tapped it at step ${stepBefore(v, a.stoppedAt!)}`, a.more && "read the whole text", a.slides > 0 && `looked at ${count(a.slides, "other picture")}`, a.watched && "watched past 3 seconds", a.sound && "turned the sound on", a.liked && "liked it",
      a.commented ? (a.comment ? `wrote “${a.comment}”` : "commented") : paths.includes(FEED.comment) && "started a comment and didn't post it",
      a.shared && "shared it", a.profile && "opened the account's profile", a.clicked && `tapped through at step ${stepBefore(v, paths.findIndex((p) => underPath(p, FEED.go)))}`, a.hid && "hid it",
    ], neverReached(v) ? "left before the post was on their screen" : "did nothing with it");
    return `  in the feed: ${did}${a.others ? `, tapped ${count(a.others, "other post")}` : ""}`;
  }
  if (scene === "article") {
    const all = bannersOf(setup), a = bannerActs(v);
    return `  on the article: ${said(a.clicked.map((n) => { const slot = all.find((b) => b.n === n)?.slot; return slot ? `clicked the ${slot} banner` : `clicked banner ${n}`; }), !bannersOn(setup, v).length ? "was shown no banner" : neverReached(v) ? "left before the banner was on their screen" : "clicked no banner")}${a.others ? `, clicked ${a.others === 1 ? "1 other link or ad" : `${a.others} other links or ads`}` : ""}`;
  }
  if (scene === "profile") {
    const a = profileActs(v);
    return `  on the profile: ${said([a.followed && "followed", a.linked && "opened the link", a.messaged && "opened a message", a.posts > 0 && `opened ${count(a.posts, "post")}`, a.more && "read the whole description"], "only looked")}`;
  }
  if (scene === "screens") {
    const a = screenActs(v), missed = missedBy(v).sort((x, y) => x - y);
    return `  in the prototype: ${said([`reached screen ${a.reached}`, a.finished && "reached the end", missed.length > 0 && `came to screen${missed.length === 1 ? "" : "s"} ${missed.join(" and ")}, which couldn't be shown (a fault of the test, not of the design)`, a.dead > 0 && `${count(a.dead, "click")} did nothing`], "")}`;
  }
  return null;
}

/** The one act that matters most in each scene, as a report's plain fact. Null for a kind without a scene of its own. */
export function mainAct(run: Run): [string, string] | null {
  const feed = feedSummary(run), article = bannerSummary(run), profile = profileSummary(run), screens = screensSummary(run);
  if (feed) return [`${feed.clicked} of ${feed.viewers}`, "tapped through"];
  if (article) return [`${article.clicked} of ${article.readers}`, "clicked a banner"];
  if (profile) return [`${profile.followed} of ${profile.visitors}`, "followed"];
  return screens && [`${screens.finished} of ${screens.visitors}`, "reached the last screen"];
}

/** One action: its name, a mark per person, and how many of whom. */
const row = (name: string, n: number, of: number, says = `${n} of ${of}`) => `<div><span style="overflow-wrap:anywhere">${e(name)}</span><span class=rf-marks aria-hidden=true>${of <= 25 ? mark("good").repeat(n) + mark("mid").repeat(of - n) : `<i class="rf-bar rf-good" style="width:${Math.round((n / of) * 100)}%"></i>`}</span><b>${e(says)}</b></div>`;
const rows = (all: [name: string, n: number][], of: number) => `<div class=rf-units>${all.map(([name, n]) => row(name, n, of)).join("")}</div>`;
const note = (text?: string) => (text ? `<p class=rf-note>${e(text)}</p>` : "");
/** A row and a note of any figure drawn like these. */
export { row as figureRow, note as figureNote };
const SEVERAL = "One person can be in several rows.";

/** `heading` names a report's section, `title` the same rows as a figure of their own. */
type Part = { heading: string; title: string; note: string; body: string };
function part(run: Run, from?: FaceSource): Part | null {
  if (!completed(run).length) return null;
  const feed = feedSummary(run), article = bannerSummary(run), profile = profileSummary(run), screens = screensSummary(run);
  if (feed) {
    const of = feed.viewers, none = nobodyActed(feed);
    const table = rows([
      ["Noticed it", judged(run).length], ["Did something with it", feed.stopped], ["Did nothing with it", didNothing(run)], ["Liked, commented or shared", feed.engaged], ["Read the whole text", feed.more], ...(feed.video ? [["Watched past 3 seconds", feed.watched], ["Turned the sound on", feed.sound]] as [string, number][] : []),
      ["Liked it", feed.liked], ["Commented", feed.commented], ["Shared it", feed.shared], ["Tapped through", feed.clicked], ["Hid it", feed.hid],
    ], of);
    const wrote = feed.comments.map((c) => `<blockquote><bdi>“${e(c.text)}”</bdi> <span class="rf-who muted">${portrait(c.persona, from, "rf-small-face")}<span>${e(c.persona.name)}</span></span></blockquote>`).join("");
    return { heading: "In the feed", title: "What viewers did in the feed", note: `Shown to ${plural(of, "viewer")}, among made-up posts. ${SEVERAL}`, body: `${none ? `<p><b>${none}</b>${nobodyMeans(run) ? ` ${nobodyMeans(run)}` : ""}</p>` : ""}${table}${wrote && `<h3>What they wrote</h3>${wrote}`}${feedNotes(run).map(note).join("")}` };
  }
  if (article) {
    const named = bannerNames(article);
    return { heading: "On the article", title: "What readers did on the article", note: `Shown to ${plural(article.readers, "reader")}, beside made-up ads. Not every size fits every page, so each is counted out of the readers who could see it.`, body: `<div class=rf-units>${row("Clicked a banner", article.clicked, article.readers)}${row("Clicked something else", article.others, article.readers)}${row("Noticed the ad", judged(run).length, article.readers)}${article.sizes.map((s, i) => row(named[i]!, s.clicked, s.shown, s.shown ? `${s.clicked} of ${s.shown} who could see it` : "Not shown")).join("")}</div>${note(leftNote(run) ?? "")}` };
  }
  if (profile) return {
    heading: "On the profile", title: "What visitors did on the profile", note: `Shown to ${plural(profile.visitors, "visitor")}. ${SEVERAL}`,
    body: `${rows([["Followed", profile.followed], ["Opened the link", profile.linked], ["Opened a post", profile.opened], ["Opened a message", profile.messaged], ["Read the whole description", profile.more], ["Did none of these", profile.nothing]], profile.visitors)}`,
  };
  if (screens) {
    const of = screens.visitors, lost = new Set(screensMissing(run).map((m) => m.n));
    return { heading: "Through the screens", title: "How far visitors got", note: `Shown to ${plural(of, "visitor")}, one screen after another.`, body: `<div class=rf-units>${screens.screens.map((s) => (lost.has(s.n) ? row(`Screen ${s.n}`, 0, 0, `Couldn’t be shown, ${s.leftHere} left here`) : row(`Screen ${s.n}`, s.saw, of, `${s.saw} of ${of} saw it, ${s.leftHere} left here`))).join("")}${row("Reached the last screen", screens.finished, of)}</div>${note(screensNote(run) ?? "")}` };
  }
  return null;
}
/** What people did, one row per action, for a report's own section. The report's top says what it can't tell. Null without a scene of its own or anyone who finished. */
export function socialPart(run: Run, from?: FaceSource): { heading: string; note: string; body: string } | null {
  const p = part(run, from);
  return p && { heading: p.heading, note: p.note, body: p.body };
}
/** The same rows as a figure of their own, ending with what it can't tell. */
export function socialFigures(run: Run, from?: FaceSource): string {
  const p = part(run, from);
  return p ? block(p.title, p.note, p.body + note(kindOf(run.setup).caveat)) : "";
}

/** The sides side by side, on the people who finished every one. */
export function feedVersusFigures(runs: Run[], names: string[], from?: FaceSource): string {
  const v = feedVersus(runs);
  if (!v) return "";
  const n = v.people.length, title = "What viewers did in the feed", caveat = note(kindOf(runs[0]!.setup).caveat);
  if (!n) return block(title, v.gone ? "Nobody reached it on every side, so there is nothing to compare." : "Nobody finished every side, so there is nothing to compare.", caveat);
  const heads = `<tr><th></th>${names.map((x) => `<th>${e(x)}</th>`).join("")}</tr>`;
  const same = new Set(v.people.map((p) => p.persona.id)), noticed = `<tr><th>Noticed it</th>${runs.map((r) => `<td><b>${judged(r).filter((x) => same.has(x.persona.id)).length}</b> of ${n}</td>`).join("")}</tr>`;
  const sums = noticed + ([["Did something with it", "stopped"], ["Liked, commented or shared", "engaged"], ["Tapped through", "clicked"]] as const).map(([name, key]) => `<tr><th>${name}</th>${v.sides.map((s) => `<td><b>${s[key]}</b> of ${n}</td>`).join("")}</tr>`).join("");
  // A mark under each side the person did something with.
  const people = v.people.map((p) => `<tr><th><span class=rf-who>${portrait(p.persona, from, "rf-small-face")}<span>${e(p.persona.name)}</span></span></th>${p.stopped.map((s) => `<td>${s ? `${mark("good")}<span class=rf-sr>Did something</span>` : "<span class=rf-sr>Did nothing</span>"}</td>`).join("")}</tr>`).join("");
  return block(title, v.dropped ? `${plural(v.dropped, "viewer")} left out, because they didn’t finish every side${v.gone ? " or left before reaching it" : ""}.` : "The same viewers saw every side.", `<div class=rf-wide><table class="rf-table rf-many">${heads}${sums}${people}</table></div>${caveat}`);
}

/** How the test was done, for the end of its report. Null for a kind without a scene of its own. `maker` is who the report says made it. */
export function howPlayed(run: Run, maker: string): string | null {
  const subject = run.setup.subject, kind = kindOf(run.setup), engine = "ran in Safari’s engine";
  if (!subject || !kind.scene) return null;
  if (kind.live?.(subject)) return `The prototype ${engine}, opened from its share link. ${maker} stopped every final button, so nothing was bought, sent or signed up for.`;
  if (kind.scene === "feed") return `The feed and its other posts are made up, and it ${engine}. No real network was opened, and nothing was posted, liked or shared there.${readPost(subject).video ? " The video was shown as still pictures with its captions, not played. Viewers who turned the sound on read its words, where those were typed or could be written out." : ""}`;
  if (kind.scene === "article") return `The article and its other ads are made up, and it ${engine}. No real ad was clicked.`;
  if (kind.scene === "profile") return `The profile was redrawn from its words and pictures, and it ${engine}. No real account was opened, and nobody was followed or sent a message.`;
  if (kind.scene === "board") return `The job site and its other posts are made up, and it ${engine}. No real job site was opened, and nobody applied for anything.`;
  if (kind.type === "appListing") return `The app store and its other apps are made up, and it ${engine}. No real store was opened, and nothing was installed.`;
  if (kind.type === "youtube") return `The video app and its other videos are made up, and it ${engine}. No real video app was opened.${subject.files.some((f) => isVideo(f.mime)) ? " The video was shown as still pictures with its captions, not played. Viewers who turned the sound on read its words, where those were typed or could be written out." : ""}`;
  if (kind.type === "aiAnswer") return `Each buyer’s question was put to an AI assistant, and its answer was shown as plain text on a page that ${engine}. No link in it was opened.`;
  if (kind.type === "brandVoice") return `The pieces were shown as plain text, without their design, on a page that ${engine}. No link in them was opened.`;
  if (kind.type === "support") return `Each customer read one exchange as plain text, on a page that ${engine}. Nobody was written to.`;
  if (kind.scene === "slides" || kind.scene === "paper") {
    const { file, drawn } = readDoc(subject);
    return `The ${kind.noun} was shown ${drawn ? "as it was uploaded" : file ? "as its words and pictures, without its design" : "as its words"}, and it ${engine}. No link in it was opened.`;
  }
  return `The screens ${engine}, one after another, and a click anywhere on a screen went to the next one.`;
}
/** What the checks of a kind with a scene looked at. */
export function checkedWhat(run: Run): string | null {
  const subject = run.setup.subject, kind = kindOf(run.setup);
  if (!subject || !kind.scene) return null;
  if (kind.scene === "feed") return `the ${kind.noun}’s words${subject.files.length ? ` and ${readPost(subject).video ? "video" : "pictures"}` : ""}`;
  if (kind.scene === "article") return "the banners’ sizes and files";
  if (kind.scene === "profile") return "the profile’s words, pictures and link";
  if (kind.scene === "board") return "the job post’s words";
  if (kind.type === "appListing") return "the listing’s words and pictures";
  if (kind.type === "youtube") return "the video’s title, picture and captions";
  if (kind.type === "aiAnswer") return "the assistant’s answers";
  if (kind.type === "brandVoice") return "the words of the pieces";
  if (kind.type === "support") return "the words of the replies";
  if (kind.scene === "slides" || kind.scene === "paper") return `the ${kind.noun}’s words and layout`;
  return kind.live?.(subject) ? "the share link" : "the screens and their sizes";
}
