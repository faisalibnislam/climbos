// The word lists behind the free ad checks. Each entry is matched as whole words, ignoring case.

export const AD_SUPERLATIVES = ["best", "#1", "# 1", "number one", "no.1", "no. 1", "top-rated", "top rated", "cheapest", "lowest price", "lowest prices", "guaranteed", "unbeatable", "unrivalled", "unrivaled"];

/** Kept to phrases an ordinary ad wouldn't use, so a good ad is left alone. */
export const AD_RESTRICTED = [
  "click here", "click now", "miracle", "cure", "cures", "risk-free", "risk free", "guaranteed returns", "guaranteed income", "guaranteed profit",
  "guaranteed approval", "guaranteed results", "lose weight fast", "rapid weight loss", "burn fat fast", "melt fat", "no side effects", "100% safe", "100% effective", "no credit check",
  "instant approval", "bad credit ok", "payday loan", "payday loans", "get rich quick", "get rich", "make money fast", "earn money fast", "easy money", "free money",
  "double your money", "secret formula", "you have been selected", "you've been selected", "you have won", "you’ve won", "you've won", "claim your prize", "replica watches", "fake id",
];

export const AD_ACTIONS = [
  "get", "book", "call", "shop", "order", "try", "start", "compare", "see", "learn", "download", "sign up", "request", "buy", "find", "visit", "join", "contact", "schedule", "reserve",
  "ask", "claim", "discover", "explore", "browse", "apply", "subscribe", "register", "read", "check", "choose", "save", "view", "hire", "enquire", "inquire", "message", "chat", "switch",
];

/** Words of a search term that say little about what was looked for. */
export const AD_STOPWORDS = [
  "a", "an", "the", "for", "in", "near", "me", "best", "of", "to", "and", "with", "on", "at", "by", "from", "or", "my", "your", "our",
  "i", "we", "you", "us", "is", "are", "be", "it", "this", "that", "how", "what", "where", "who", "can", "do", "does", "vs", "some", "any",
];
