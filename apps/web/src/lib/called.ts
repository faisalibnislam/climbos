import { Itself } from "@climbos/engine/itself";

/** What a project is called: a website by its address, any other by its name. Its key is never shown. */
export const called = (x: { host: string; project?: string | null }) => x.project ?? x.host;
/** What a report is headed with when it isn't of a website: the title of what was tested, else the name somebody gave the test, else what it is, such as “Podcast episode”. A title is optional for most types. */
export const headed = (s: { type: string; title?: string | null; fields?: { form?: string } }, name?: string | null): string => s.title?.trim() || name || Itself(s.type, s.fields?.form);
/** The longest name before “report.html”, in bytes: a file's whole name can have 255. */
const MOST_BYTES = 150;
/** A name as every file system takes it: without what Windows refuses, what hides or turns letters around, and dots or spaces at its ends. */
export function fileSafe(name: string): string {
  const clean = name.toWellFormed().replace(/[\p{Cc}\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\ufffd]/gu, " ").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ");
  let out = "", size = 0;
  for (const { segment } of new Intl.Segmenter("en").segment(clean)) { size += new TextEncoder().encode(segment).length; if (size > MOST_BYTES) break; out += segment; }
  return out.replace(/^[\s.]+|[\s.]+$/g, "") || "Test";
}
/** What a downloaded file is called after: a website's address, or whatever else was tested, so several from one project can be told apart. */
export const filedAs = (x: { host: string; project?: string | null; name?: string | null }, subject?: Parameters<typeof headed>[0] | null): string => fileSafe(subject ? headed(subject, x.name) : called(x));
