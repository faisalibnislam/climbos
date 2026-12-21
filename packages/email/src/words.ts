// Phrases that spam filters and readers distrust. Matched as whole words, any case.
export const SPAM_WORDS: string[] = [
  "act now", "100% free", "100% guaranteed", "risk-free", "risk free", "guaranteed", "winner", "you won", "cash bonus", "urgent",
  "limited time", "click here", "no obligation", "free money", "free gift", "free trial", "free offer", "free access", "free quote",
  "congratulations", "once in a lifetime", "make money", "earn extra cash", "extra income", "double your", "no cost", "no fees",
  "no credit check", "no strings attached", "order now", "buy now", "apply now", "call now", "don't delete", "do it today",
  "special promotion", "exclusive deal", "best price", "lowest price", "cheap", "discount", "bargain", "save big", "big bucks",
  "million dollars", "billion", "get paid", "cash out", "earn money", "work from home", "be your own boss", "income from home",
  "miracle", "amazing deal", "incredible deal", "satisfaction guaranteed", "money back", "money-back guarantee", "no catch",
  "no questions asked", "not spam", "this isn't spam", "what are you waiting for", "while supplies last", "offer expires",
  "expires soon", "final notice", "last chance", "hurry", "instant access", "instant cash", "pre-approved", "lowest rate",
  "credit card offers", "increase sales", "increase traffic", "lose weight", "weight loss", "viagra", "casino", "lottery",
  "prize", "jackpot", "dear friend", "you have been selected", "you are a winner", "claim your", "act immediately",
  "urgent response", "great offer", "huge discount", "unbeatable", "supplies are limited", "this won't last",
];

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// One pattern: a phrase counts only when no letter or digit touches it.
const RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...SPAM_WORDS].sort((a, b) => b.length - a.length).map((w) => esc(w).replace(/ /g, "\\s+").replace(/'/g, "['’]")).join("|")})(?![\\p{L}\\p{N}])`, "giu");

// The distinct phrases found in `text`, lower case, in the order first seen.
export function spamWords(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(RE)) {
    const w = m[0].toLowerCase().replace(/\s+/g, " ").replace(/’/g, "'");
    if (!out.includes(w)) out.push(w);
  }
  return out;
}
