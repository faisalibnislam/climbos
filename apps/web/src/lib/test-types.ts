// What each type of test is called in the app, its icon, and the words its report uses. Phase 1 has Website and Page;
// later types come from the engine's KINDS and only need a line here.
import { createContext, useContext } from "react";
import { hostOf, kindOf, KINDS, type Run, type Setup, type SubjectType } from "@climbos/engine";
import { MAX_SIZE, MOST_FILES } from "@climbos/cloud/uploads";
import type { IconName } from "@/ui/icons";

type Look = { title: string; note: string; icon: IconName; /** What its scene can show, for refusals. */ shows?: string };
const LOOKS: Partial<Record<SubjectType, Look>> = {
  website: { title: "Website", note: "Visitors explore your website", icon: "globe" },
  page: { title: "Page", note: "Readers read pasted text, a PDF or a picture", icon: "file-lines", shows: "PDFs, pictures and pasted text" },
};
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const typeLook = (type: SubjectType): Look => LOOKS[type] ?? { title: capital(KINDS[type]?.noun ?? type), note: "", icon: "file-lines" };
/** Every type the New test page offers, website first. */
export const TYPES = (Object.keys(KINDS) as SubjectType[]).map((id) => ({ id, ...typeLook(id) }));

/** How a test row in a list looks: its type's icon, and for anything but a website, the type and its own title. */
export function rowLook(t: { subject: string | null; title: string | null }): { icon: IconName; type: string | null; title: string | null } {
  if (!t.subject) return { icon: typeLook("website").icon, type: null, title: null };
  const look = typeLook(t.subject as SubjectType);
  return { icon: look.icon, type: look.title, title: t.title };
}

/** Why a file can't be used by this type, said plainly. */
export const notShown = (type: SubjectType) => `A ${typeLook(type).title} test can show ${typeLook(type).shows ?? "only some files"}. Upload one of those instead.`;
/** Why a file can't be added, before it uploads, or null. `count` is how many the test has already. */
export function refuseFile(file: { name: string; size: number; type: string }, count: number, type: SubjectType): string | null {
  if (count >= MOST_FILES) return `A test can have at most ${MOST_FILES} files.`;
  if (!KINDS[type]?.shows(file.type)) return notShown(type);
  if (file.size > MAX_SIZE) return `${file.name} is over 25 MB. Files can be 25 MB at most.`;
  return null;
}

/** Who takes part, in the type's own words: visitors for a website, readers for a page. */
export function wordsOf(setup: Pick<Setup, "subject">) {
  const k = kindOf(setup as Setup);
  return { one: k.reader, many: k.readers, One: capital(k.reader), Many: capital(k.readers) };
}

const TABS = ["overview", "findings", "visitors", "groups", "technical", "compare"] as const;
export type Tab = (typeof TABS)[number];
/** The report's tabs. A test of something other than a website has readers (or the like) and checks, not visitors and technical checks. */
export function reportTabs(setup: Pick<Setup, "subject" | "quick">): { id: Tab; title: string }[] {
  const kind = kindOf(setup as Setup), site = kind.type === "website";
  const words: Record<Tab, string> = { overview: "Overview", findings: "Findings", visitors: capital(kind.readers), groups: "Groups", technical: site ? "Technical" : "Checks", compare: "Compare" };
  return TABS.filter((t) => !setup.quick || t === "overview" || t === "visitors").map((id) => ({ id, title: words[id] }));
}

export type Words = ReturnType<typeof wordsOf>;
/** The words of the report on screen, for parts that don't hold the run. A website's words when nothing says otherwise. */
export const KindWords = createContext<Words | null>(null);
export const useWords = (): Words => useContext(KindWords) ?? wordsOf({});

/** The host a stored test belongs to. A test of something other than a website plays on a private scene address, so only the stored host names its brand. */
export const RunHost = createContext<string | null>(null);
export function useRunHost(run: Run): string | null {
  const stored = useContext(RunHost);
  return stored ?? (run.setup.subject ? null : hostOf(run.setup.url));
}
