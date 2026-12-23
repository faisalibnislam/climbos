export const TOPICS = [["websites", "Websites"], ["shops", "Shops and pricing"], ["emails-and-ads", "Emails and ads"], ["research", "Testing with people"], ["simulated-visitors", "Simulated visitors"]] as const;
export const topicName = (id: string) => TOPICS.find(([t]) => t === id)?.[1] ?? "Comparison";
/** What a card needs, without the text of the post. */
export type Card = { slug: string; title: string; description: string; topic: string; minutes: number };
