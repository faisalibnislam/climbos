// What the key a website's owner made for climbOS looks like. Pure, so the sheet that takes it says the same as the backend that keeps it.

/** The header of a key climbOS makes up itself, for a rule in the firewall of a website that isn't on Shopify. */
export const HEADER = "x-climbos-access";
/** The value Shopify asks for, quotes included. */
export const AGENT = '"https://shopify.com"';
/** What someone pasted, pulled apart. */
export type Pasted = { input?: string; signature?: string; agent?: string };

const LABEL = "[A-Za-z*][\\w.*-]*", INPUT = new RegExp(`${LABEL}=\\((?:"[^"\\r\\n]*"(?:;[\\w-]+(?:="[^"\\r\\n]*")?)*\\s*)*\\)(?:;[\\w-]+=(?:"[^"\\r\\n]*"|[\\w.+-]+))+`), SIGNATURE = new RegExp(`${LABEL}=:[A-Za-z0-9+/]+={0,2}:`);
const whole = (r: RegExp, s: string) => new RegExp(`^${r.source}$`).test(s);
/** Finds the three values in whatever was pasted: lines with or without their names, JSON or a curl command. Each looks like nothing else, so their names aren't needed. */
export function readPasted(text: string): Pasted {
  const plain = text.replace(/\\"/g, '"'), input = INPUT.exec(plain)?.[0], signature = SIGNATURE.exec(plain)?.[0], agent = /"?https:\/\/shopify\.com\/?"?/.test(plain.replace(input ?? "", "")) ? AGENT : undefined;
  return { ...(input ? { input } : {}), ...(signature ? { signature } : {}), ...(agent ? { agent } : {}) };
}
/** When a signature ends, in milliseconds, or null when it doesn't say. Text in quotes is somebody's name for something and says nothing about it. */
export function endOf(input: string): number | null {
  const at = /;\s*expires=(\d{9,11})(?!\d)/.exec(input.replace(/"[^"]*"/g, '""'));
  return at ? Number(at[1]) * 1000 : null;
}
/** The headers to send, or what is wrong. */
export function goodSignature(given: { input: string; signature: string; agent: string }, now: number): { headers: Record<string, string>; endsAt: number | null } | { problem: string } {
  const [input, signature, agent] = [given.input, given.signature, given.agent].map((s) => s.trim()) as [string, string, string];
  if (whole(SIGNATURE, input) && whole(INPUT, signature)) return { problem: "Signature-Input and Signature are the wrong way round." };
  if (input.length > 1500 || !whole(INPUT, input)) return { problem: "That isn’t a Signature-Input. Copy the whole value from Shopify." };
  if (signature.length > 4000 || !whole(SIGNATURE, signature)) return { problem: "That isn’t a Signature. Copy the whole value from Shopify." };
  if (input.split("=")[0] !== signature.split("=")[0]) return { problem: "Signature-Input and Signature are from two different signatures. Copy both from the same one." };
  if (agent && agent.replace(/^"|"$/g, "").replace(/\/$/, "") !== AGENT.slice(1, -1)) return { problem: `Signature-Agent has to be ${AGENT}.` };
  const endsAt = endOf(input);
  if (endsAt !== null && endsAt <= now) return { problem: "This signature has ended already. Make a new one in Shopify." };
  return { headers: { "Signature-Input": input, Signature: signature, "Signature-Agent": AGENT }, endsAt };
}
