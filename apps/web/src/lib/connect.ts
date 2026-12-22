// The accounts a team can connect, in words: what each is called, which types it fills, what climbOS reads there, and what can go wrong.
import type { SubjectType } from "@climbos/engine";

export type Provider = "gmail" | "googleAds" | "meta";
export const NAME: Record<Provider, string> = { gmail: "Gmail", googleAds: "Google Ads", meta: "Meta" };
/** Who is asked for access: Google, for two of them, or Meta. */
export const homeOf = (p: Provider): "Google" | "Meta" => (p === "meta" ? "Meta" : "Google");
/** The most accounts of one kind a team can connect. The cloud holds the same number. */
export const MOST = 3;
const GOOGLES = { where: "your Google Account’s third-party connections", url: "https://myaccount.google.com/connections" };
/** Where a person ends climbOS's access themselves. */
export const REMOVE_AT: Record<Provider, { where: string; url: string }> = { gmail: GOOGLES, googleAds: GOOGLES, meta: { where: "your Facebook settings, under Business integrations", url: "https://www.facebook.com/settings?tab=business_tools" } };
/** Which account a test type can be filled from. */
export const SOURCES: Partial<Record<SubjectType, Provider>> = { newsletter: "gmail", coldEmail: "gmail", sequence: "gmail", productEmail: "gmail", searchAd: "googleAds", socialAd: "meta", socialPost: "meta" };
/** The ad or email something was taken from. `via` is the manager account an ad account is reached through. */
export type Origin = { provider: Provider; connection: string; account: string; via?: string; item: string };
/** What an import gives the form: only what a person could have typed or uploaded. Same shape as `taken` in the cloud's providers.ts. */
export type Taken = { title?: string; text?: string; fields: Record<string, string>; files: { id: string; name: string; mime: string; size: number }[]; pictures: string[]; notes: string[]; origin: Origin };

const NEVER_AD = "climbOS can’t change an ad, a budget or anything else in the account, and never reads what it cost.";
export const READS_WHAT: Record<Provider, { reads: string[]; never: string }> = {
  gmail: {
    reads: ["Your drafts and sent emails, when you pick one to test", "Newsletters you received, when you search for one", "How many of a cold email’s recipients answered, as two numbers"],
    never: "climbOS can’t send, delete or change anything in your mailbox.",
  },
  googleAds: { reads: ["Your search ads, when you pick one to test", "An ad’s text and the words people search for", "How often an ad was shown and clicked, and its conversions, as numbers"], never: NEVER_AD },
  meta: { reads: ["Your ads, when you pick one to test", "An ad’s text and its picture", "How often an ad was shown and clicked, and its engagements, as numbers"], never: NEVER_AD },
};

/** Why connecting didn't work. The address a provider sends the person back to carries only one of these names, never the provider's words. */
export const PROBLEMS: Record<string, string> = {
  cancelled: "Nothing was connected. You can try again whenever you like.",
  provider: "Google or Meta had a problem, so nothing was connected. Try again in a minute.",
  session: "You were signed out before the account was connected. Connect it again.",
  forbidden: "Only the team’s owner and admins can connect accounts, so nothing was connected.",
  slow_down: "Too many tries. Wait a few minutes, then connect again.",
  expired: "That link was used already or took too long. If the account isn’t listed below, connect it again.",
  other_person: "Someone else started connecting this account. Sign in as them, or connect it yourself.",
  no_permission: "climbOS wasn’t given permission to read that. Connect again and leave the box ticked.",
  full: `A team can connect ${MOST} accounts of each kind. Disconnect one first.`,
  off: "That kind of account can’t be connected right now.",
  offline: "climbOS couldn’t be reached. If the account isn’t listed below, connect it again.",
  failed: "The account couldn’t be connected. Try again in a minute.",
};

/** Stopping is not an error: it is the person's own choice, or a sign-in that ran out. */
export const problemTone = (code: string) => (["cancelled", "session"].includes(code) ? "amber" : "red") as "amber" | "red";

const LOGGED: Record<string, (name: string, at: string) => string> = {
  connect: (name) => `Connected a ${name} account`,
  disconnect: (name) => `Disconnected a ${name} account`,
  disconnectElsewhere: (name) => `The ${name} account was disconnected, because someone disconnected the same account somewhere else on climbOS`,
  revokeUnconfirmed: (name, at) => `Couldn’t confirm that climbOS’s access to a ${name} account ended. If nobody uses that account on climbOS now, remove climbOS in its settings at ${at}`,
};
/** A line of a team's history as a sentence. The cloud logs what happens to connections as codes; every other line is words already. */
export function logged(what: string): string {
  const [, code = "", provider = "", how] = /^connections\.(\w+) (\w+)(?: (on|off|refused|expired))?$/.exec(what) ?? [];
  if (!Object.hasOwn(NAME, provider)) return what;
  const name = NAME[provider as Provider];
  if (code === "switch" && (how === "on" || how === "off")) return `Switched ${name} connections ${how}`;
  if (code === "cleared" && (how === "refused" || how === "expired")) return `Cleared an ended ${name} account from the list after 30 days. ${how === "refused" ? `${homeOf(provider as Provider)} had ended climbOS’s access` : "climbOS’s access had run out"}`;
  return !how && Object.hasOwn(LOGGED, code) ? LOGGED[code]!(name, homeOf(provider as Provider)) : what;
}
