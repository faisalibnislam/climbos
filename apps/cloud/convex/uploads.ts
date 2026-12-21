// What an uploaded file may be. The cloud checks it on upload; the web server checks a fetched link the same way.

export const MAX_SIZE = 25 * 1024 * 1024;
export const MIMES = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/quicktime", "message/rfc822", "text/html", "text/plain", "text/csv"];
/** What customer notes for Create visitors may be. Read as text, then deleted. */
export const NOTES = ["text/plain", "text/csv", "application/pdf"];
/** Files one test can have. */
export const MOST_FILES = 10;
