// The kinds of test that are met part by part, without a browser. Apart from runs.ts, so the Mac app's helper can read it without all that starts a test.

/** The kinds of test about a written work, whose one text is a file of the type MATERIAL. */
export const WORKS = ["story", "script", "videoScript", "article"];
/** The kinds of test about something watched or heard: what a browser prepared of it, as one file of the type PREPARED with its clips, or a link to it. */
export const MEDIA = ["video", "song", "spoken", "audioAd"];
/**
 * The kinds met part by part, without a browser. An action here plays them (play.ts), or a Mac, and never a runner. It is the engine's READ_KINDS, which a test compares:
 * the engine itself is too big to load with every function. The engine lists them in COMING until the release, and until then `notYet` in runs.ts refuses them
 * wherever CLIMBOS_COMING isn't "1". Whoever takes them out of COMING takes that line out too.
 */
export const READS = [...WORKS, ...MEDIA, "look", "idea", "shelf"];
export const isRead = (subject: string | undefined) => READS.includes(subject ?? "");
