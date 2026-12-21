// How big a stored test may be. The cloud refuses more, and the runner keeps what it saves within it.

/** The most a test's body may hold, in characters and in UTF-8 bytes. Convex documents hold 1 MB. */
export const MOST_BODY = 700_000;
