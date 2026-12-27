// The app's frame tells uploads to stop when the team changes. It doesn't load what uploads need to do that.
let stop: (() => void) | null = null;
export const whenStopped = (work: () => void) => { stop = work; };
const more: (() => void)[] = [];
/** Something else that stops with them, such as a film being prepared. */
export const alsoStop = (work: () => void) => { more.push(work); };
/** Stops every upload that is going. Nothing is going when none was ever started. */
export const stopUploads = () => { stop?.(); for (const s of more) s(); };
