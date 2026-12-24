// A project is a website, or only a name such as "Job search". One that is only a name keeps a key where a website keeps its address:
// "~" and 12 letters or digits, which no address can be. People never see the key: `named.ts` and the web's `useCalled` give its name.
export const isNamed = (host: string) => /^~[a-z0-9]{12}$/.test(host);
/** The longest name a project can have. */
export const MOST_NAME = 60;
/** The project a team without any starts with, when a test needs no website. */
export const FIRST_PROJECT = "My tests";
export const cleanName = (typed: string) => typed.replace(/[\p{Cc}\s]+/gu, " ").trim();
const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";
export function newKey(): string {
  let out = "~";
  // 252 is the most a byte can be for every letter to be as likely as the others.
  while (out.length < 13) for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 252 && out.length < 13) out += LETTERS[b % 36];
  return out;
}
