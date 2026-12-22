// What a screen reader says of a page, and how someone who only hears it moves and acts. They get no picture and no positions.
// It is close to VoiceOver and NVDA but isn't either of them.
import { cutText } from "./post.ts";
import type { Act, text } from "./types.ts";
import type { Browser, Picture } from "./visitor.ts";

export type HeardItem = {
  n: number; ref: string | null; role: string; name: string; level?: number; state?: string; acts: boolean;
  /** What a list offers. Said only when they open it. */ options?: string[];
  /** The words of the heading a control has in it, when it says more than those. */ heading?: string;
  /** The rest of a long control: which kind it is. Pressing any part presses it. */ of?: string;
  /** The last item read, on a page that goes on. */ more?: boolean;
  /** Has the keyboard's focus; is where the address's # leads; is announced by itself when it changes; belongs to what is under test. None of these is ever said. */
  focused?: boolean; target?: boolean; live?: boolean; own?: boolean;
};
/** How many items are read at a time, how many a page can have, and how long one can be. */
export const HEARD_WINDOW = 40, MOST_HEARD = 2000, MOST_HEARD_NAME = 200;
/** How much of what was read out a step keeps. */
export const MOST_HEARD_KEPT = 1200;
const MOST_HEADINGS = 12, MOST_OPTIONS = 40, MOST_PARTS = 10;

const ACTS = new Set(["link", "button", "checkbox", "radio", "switch", "textbox", "searchbox", "combobox", "listbox", "option", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "treeitem", "slider", "spinbutton", /* Nothing says it is a control, but it takes a click. Screen readers say so. */ "clickable"]);
const FIELDS = new Set(["textbox", "searchbox", "spinbutton"]), LISTS = new Set(["combobox", "listbox"]), GAUGES = new Set(["progressbar", "meter"]);
/** Said even without a name. */
const PLACES = new Set(["banner", "navigation", "main", "complementary", "contentinfo", "search", "dialog", "alertdialog", "alert", "status", "table", "video", "audio"]);
/** Said only with a name. */
const NAMED = new Set(["region", "form", "group", "radiogroup", "toolbar", "menu", "menubar", "tablist", "tabpanel", "tree", "grid", "row", "iframe", "figure", "article", "math"]);
const WORDS: Record<string, string> = { img: "picture", radio: "radio button", textbox: "text field", searchbox: "search field", spinbutton: "number field", combobox: "drop-down list", listbox: "list", menuitem: "menu item", menuitemcheckbox: "menu item", menuitemradio: "menu item", treeitem: "tree item", tablist: "tabs", tabpanel: "tab panel", contentinfo: "footer", complementary: "side section", alertdialog: "dialog", iframe: "frame", radiogroup: "group", progressbar: "progress" };

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
const string = (s: string) => { const t = s.trim(); if (!t.startsWith('"')) return tidy(t); try { return tidy(String(JSON.parse(t))); } catch { return tidy(t.replace(/^"|"$/g, "")); } };
/** Long text in parts, cut between sentences where it can be, else between words. */
function parts(t: string): string[] {
  const out: string[] = [];
  let rest = t;
  while (rest.length > MOST_HEARD_NAME && out.length < MOST_HEARD) {
    const head = rest.slice(0, MOST_HEARD_NAME + 1), stop = Math.max(...[". ", "! ", "? "].map((e) => head.lastIndexOf(e))) + 1, space = head.lastIndexOf(" ");
    const part = stop > 60 ? rest.slice(0, stop) : space > 0 ? rest.slice(0, space) : cutText(rest, MOST_HEARD_NAME).replace(/…$/, "") || rest.slice(0, MOST_HEARD_NAME);
    out.push(part.trim());
    rest = rest.slice(part.length).trim();
  }
  return rest ? [...out, rest] : out;
}
const SAID: Record<string, (v: string | true) => string | null> = {
  checked: (v) => (v === "false" ? "not checked" : v === "mixed" ? "partly checked" : "checked"), selected: (v) => (v === "false" ? null : "selected"), pressed: (v) => (v === "false" ? "not pressed" : "pressed"),
  expanded: (v) => (v === "false" ? "collapsed" : "expanded"), current: (v) => (v === "false" ? null : v === "page" ? "current page" : v === true || v === "true" ? "current" : `current ${v}`),
  disabled: (v) => (v === "false" ? null : "unavailable"), required: (v) => (v === "false" ? null : "required"), readonly: (v) => (v === "false" ? null : "read only"), invalid: (v) => (v === "false" ? null : "invalid entry"),
  clickable: () => "clickable", size: (v) => `${v} item${v === "1" ? "" : "s"}`,
};
const LINE = /^(\s*)- (.*)$/, HEAD = /^([a-z][\w-]*)(?:\s+("(?:[^"\\]|\\.)*"))?((?:\s+\[[^\]]*\])*)\s*(?::\s*(.*))?$/i;

/** The items of a page in reading order, from an accessibility snapshot in Playwright's format: `- role "name" [level=2] [ref=e12]: text`, one to a line. Never throws. */
export function heardOf(snapshot: string): HeardItem[] {
  const items: HeardItem[] = [];
  /** Lines further in than this belong to something hidden. */
  let hidden = Infinity, list: { indent: number; item: HeardItem } | null = null;
  /** The last control or place, whose parts may follow it. */
  let owner: HeardItem | null = null;
  const add = (role: string, name: string, more: Partial<HeardItem>) => {
    const item: HeardItem = { n: items.length + 1, ref: null, role, name: cutText(name, MOST_HEARD_NAME), acts: ACTS.has(role), ...more };
    if (items.length < MOST_HEARD) items.push(item); else items.at(-1)!.more = true;
    return item;
  };
  for (const raw of snapshot.split("\n")) {
    const line = LINE.exec(raw);
    if (!line) continue;
    const indent = line[1]!.length;
    if (indent > hidden) continue;
    hidden = Infinity;
    if (list && indent <= list.indent) list = null;
    // YAML puts a whole key in single quotes when the name in it needs them.
    const body = line[2]!.replace(/^'((?:[^']|'')*)'/, (_, inner: string) => inner.replace(/''/g, "'"));
    if (body.startsWith("/description:") && items.length) { const about = cutText(string(body.slice(13)), MOST_HEARD_NAME), last = items.at(-1)!; if (about) last.state = [last.state, `described as “${about}”`].filter(Boolean).join(", "); continue; }
    if (body.startsWith("/heading:") && owner) { owner.heading = cutText(string(body.slice(9)), MOST_HEARD_NAME); continue; }
    if (body === "/cut" && items.length) items.at(-1)!.more = true;
    if (body.startsWith("/")) continue;
    const head = HEAD.exec(body);
    if (!head) continue;
    const role = head[1]!.toLowerCase(), marks = new Map<string, string | true>();
    for (const [, k, v] of (head[3] ?? "").matchAll(/\[([\w-]+)(?:=([^\]]*))?\]/g)) marks.set(k!, v ?? true);
    if (marks.has("aria-hidden")) { hidden = indent; continue; }
    const inside = string(head[4] ?? ""), given = head[2] ? string(head[2]) : "";
    if (role === "option" && list) { if ((list.item.options ??= []).length < MOST_OPTIONS && given) list.item.options.push(cutText(given, 80)); continue; }
    if (items.length >= MOST_HEARD) { items.at(-1)!.more = true; break; }
    const holds = FIELDS.has(role) || LISTS.has(role) || role === "slider" || GAUGES.has(role), name = given || (holds ? "" : inside), level = Number(marks.get("level")) || undefined;
    const state = [...[...marks].map(([k, v]) => (Object.hasOwn(SAID, k) ? SAID[k]!(v) : null)), GAUGES.has(role) && inside ? `at ${inside}` : null, holds && inside && !GAUGES.has(role) ? `${LISTS.has(role) ? "set to" : "holds"} “${cutText(inside, MOST_HEARD_NAME)}”` : null].filter(Boolean).join(", ");
    const more: Partial<HeardItem> = {
      ref: typeof marks.get("ref") === "string" ? (marks.get("ref") as string) : null, ...(level ? { level } : {}), ...(state ? { state } : {}),
      ...(marks.has("active") ? { focused: true } : {}), ...(marks.has("target") ? { target: true } : {}), ...(marks.has("live") ? { live: true } : {}), ...(marks.has("own") ? { own: true } : {}), ...(marks.has("clickable") ? { acts: true } : {}),
    };
    if (ACTS.has(role) || PLACES.has(role) || role === "img" || role === "heading" || (NAMED.has(role) && given) || (role === "list" && marks.has("size")) || (GAUGES.has(role) && (given || inside))) {
      const [first = "", ...rest] = parts(name), item = owner = add(role, first, more);
      for (const t of rest.slice(0, MOST_PARTS - 1)) add("text", t, { ref: more.ref, ...(item.acts ? { acts: true, of: role, state: `same ${WORDS[role] ?? role}${marks.has("disabled") ? ", unavailable" : ""}` } : {}) });
      if (LISTS.has(role)) list = { indent, item };
      // A place's own words come after it.
      if (!item.acts && !holds && given && inside && inside !== given && role !== "heading" && role !== "img") for (const t of parts(inside)) add("text", t, { ref: more.ref });
    } else for (const [n, t] of parts(inside).entries()) add("text", t, n ? { ref: more.ref, ...(more.acts ? { acts: true, state: "clickable" } : {}) } : more);
  }
  return items;
}

/** The end of what is read isn't the end of the page, and nobody may be told it is. */
const NO_FURTHER = "climbOS reads no further than this. The page goes on.";
/** An item as it is said, without its number. */
export const sayWhat = (i: HeardItem) => {
  const word = WORDS[i.role] ?? i.role, what = i.role === "text" ? "" : i.role === "heading" ? `heading${i.level ? ` level ${i.level}` : ""}` : `${word}${i.level && i.acts ? `, heading level ${i.level}` : ""}`;
  const name = i.name ? `${what ? `${what} ` : ""}“${i.name}”` : `${what}${i.role === "img" ? ", no description" : i.role === "heading" ? ", empty" : i.acts || GAUGES.has(i.role) ? ", no name" : ""}`;
  return `${name}${i.state ? `, ${i.state}` : ""}`;
};
const sayItem = (i: HeardItem) => `${i.n} ${sayWhat(i)}`;
/** What a step's kept words say about the page itself: what was read without a name, with the item before it, and whether the page goes on past what climbOS reads. */
export function heardGaps(heard: string): { nameless: { what: string; after: string }[]; more: boolean } {
  const lines = heard.split("\n"), nameless: { what: string; after: string }[] = [];
  for (const [n, line] of lines.entries()) {
    // Everything a page says itself is in quotes, so its words can't pass for one of these.
    const m = /^\d+ ([a-z][a-z -]*)(?:, heading level \d+)?, no (?:name|description)(?:,|$)/.exec(line);
    if (m) nameless.push({ what: m[1]!, after: /^\d+ (.*)$/.exec(lines[n - 1] ?? "")?.[1] ?? "" });
  }
  return { nameless, more: /”\. \d+ items? or more; you are hearing \d+ to \d+\.$/.test(lines[0] ?? "") };
}
/** What is read out from item `from` on (0 is the first), with the page's headings, which a screen reader can list. */
export function heardText(title: string, items: HeardItem[], from: number): string {
  const page = `Page: “${cutText(tidy(title), MOST_HEARD_NAME)}”.`;
  if (!items.length) return `${page} The screen reader finds nothing to read on this page.`;
  const now = items.slice(from, from + HEARD_WINDOW), all = items.filter((i) => i.name && (i.role === "heading" || i.level)), more = items.at(-1)!.more, next = all.findIndex((h) => h.n > from);
  const at = Math.max(0, Math.min(next < 0 ? all.length : next, all.length - MOST_HEADINGS)), headings = all.slice(at, at + MOST_HEADINGS);
  return [
    `${page} ${items.length} item${items.length === 1 ? "" : "s"}${more ? " or more" : ""}; you are hearing ${from + 1} to ${from + now.length}.`,
    ...(headings.length ? [`Headings: ${headings.map((h) => `${h.n} “${cutText(h.heading ?? h.name, 80)}”`).join(", ")}`] : []),
    ...now.map(sayItem),
    ...(more && from + now.length >= items.length ? [NO_FURTHER] : []),
  ].join("\n");
}

/** The act tool as someone who hears the page uses it: the same name, fields and choices, with numbers in place of positions. */
export const heardAct = (act: typeof text.act): typeof text.act => {
  const p = act.input_schema.properties;
  return { ...act, input_schema: { ...act.input_schema, properties: { ...p,
    action: { ...p.action, description: "click presses the item whose number is in count, or starts reading from it when it isn't a control. type types text into that item. choose picks the option named in text from that item. scroll_down reads on, scroll_up reads back. back: previous page. enter, escape: press that key. wait: give a loading page a moment. leave: stop and close it. hover and tab do nothing for you." },
    count: { ...p.count, description: "The number of the item to act on" }, issue: { ...p.issue, description: "What got in their way just now, or an empty string" },
    x: { ...p.x, description: "Not used. Put 0." }, y: { ...p.y, description: "Not used. Put 0." },
  } } };
};
/** What a study's brief says of seeing, in any kind's words, and what it says to someone who hears the page. The rest of the brief stays as it is. */
export const HEARD_STUDY: [RegExp, string][] = [
  [/^- You see a picture of.*$/m, "- You hear what the screen reader reads out, as a numbered list. Use the act tool once to say what you do next, then you hear the page again."],
  [/^- x and y are.*$/m, "- Put the number of the item you want in count. x and y are not used."],
  [/^- They see only what is on the screen now\./m, "- They know only what has been read out so far."],
  [/something on this screen that/, "something on this page that"],
  [/^- They glance\. /m, "- They skip ahead. "],
  [/They glance at the top/, "They hear the start"],
  [/^- Their eyes skip the places where ads usually sit, unless something there catches them\./m, "- They pass over what sounds like an ad, unless something in it catches them."],
  [/A picture or a first line has to earn the stop\./, "A first line has to earn the stop."],
  [/They read the name, the picture and the first line of the description, then glance at the latest posts\./, "They hear the name and the first line of the description, then skip through the latest posts."],
  [/^- They flip\. /m, "- They skip ahead. "],
  [/^- They scan icons and names\./m, "- They listen to the names."],
  [/they look at the first two pictures and the first lines of the description/, "they hear the first lines of the description"],
  [/They decide on the picture and the title together, in about a second each\./, "They decide on the title, in about a second each."],
  [/ A picture they can't read at a glance is skipped\./, ""],
  [/^- They scan /m, "- They listen for "],
  [/ You can’t pinch to zoom here\.(?: On a small screen, “Larger” opens a page bigger\.)?/, ""],
  [/ is only something to look at\./, " is only something to read."],
  [/They read the headline, the biggest numbers and whatever is in bold, and look at the pictures\./, "They hear the headline, then go from heading to heading."],
];
export const heardStudy = (study: string) => HEARD_STUDY.reduce((s, [was, now]) => s.replace(was, () => now), study);

/** What someone who was called away is told, without a screen in it. */
export const heardAway = "Your phone rang and you were away for a few minutes. You're back, on the page you left.";

/** What the keyboard reaches: in the card an item belongs to, one entry for each control, with the address of a link and "" for anything else; and the addresses of the page's links. */
export type Around = { inside: string[]; page: string[] };
const place = (u: string) => u.replace(/\/(?=$|[?#])/, "");
/** An address without a # that only leads down the same page. One that starts with #/ is a page of its own. */
const placeOnly = (u: string) => place(u.replace(/#(?![/!]).*$/, ""));
/**
 * Whether the keyboard has another way to what a press outside its reach did. "same": a link to where the press went, in the card
 * or elsewhere on the page. "unsure": the card has other controls, and nobody can tell whether one of them does it. "none": nothing.
 * `went` is null when the address stayed the same.
 */
export function otherWay(around: Around | undefined, went: string | null, from: string): "same" | "unsure" | "none" {
  if (!around) return "none";
  // Down the same page, only a link to that very part gets there. A link to the page itself doesn't.
  const down = went !== null && placeOnly(went) === placeOnly(from), as = down ? place : placeOnly;
  if (went !== null && [...around.inside, ...around.page].some((l) => l && as(l) === as(went))) return "same";
  return around.inside.length ? "unsure" : "none";
}

/** What came of an action. `reading` is moving through what is read, which can't fail and presses nothing. */
export type HeardDone = { note: string | null; reading?: boolean; /** The control that was pressed. */ pressed?: HeardItem; /** The keyboard couldn't get to it. A screen reader's click still did. */ unreached?: boolean; /** What the keyboard does get to near it. */ around?: Around; /** The screen once it had the focus. Its focus ring isn't something that happened. */ before?: Seen };
type Seen = { picture: Picture; y: number };
const GONE = "That item isn't there any more. Here is the page as it reads now.", UNREACHED = "The keyboard can't reach that item, so nothing was";
const TOGGLES = new Set(["checkbox", "radio", "switch"]);

/** One person's screen reader: the list they were last told, and where in it they are. */
export class Reader {
  items: HeardItem[] = [];
  /** What they were last told. */
  said = "";
  /** How many looks in a row found nothing to read. */
  empty = 0;
  private from = 0; private url: string | null = null; private focus: string | null = null; private acted: string | null = null;
  constructor(private b: Browser, /** The selector of what is under test, when people meet it among other things. */ private own?: string, /** The screen as it is now. */ private seen?: () => Promise<Seen>) {}

  /** Reads the page again. Says whether anything they can hear changed, and what was announced by itself. */
  async listen(page: { url: string; title: string }): Promise<{ changed: boolean; announced: string[] }> {
    let raw = await this.b.heard!(this.own);
    if (raw === null && !this.b.crashed) { await new Promise((r) => setTimeout(r, 1000)); raw = await this.b.heard!(this.own); }
    // Not a word about the page: this is ours, so the visit is one that failed, not one that found a fault.
    if (raw === null && !this.b.crashed) throw new Error("climbOS couldn’t read this page the way a screen reader does, so this visit stopped.");
    if (raw === null) return { changed: false, announced: [] };
    const items = heardOf(raw), before = this.items, bare = (u: string) => u.replace(/#.*$/, ""), fresh = this.url === null || bare(this.url) !== bare(page.url), jumped = !fresh && this.url !== page.url;
    const key = (all: HeardItem[]) => JSON.stringify(all.map((i) => [i.role, i.name, i.level, i.state])), focused = items.find((i) => i.focused), target = items.find((i) => i.target), first = (all: HeardItem[]) => (all[0]?.role === "dialog" || all[0]?.role === "alertdialog" ? all[0].ref ?? "" : null);
    const live = new Set(before.filter((i) => i.live).map((i) => i.name)), from = this.from;
    const moved = focused && focused.ref !== this.focus && focused.ref !== this.acted;
    if (fresh || (first(items) !== null && first(items) !== first(before))) this.from = 0;
    else if (jumped && target) this.from = target.n - 1;
    // The page moved the focus itself, and a screen reader goes with it.
    else if (moved) this.from = focused.n - 1;
    if (this.from >= items.length) this.from = 0;
    this.items = items; this.url = page.url; this.focus = focused?.ref ?? null;
    this.empty = items.length ? 0 : this.empty + 1;
    this.said = heardText(page.title, items, this.from);
    return { changed: fresh || key(items) !== key(before) || this.from !== from, announced: fresh ? [] : items.filter((i) => i.live && i.name && i.role === "text" && !live.has(i.name)).map((i) => i.name).slice(0, 3) };
  }
  /** Whether what is under test is among what they are being read now. */
  get meets() { return this.items.slice(this.from, this.from + HEARD_WINDOW).some((i) => i.own); }

  private async read(from: number): Promise<HeardDone> {
    this.from = from;
    const ref = this.items[from]?.ref;
    // A screen reader brings what it reads on screen, so pages that load more as you go do, and the replay shows the place.
    if (ref) await this.b.reveal?.(ref);
    return { note: null, reading: true };
  }
  /** Moves the keyboard's focus to an item someone wants to fill in, with a press first when it won't come by itself. A note when it couldn't. */
  private async reach(item: HeardItem | undefined, doing: string): Promise<string | null> {
    if (!item?.ref) return GONE;
    this.acted = item.ref;
    let there = await this.b.focusOn!(item.ref);
    if (there === null) { await this.b.pressOn!(item.ref, "enter"); there = await this.b.focusOn!(item.ref); }
    return there ? null : there === false ? GONE : `${UNREACHED} ${doing}.`;
  }
  private async press(item: HeardItem): Promise<HeardDone> {
    if (!item.ref) return { note: GONE };
    this.acted = item.ref;
    const there = await this.b.focusOn!(item.ref);
    if (there === false) return { note: GONE };
    const before = await this.seen?.(), around = there === null ? await this.b.around?.(item.ref) : null;
    // Out of the keyboard's reach is a fault of the page, but real screen readers click it all the same.
    await this.b.pressOn!(item.ref, TOGGLES.has(item.of ?? item.role) ? "space" : "enter");
    return { note: null, pressed: item, ...(there === null ? { unreached: true, ...(around ? { around } : {}) } : {}), ...(before ? { before } : {}) };
  }
  /** Does what they asked with a number. Null when the action needs none, such as going back. */
  async perform(act: Act): Promise<HeardDone | null> {
    const item = this.items[act.count - 1], end = this.from + HEARD_WINDOW;
    this.acted = null;
    switch (act.action) {
      case "hover": case "tab": return { note: "A screen reader doesn't do that. Use an item's number.", reading: true };
      case "scroll_down": return end >= this.items.length ? { note: this.items.at(-1)?.more ? NO_FURTHER : "That was the end of the page.", reading: true } : await this.read(end);
      case "scroll_up": return this.from === 0 ? { note: "You are at the start of the page.", reading: true } : await this.read(Math.max(0, this.from - HEARD_WINDOW));
      case "click": {
        if (!item) return { note: GONE };
        if (!item.acts) return await this.read(act.count - 1);
        if (item.state?.split(", ").includes("unavailable")) return { note: "That item is unavailable, so nothing was pressed." };
        if (item.options?.length) return { note: `The list offers: ${item.options.join("; ")}. Use choose to pick one.` };
        const role = item.of ?? item.role;
        if ((!FIELDS.has(role) && role !== "slider") || !item.ref) return await this.press(item);
        this.acted = item.ref;
        const there = await this.b.focusOn!(item.ref);
        if (there === false) return { note: GONE };
        if (there) return { note: role === "slider" ? "That slider is selected. Use type to give it a number." : "That field is selected. Use type to fill it in.", pressed: item };
        await this.b.pressOn!(item.ref, "enter");
        return { note: null, pressed: item, unreached: true };
      }
      case "type": {
        const note = await this.reach(item, "typed");
        return { note: note ?? ((await this.b.type(act.text)) ? null : item?.role === "slider" ? "That slider didn't take that. It needs a number it can go to." : "That isn't a text field, so nothing was typed.") };
      }
      case "choose": {
        const want = tidy(act.text).toLowerCase(), offered = this.items.filter((i) => i.role === "option" || i.role === "radio");
        // A list the website made itself: its options are items of their own.
        const option = item && !item.options?.length ? offered.find((i) => i.name.toLowerCase() === want) ?? offered.find((i) => want && i.name.toLowerCase().includes(want)) : undefined;
        if (option) return await this.press(option);
        const note = await this.reach(item, "chosen");
        // Outside the window on purpose: the list with the focus is the one meant.
        return { note: note ?? ((await this.b.choose(act.text, { x: -1, y: -1 })) ? null : "That option isn't in that list.") };
      }
      default: return null;
    }
  }
}
