"use client";
import { createContext, useContext } from "react";
import type { Condition, Persona, Setup, SubjectType } from "@climbos/engine";
import type { Answer } from "@/lib/call";
import type { BattleDraft } from "@/lib/battle-form";
import type { Origin } from "@/lib/connect";

export type Me = Extract<Answer<"auth.me">, { stage: "full" }>;
export type TeamId = NonNullable<Me["team"]>;
export type Role = Me["teams"][number]["role"];
export type App = { me: Me; team: TeamId; role: Role; switchTeam: (id: TeamId, /** Where to go after. */ to?: string) => Promise<void> };
/** Opens New test with this report's test filled in, for a part of the report that offers it. Null where nobody can start one, such as a shared link. */
export const TestAgain = createContext<(() => void) | null>(null);
export const AppContext = createContext<App | null>(null);
export const useApp = () => useContext(AppContext)!;
/** Owners and admins: people, branding, connections. */
export const manages = (r: Role) => r === "owner" || r === "admin";
/** Everyone but viewers may run tests and spend credit. */
export const spends = (r: Role) => r !== "viewer";
export const VIEWER_NOTE = "Viewers can read reports but can’t start tests.";
export const roleName: Record<Role, string> = { owner: "Owner", admin: "Admin", member: "Member", viewer: "Viewer" };
export const roleNote: Record<Role, string> = {
  owner: "Everything, plus buying credit, handing over and deleting the team.",
  admin: "People, roles below admin, branding and connections. Spends credit.",
  member: "Runs tests, reads and shares reports.",
  viewer: "Reads and shares reports. Can’t start tests or spend credit.",
};

/** The set everyone starts with. The Mac app uses the same id. */
export const EVERYDAY = "built-in";
export type Set = { id: string; name: string; /** Who they are, at most 200 characters. */ about: string; people: Persona[]; /** One line on the customer notes its people were written from, or the traffic they match. */ basedOn?: string; /** The traffic they match, as `Shape` in JSON. */ traffic?: string };

/** What kind of test it is. The last two send the same visitors to a second website. */
export type Kind = "full" | "quick" | "competitor" | "versions";
export type Repeat = "once" | "week" | "month" | "update";
/** A file of a test about something other than a website. It uploads as soon as it is added; `id` is the upload once it has arrived. */
export type DraftFile = { key: string; name: string; mime: string; size: number; /** 0 to 1. */ progress: number; id?: string; /** Why it didn't upload, in plain words. */ error?: string; /** Refused before uploading: it can only be removed. */ refused?: boolean;
  /** Being looked at before it uploads: a video's length, a picture's size. */ looking?: boolean; /** A picture's width and height, once read. */ pixels?: [number, number]; /** Something to know about it that doesn't stop the test. */ note?: string; /** Added as the profile's picture, not as a post. */ own?: true; /** Added as a listing’s icon, not as a screenshot. */ icon?: true;
  /** An email of a sequence: its subject line, which only an .html file’s can be typed, and the address it says it is from. Missing until it was read here. */ subject?: string; from?: string;
  /** The lines of a Word file, a deck or a PDF that have a blank such as [Company Name] (lib/file-lines.ts), or null when only the test server can read it. */ lines?: string[] | null; /** Being read for them now. */ reading?: true };
/** What a test is about when it isn't a website. The brand's website stays in `address`. */
export type DraftSubject = { type: Exclude<SubjectType, "website">; title: string; text: string; files: DraftFile[];
  /** An email's other parts, such as its sender and preview text. */ fields?: Record<string, string>; /** The web version of an email, fetched when it starts. */ link?: string;
  /** A novel, script or article: which text of lib/works.ts is its own. The text itself never stands in the draft, and this never leaves with the start. */ work?: string;
  /** The ad, post or email of a connected account this was filled from, so its real numbers can be fetched later. It belongs to one type of test, and never leaves with the start. */ origin?: Origin;
  /** What that import put in, so the next one can take it out again where the person left it as it was. */ filled?: { title?: string; text?: string; fields?: Record<string, string> } };
/** The test being prepared. It stays while the person looks at other pages. */
export type Draft = Pick<Setup, "mode" | "task" | "devices" | "ready"> & { address: string; /** The website an import put in `address`. The next import, of any type, takes it out again while it is still that. */ filledAddress?: string; set: string; count: number | null; limit: number | null; signedIn: boolean; kind: Kind; other: string; /** Up to two more competitors. */ more: string[]; ownLanguage: boolean; repeat: Repeat; /** Where it plays, once the person chose: for this test only. Without it, the Mac app plays what it can on this Mac, and a browser on climbOS servers. */ place?: "cloud" | "mac"; /** Who answers for the visitors, chosen for this test only: a chat app, or null for climbOS’s own Claude. Without it, a chat app that is connected to this Mac. */ by?: string | null; /** Day of the week (0 is Sunday) or of the month. */ day: number; hour: number; drop: number; /** What counts as success in a task. */ goalPage: string; goalText: string; condition: Condition | ""; /** Pages the site’s own checks look at; five when missing. */ pages?: number;
  /** Two or more groups make an audience test, one test each. Empty means just `set`. */ sets: string[]; /** Visitors for one audience, when it differs from `count`. */ counts: Record<string, number>;
  /** The project a typed test is kept in, once chosen: a website, a project's key, or a new name. Without one, New test chooses (lib/home.ts). */ project?: string;
  /** Who was chosen for each type, so another type starts with people who fit it. */ picked?: Partial<Record<SubjectType, { set: string; sets: string[] }>>;
  /** What fills the blanks of a mass email or a document, as far as the person says it themselves. */ blanks?: { off?: boolean; all: Record<string, string> };
  /** The type of test shown. None is a website test. */ type?: SubjectType;
  /** What a test of another type is about, such as a page. Kept while Website is shown, so nothing typed is lost. */ subject?: DraftSubject;
  /** What was typed for the other types, one each, put aside while `subject` is shown. */ others?: Partial<Record<DraftSubject["type"], DraftSubject>>;
  /** Up to two more versions of a social ad, a post or a banner set. Every type's are in this one list; `versionsOf` gives those of the type shown. */ versions?: DraftSubject[];
  /** Whether 3 more people check the findings. Null or missing: the type's usual choice. */ confirm?: boolean | null; /** The template the form was filled from. */ template?: string;
  /** For a search ad: the people who click go on to its landing page, as a second test. */ landing?: boolean;
  /** Set when the website's panel tests it instead of a group. The panel the website has now is the one used. */ panel?: string;
  /** Set when the website is a translation: its language, empty until chosen, and the address of the original. Only people who read it take part. */ translated?: { language: string; from: string };
  /** Set while the form of a whole campaign is shown: its kind of ad, its one spending limit as typed, and what was last asked for with the key it was asked with. The ad and the emails are kept as their own types. */ campaign?: { ad: "searchAd" | "socialAd"; limit: string; asked?: { body: string; key: string } };
  /** What was typed for a Competitor battle, kept while another type is shown, and whether its form is the one shown (new-test-battle.tsx). The team's own website is `address`. */ battle?: BattleDraft; battling?: true;
  /** The test this one was started again from, which is the only one a test of anything but a website is compared with. Gone once another type is chosen. */ again?: string;
  /** The page was loaded again since: what this browser's database keeps of it is asked for once more. */ reloaded?: true;
  /** Set when visitors go through the saved copy the website has, in the Mac app. `ends`: a task that needs more than a copy has is over where the copy ends. */ copy?: { ends?: boolean };
  /** The competitor watch this test was opened from, and the website it watches. */ watch?: { id: string; host: string } };
/** Whether 3 more people confirm the findings when the form doesn't say: only a quick check of an email, where three readers are few to go on. */
export const confirmDefault = (type: SubjectType, kind: Kind) => kind === "quick" && (type === "newsletter" || type === "coldEmail");
export const blank = (): Draft => ({ address: "", mode: "motivation", task: "", devices: "mixed", set: EVERYDAY, count: null, limit: null, signedIn: false, kind: "full", other: "", more: [], ownLanguage: false, repeat: "once", day: 1, hour: 9, drop: 10, goalPage: "", goalText: "", condition: "", sets: [], counts: {} });
const first = blank();
export const draft = { now: first };
/** Nothing was typed or asked for since this page was loaded, so what was kept before may come back. */
export const untouched = () => draft.now === first;
let drafted: TeamId | null = null;
/** Starts the test over when the team changes: its people, files and accounts belong to the team it was typed in. True when it did. */
export function draftFor(team: TeamId) {
  const other = drafted !== null && drafted !== team;
  drafted = team;
  if (other) draft.now = blank();
  return other;
}
