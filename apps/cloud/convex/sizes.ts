// How big a stored test may be. The cloud refuses more, and the runner keeps what it saves within it.

/** The most a test's body may hold, in characters and in UTF-8 bytes. Convex documents hold 1 MB. */
export const MOST_BODY = 700_000;
/** Whether one text of a report, such as its translation, fits in a document. In bytes: a letter of Thai takes three. */
export const fitsText = (body: string) => body.length <= 900_000 && new TextEncoder().encode(body).byteLength <= 900_000;

/** The most a request to Claude may weigh at Convex's address (messages.ts), in bytes. Whoever has a larger one sends it to the runner, which takes 32 MB. */
export const MOST_ASKED = 16_000_000;
