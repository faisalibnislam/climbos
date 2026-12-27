"use client";
// This browser's own database of the texts and pictures of New test, and how all of it goes when somebody signs out. Apart from works.ts, so the sign-in page doesn't load what reads a book.

const DB = "climbos-works", STORE = "works";
export const asked = <T>(r: IDBRequest<T>) => new Promise<T>((done, no) => { r.onsuccess = () => done(r.result); r.onerror = () => no(r.error ?? new Error("The browser’s database failed.")); });
export async function store(mode: IDBTransactionMode): Promise<{ s: IDBObjectStore; done: Promise<void>; close(): void }> {
  const open = indexedDB.open(DB, 1);
  open.onupgradeneeded = () => { open.result.createObjectStore(STORE); };
  const db = await asked(open), t = db.transaction(STORE, mode);
  return { s: t.objectStore(STORE), done: new Promise((ok, no) => { t.oncomplete = () => ok(); t.onerror = t.onabort = () => no(t.error ?? new Error("The browser’s database failed.")); }), close: () => db.close() };
}
/** Whose and which: another person on the same computer, another team and another type never see it. */
export const placeOf = (user: string, team: string, type: string) => `${user}:${team}:${type}`;

/** Where this tab keeps the rest of the form (draft-kept.ts). */
const TAB = "climbos-draft:";
export const draftPlace = (user: string, team: string) => `${TAB}${user}:${team}`;
const forgetDrafts = (user?: string) => { try { for (const k of Object.keys(sessionStorage)) if (k.startsWith(user ? draftPlace(user, "") : TAB)) sessionStorage.removeItem(k); } catch { /* a browser that keeps nothing */ } };

/** Who signed out on this page. It stays open for a moment, and nothing of theirs may be kept again in that time. */
const left = new Set<string>();
export const hasLeft = (place: string) => left.has(place.split(":")[0]!);
/** The longest somebody waits for it when they sign out. A browser's database can hang. */
const PATIENCE = 2000;
/**
 * Throws away all that somebody kept here, in every team and type, when they sign out. Without a name it is everybody's: for the sign-in page, where nobody is signed in any more.
 * It never fails, since nobody should be kept from signing out.
 */
export async function forgetWorks(user?: string): Promise<void> {
  if (user) left.add(user);
  forgetDrafts(user);
  const all = async () => {
    const { s, done, close } = await store("readwrite");
    for (const k of await asked(s.getAllKeys())) if (!user || String(k).startsWith(placeOf(user, "", "").slice(0, -1))) s.delete(k);
    await done; close();
  };
  await Promise.race([all().catch(() => {}), new Promise<void>((over) => { setTimeout(over, PATIENCE); })]);
}
