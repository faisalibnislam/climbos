// What the tests on these pages are likely to take, in credits. Worked out by the estimates New test uses, for works of a usual length, so no figure is typed by hand.
import "server-only";
import { likelyVisit, pieces, sections, textSize, workFormOf, type ModelUse, type ReadPart, type Subject, type SubjectType, type WorkForm } from "@climbos/engine";
import { partsAhead, type MediaKind } from "@climbos/engine/media";
import { costsOf, readingOf } from "@/lib/costs";
import { rounded } from "@/lib/format";
import { partsOf } from "@/lib/idea-words";
import { readingCost, siteCost } from "@/lib/more-cost";
import type { Path } from "../pages";
import { SHOPS } from "./samples";

/** climbOS's own choice of models, for when the backend can't be reached. Only the credits are ever shown. */
export const USUAL: ModelUse = { people: "claude-haiku-5-5", prepare: "claude-sonnet-5-5", situations: "claude-haiku-5-5", visitors: "claude-opus-5-5", report: "claude-opus-5-5", check: "claude-opus-5-5", questions: "claude-sonnet-5-5", translate: "claude-sonnet-5-5" };
/** What a new test starts with, and enough to compare groups. */
export const PEOPLE = [10, 25] as const;
export type Row = { what: string; credits: readonly [number, number] };

type Of = [what: string, make: (use: Partial<ModelUse>, model?: string) => (people: number) => number];
const read = (type: Exclude<SubjectType, "website">, form: string, parts: ReadPart[], looks: boolean, seconds?: number): Of[1] => (use, model) => { const r = readingOf(use, { type, form, looks, parts, ...(seconds ? { listen: { seconds, model } } : {}) }); return (n) => readingCost(r, n).likely; };
/** About eight stills a minute, as the browser takes them, and never more than a test may have. */
const heard = (type: MediaKind, form: string, seconds: number): Of[1] => { const n = type === "video" ? Math.min(120, Math.ceil(seconds / 7)) : 0; return read(type, form, partsAhead(seconds, Array.from({ length: n }, (_, i) => (i * seconds) / n)), type !== "audioAd" && form !== "short", seconds); };
/** A text of so many words, laid out in the steps people would read. The words are six letters long, as English ones are with their space. */
const written = (type: "story" | "script" | "article", form: string, words: number, chapters = 1): Of[1] => {
  const each = Math.round(words / chapters), text = Array.from({ length: chapters }, (_, c) => `${chapters > 1 ? `Chapter ${c + 1}\n\n` : ""}${Array.from({ length: Math.ceil(each / 100) }, () => `${"words ".repeat(99)}ended.`).join("\n\n")}`).join("\n\n"), as = workFormOf({ type, fields: { form } }) as WorkForm;
  return read(type, form, pieces(sections(text, as), as).map((p) => ({ bytes: textSize(p.text) })), true);
};
/** The questions of a look, an idea or a shelf, counted the way New test counts them. */
const asked = (subject: Subject): Of[1] => read(subject.type, subject.fields.form!, partsOf(subject, []), false);
const about = (type: "look" | "idea" | "shelf", fields: Record<string, string>, text = ""): Subject => ({ type, title: fields.name ?? "Larkmoor", text, files: [], fields });
const NAME = about("look", { form: "name" }, "Larkmoor"), IDEA = about("idea", { form: "idea", about: "buying tea", per: "month" }, "One tin of fresh tea arrives every month, from a different farm each time. ".repeat(4)), PACK = about("shelf", { form: "packaging", name: "Larkmoor Spring Tea", what: "loose tea", price: "$14" });
const battle: Of[1] = (use) => { const c = costsOf(use); return (n) => siteCost(c, n, likelyVisit({ battle: { sites: SHOPS } })); };

let ROWS: Partial<Record<Path, Of[]>> | undefined;
const rows = () => (ROWS ??= {
  "/test/videos": [["A short of 30 seconds", heard("video", "short", 30)], ["A video of 5 minutes", heard("video", "youtube", 300)], ["A video of 20 minutes", heard("video", "youtube", 1200)]],
  "/test/music-and-audio": [["An audio ad of 30 seconds", heard("audioAd", "ad", 30)], ["A song of 3½ minutes", heard("song", "vocals", 210)], ["A podcast episode of 40 minutes", heard("spoken", "episode", 2400)]],
  "/test/writing": [["An article of 1,200 words", written("article", "article", 1200)], ["A short story of 5,000 words", written("story", "shortStory", 5000)], ["A novel of 80,000 words", written("story", "novel", 80_000, 28)]],
  "/test/ideas-and-names": [["A name", asked(NAME)], ["A business idea with its price", asked(IDEA)], ["A package on a shelf", asked(PACK)]],
  "/test/competitors": [["You and three competitors", battle]],
} satisfies Partial<Record<Path, Of[]>>);
export const creditRows = (use: Partial<ModelUse>, model?: string): Record<string, Row[]> => Object.fromEntries(Object.entries(rows()).map(([path, all]) => [path, all!.map(([what, make]) => { const of = make(use, model); return { what, credits: [rounded(of(PEOPLE[0])), rounded(of(PEOPLE[1]))] as const }; })]));
