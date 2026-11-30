// Delivery status notifications (bounces): who failed, the status code, and
// whether the address itself is bad.
//
// The hard/soft rule follows Warmbly (Apache-2.0, https://github.com/warmbly/warmbly,
// internal/app/bounceclass/classify.go; ported to TypeScript): only failures
// about the address (5.1.1, 5.1.2, 5.2.1, "user unknown" and the like) mark it
// invalid and suppress it. A full mailbox (5.2.2), policy blocks (5.7.x) and
// temporary failures (4.x.x) don't: they say something about the sender, not
// the address.

export type Bounce = {
  recipient: string | null;
  /** Enhanced status code, e.g. "5.1.1". */
  status: string | null;
  action: string | null;
  diagnostic: string | null;
  /** The address is bad: suppress it and mark it invalid. */
  hard: boolean;
  /** A policy or reputation block: counts against the mailbox's health. */
  policy: boolean;
  /** A temporary failure the server will retry. */
  transient: boolean;
};

const field = (text: string, name: string) => {
  const m = new RegExp(`^${name}:\\s*(.+(?:\\n[ \\t].+)*)`, "im").exec(text);
  return m ? m[1]!.replace(/\n[ \t]+/g, " ").trim() : null;
};

const ADDRESS_FAILURES = /\b(user unknown|unknown user|no such user|does not exist|doesn't exist|address not found|recipient address rejected|invalid recipient|mailbox unavailable|unrouteable address|no mailbox|account (has been )?disabled|not a valid recipient)\b/i;

/**
 * Reads a bounce from the delivery-status part (RFC 3464) when there is one,
 * else from the human-readable text (Gmail's and Microsoft's notices both
 * carry "550 5.1.1" style codes).
 */
export function parseBounce(text: string): Bounce {
  const t = text.replace(/\r\n/g, "\n");
  const recipientRaw = field(t, "Final-Recipient") ?? field(t, "Original-Recipient");
  const ADDR = "([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,})";
  const FAILED = "(wasn't delivered|couldn't be delivered|could not be delivered|undeliverable|address not found)";
  // Microsoft: "Your message to bob@x couldn't be delivered." Gmail: "Your message wasn't delivered to bob@x because ...".
  const human = new RegExp(`\\b${ADDR}\\b(?=[\\s\\S]{0,80}${FAILED})`, "i").exec(t)?.[1] ?? new RegExp(`${FAILED}[\\s\\S]{0,40}?\\b${ADDR}`, "i").exec(t)?.[2];
  const recipient = recipientRaw ? (recipientRaw.split(";").pop()?.trim().toLowerCase().replace(/^<|>$/g, "") ?? null) : (human?.toLowerCase() ?? null);
  const statusField = field(t, "Status");
  const code = (statusField && /([245]\.\d{1,3}\.\d{1,3})/.exec(statusField)?.[1]) ?? /\b[245]\d\d[ -]#?([245]\.\d{1,3}\.\d{1,3})\b/.exec(t)?.[1] ?? /\b([45]\.\d\.\d{1,3})\b/.exec(t)?.[1] ?? null;
  const diagnostic = field(t, "Diagnostic-Code");
  const action = field(t, "Action")?.toLowerCase() ?? null;
  const transient = (code?.startsWith("4") ?? false) || action === "delayed";
  const addressCode = code ? /^5\.(1\.[1-3]|1\.10|2\.1)$/.test(code) : false;
  const policy = code ? /^5\.7\./.test(code) || /^5\.4\.(1|4)$/.test(code) : /\b(blocked|blacklist|spamhaus|reputation|policy)\b/i.test(t);
  const hard = !transient && !policy && code !== "5.2.2" && (addressCode || (!code && ADDRESS_FAILURES.test(diagnostic ?? t)));
  return { recipient, status: code, action, diagnostic: diagnostic ? diagnostic.slice(0, 300) : null, hard, policy, transient };
}
