// Journey emails store personal details as {{codes}}. People see and type
// friendly [labels] instead; these turn one into the other.
export const PERSONAL_DETAILS = [
  { token: "{{firstName}}", label: "First name" },
  { token: "{{business}}", label: "Business name" },
  { token: "{{link}}", label: "Your link" },
] as const;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function toFriendly(text: string): string {
  let out = text;
  for (const d of PERSONAL_DETAILS) {
    const name = d.token.slice(2, -2);
    out = out.replace(new RegExp(`\\{\\{\\s*${escape(name)}\\s*\\}\\}`, "g"), `[${d.label}]`);
  }
  return out;
}

export function toTokens(text: string): string {
  let out = text;
  for (const d of PERSONAL_DETAILS) out = out.replace(new RegExp(`\\[\\s*${escape(d.label)}\\s*\\]`, "gi"), d.token);
  return out;
}
