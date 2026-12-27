// What an uploaded file may be. The cloud checks it on upload; the web server checks a fetched link the same way.

export const MAX_SIZE = 25 * 1024 * 1024;
/** PowerPoint and Word files of today. Older ones (.ppt, .doc) and those that can hold macros (.pptm, .docm) have types of their own, and are refused. */
export const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation", DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const OFFICE = [PPTX, DOCX];
/** What a document test's file may be, besides a picture: the web server reads these when the test starts. */
export const DOCS = ["application/pdf", ...OFFICE];
/** A novel, a script or an article as New test stores it: its parts as JSON (`Material` in the engine), made in the person's own browser. Their file itself never leaves their computer. */
export const MATERIAL = "application/vnd.climbos.material+json", MATERIAL_SIZE = 5 * 1024 * 1024;
/**
 * What a browser prepared of a film, a song or a recording: how long it is, what its clips and stills are called and what was measured of its sound, as JSON (`PreparedFile` in the engine).
 * The clips and stills are files of their own. The file they were made from never leaves the person's computer.
 */
export const PREPARED = "application/vnd.climbos.prepared+json", PREPARED_SIZE = 1024 * 1024;
/** What a clip may be, and its most bytes. Google takes one of them in a single upload. */
export const CLIPS = ["video/mp4", "video/webm", "audio/webm"], MOST_CLIP = 16_000_000;
/** Files such a test has at most: what was prepared, 6 clips, 120 stills, a first look in 6 orders and a cover. */
export const MOST_MEDIA_FILES = 1 + 6 + 120 + 6 + 1;
export const MIMES = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/quicktime", "message/rfc822", "text/html", "text/plain", "text/csv", ...OFFICE, MATERIAL, "video/webm", "audio/webm", PREPARED];
/** What customer notes for Create visitors may be. Read as text, then deleted. */
export const NOTES = ["text/plain", "text/csv", "application/pdf"];
/** What an email file may be: the web server reads these when an email test starts. */
export const EMAILS = ["message/rfc822", "text/html"];
/** How many emails a sequence has. */
export const SERIES = { least: 3, most: 7 } as const;
/** The most people an AI answer test takes. */
export const MOST_ASKERS = 10;
/** Files one test can have, besides pictures fetched from an email. */
export const MOST_FILES = 10;
/** The pictures of a shelf, drawn in the person's browser: the whole shelf in six orders, and up to two of one thing close up, by its letter. Their names say which is which. */
export const shelfPicture = (order: number) => `shelf-${order}.jpg`, closePicture = (letter: string, n: number) => `close-${letter}-${n}.jpg`;
export const MOST_SHELF_FILES = 6 + 6 * 2;
/** The largest picture a test without a browser shows its people, and the largest a test keeps, in bytes. */
export const MOST_PICTURE = 3_000_000;
/** Pictures the web server may fetch from one email's own links, what they may be and how big. */
export const MOST_FETCHED = 20;
export const FETCHED_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const FETCHED_SIZE = 2 * 1024 * 1024;

/** Types a browser or a mail app often gives an email file it doesn't know. */
export const UNKNOWN = ["", "application/octet-stream"];
const BY_NAME: [RegExp, string][] = [[/\.eml$/i, "message/rfc822"], [/\.html?$/i, "text/html"], [/\.txt$/i, "text/plain"], [/\.mp4$/i, "video/mp4"], [/\.mov$/i, "video/quicktime"], [/\.pptx$/i, PPTX], [/\.docx$/i, DOCX]];
/** A file's type, read from its name when it came without a real one: an .eml, .html, .htm, .txt, .mp4, .mov, .pptx or .docx. Any other file keeps what it says. */
export function mimeOf(name: string, mime: string): string {
  if (!UNKNOWN.includes(mime)) return mime;
  return BY_NAME.find(([end]) => end.test(name))?.[1] ?? mime;
}
