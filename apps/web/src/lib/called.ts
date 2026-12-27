import { Itself } from "@climbos/engine/itself";

/** What a project is called: a website by its address, any other by its name. Its key is never shown. */
export const called = (x: { host: string; project?: string | null }) => x.project ?? x.host;
/** What a report is headed with when it isn't of a website: the title of what was tested, else the name somebody gave the test, else what it is, such as “Podcast episode”. A title is optional for most types. */
export const headed = (s: { type: string; title?: string | null; fields?: { form?: string } }, name?: string | null): string => s.title?.trim() || name || Itself(s.type, s.fields?.form);
