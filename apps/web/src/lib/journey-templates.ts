// The starting points offered when creating a journey. Safe to import in the browser.
export type JourneyKind = "welcome" | "abandoned_cart" | "replenishment" | "win_back" | "review_request" | "custom";

export const TEMPLATE_CHOICES: { kind: JourneyKind; label: string; hint: string }[] = [
  { kind: "welcome", label: "Welcome", hint: "Two emails for new sign-ups: hello, then where to start." },
  { kind: "abandoned_cart", label: "Abandoned cart", hint: "A reminder an hour later and one the next day, if they haven't bought." },
  { kind: "win_back", label: "Win back", hint: "For customers who haven't been back in a while." },
  { kind: "review_request", label: "Review request", hint: "Ask every customer for a review, with one gentle reminder." },
  { kind: "custom", label: "Custom", hint: "Start from one blank email and write your own." },
];
