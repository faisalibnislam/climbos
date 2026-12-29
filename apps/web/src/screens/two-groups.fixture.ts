// A finished test of every type and form there is, and two groups of it, for whatever has to fit them all. Nobody asked Claude.
import { KINDS, MEDIA_FORMS, WORK_FORMS, type Run, type SubjectType } from "@climbos/engine";
import raw from "@climbos/engine/shared/examples.json";
import { FORMS } from "../../../../packages/engine/test/idea-reports.ts";
import { song } from "../../../../packages/engine/test/media-reports.ts";
import type { Part } from "@/lib/study";

const example = (raw as unknown as { run: Run }).run;
const WORKS: Record<string, readonly string[]> = { ...WORK_FORMS, ...MEDIA_FORMS };
/** Every type, and each form of those that have some: what it is called here, and a finished test of it with nothing found, so only climbOS's own words are left. */
export const EVERY: [name: string, type: SubjectType, make: (title?: string) => Run][] = [
  ...(Object.keys(KINDS) as SubjectType[]).flatMap((type): [string, SubjectType, (title?: string) => Run][] => {
    if (["look", "idea", "shelf"].includes(type)) return [];
    const forms = WORKS[type];
    if (forms) return forms.map((form) => [`${type} ${form}`, type, (title = "Pots") => { const { run } = song(); return bare({ ...run, setup: { ...run.setup, subject: { ...run.setup.subject!, type: type as Exclude<SubjectType, "website">, title, fields: { form } } } }); }]);
    return [[type, type, (title = "Pots") => bare({ ...structuredClone(example), setup: { ...example.setup, ...(type === "website" ? {} : /* It is a visit to a website, with words of its own. */ type === "portfolio" ? { siteAs: type } : { url: "https://scene.climbos.invalid/", subject: { type: type as Exclude<SubjectType, "website">, title, text: "Pots for small homes.", files: [], fields: {} } }) } })]];
  }),
  ...Object.entries(FORMS).map(([form, make]): [string, SubjectType, (title?: string) => Run] => { const { type } = make().run.setup.subject!; return [`${type} ${form}`, type, (title) => { const { run } = make(); return bare(title === undefined ? run : { ...run, setup: { ...run.setup, subject: { ...run.setup.subject!, title } } }); }]; }),
];
const bare = (run: Run): Run => ({ ...run, analysis: { ...run.analysis!, headline: "", summary: "", findings: [], unsure: [], strengths: [], features: [], groupNotes: [], checkWithPeople: [] } });
export const twoOf = (run: Run): Part[] => ["Students", "Parents"].map((name) => ({ name, set: name, uuid: name, run }));
