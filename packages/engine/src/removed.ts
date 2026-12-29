import type { Removed } from "./scrub.ts";

const TITLES_OF: [keyof Removed, one: string, many: string][] = [["emails", "email address", "email addresses"], ["phones", "phone number", "phone numbers"], ["cards", "card number", "card numbers"], ["numbers", "other number", "other numbers"], ["addresses", "postal address", "postal addresses"], ["links", "link", "links"], ["names", "name", "names"]];
/** What was taken out, in a line. */
export function removedLine(r: Removed): string {
  const said = TITLES_OF.flatMap(([key, one, many]) => (r[key] ? [`${r[key].toLocaleString("en-US")} ${r[key] === 1 ? one : many}`] : []));
  return said.length ? `Removed: ${said.join(", ")}.` : "Nothing personal was found.";
}
