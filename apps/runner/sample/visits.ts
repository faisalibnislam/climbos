// What the six visitors of the example report do and say. We wrote this; no AI played them, and the report says so.
type Any = Record<string, unknown>;
/** `on` is the text of the control, which is looked up in the open page. */
export type Move = { action: string; say: string; on?: string; mood?: string; issue?: string; text?: string; leave?: string };
export type Script = { situation: string; moves: Move[]; after: Any };

const over = (purpose: string, could_do: string[], [clarity, ease, trust, would_return]: number[], intent: string, best: string, worst: string, trust_reason: string, one_change: string, confusing_words: string[] = []): Any =>
  ({ purpose, could_do, clarity, ease, trust, would_return, intent, task_outcome: "not_applicable", best, worst, trust_reason, confusing_words, one_change });

export const scripts: Record<string, Script> = {
  "Maya Thompson": {
    situation: "Your flatmate’s birthday is on Saturday and they drink tea all day. You have about $20 and found this site in a search.",
    moves: [
      { action: "click", on: "Find my tea", say: "I have no idea what to pick, so this button is for me", mood: "interested" },
      { action: "click", on: "Find my tea", say: "Nothing happened. Maybe I missed it", mood: "confused", issue: "Find my tea does nothing" },
      { action: "click", on: "See all teas", say: "Fine, I’ll look through them myself", mood: "frustrated" },
      { action: "click", on: "Add Morning Lark", say: "$14, that’s in budget", mood: "interested" },
      { action: "leave", say: "Delivery is $9.50? On a $14 tin? No", mood: "frustrated", issue: "Delivery cost appears only in the basket", leave: "too_expensive" },
    ],
    after: over("A shop that posts loose tea in tins", ["Buy a tin", "Get one every month"], [4, 2, 3, 2], "no", "The tins look like a proper present", "Finding out about delivery at the very end", "It looks real, but hiding the delivery price felt sneaky", "Show the delivery price next to the tea"),
  },
  "Robert Hayes": {
    situation: "Your daughter sends you tea every month and you’d like to set it up yourself. She told you about this shop.",
    moves: [
      { action: "click", on: "Subscribe", say: "That’s the monthly one she mentioned", mood: "interested" },
      { action: "scroll_down", say: "There’s small writing under the button. Let me get closer", mood: "neutral" },
      { action: "leave", say: "I can hardly read that, but it says twelve months and cancel by post. I’ll ask my daughter first", mood: "suspicious", issue: "Subscription terms are tiny and very pale", leave: "lost_trust" },
    ],
    after: over("Tea sent through the post each month", ["Have tea sent monthly", "Buy a single tin"], [4, 3, 2, 2], "maybe_later", "Big, plain headings", "The pale writing about cancelling", "Why print the important part so small?", "Put the twelve months in normal writing"),
  },
  "Priya Nair": {
    situation: "You drink green tea at work and your usual brand has gone up in price. A colleague shared this link.",
    moves: [
      { action: "click", on: "Teas", say: "Straight to the list", mood: "neutral" },
      { action: "hover", on: "Green Hollow", say: "‘Second flush kabusecha, umami-forward’. I drink green tea daily and I’m not sure what that tells me", mood: "confused", issue: "Tea descriptions use trade words" },
      { action: "click", on: "About", say: "Checking who these people are before I pay $19", mood: "neutral" },
      { action: "click", on: "Teas", say: "Picking dates on the tin, I like that. Back to the green one", mood: "interested" },
      { action: "click", on: "Add Green Hollow", say: "I’ll see what it comes to", mood: "neutral" },
      { action: "leave", say: "The basket says $14, the page said $19, and delivery is $9.50. I don’t trust this total", mood: "suspicious", issue: "Basket shows a different price from the tea page", leave: "lost_trust" },
    ],
    after: over("Sells single-origin loose tea from four farms, as tins or a subscription", ["Buy a tin", "Subscribe monthly", "Read about the farms"], [4, 3, 2, 2], "unlikely", "The picking date printed on every tin", "The basket price didn’t match", "The sums don’t add up in the basket", "Fix the basket price", ["kabusecha", "second flush"]),
  },
  "Carlos Mendoza": {
    situation: "You want a better black tea to serve at breakfast in your restaurant. You’re looking between orders.",
    moves: [
      { action: "click", on: "Find my tea", say: "OK, find my tea", mood: "neutral" },
      { action: "leave", say: "Button is broken. I have customers waiting", mood: "frustrated", issue: "Find my tea does nothing", leave: "broken" },
    ],
    after: over("A shop for tea in tins", ["Buy tea"], [4, 1, 3, 1], "no", "I understood it fast", "The main button does not work", "If the first button is broken, the order can be broken too", "Make the green button work"),
  },
  "Ingrid Solberg": {
    situation: "You need a thank-you present for a colleague who is retiring, and you would rather buy from a small company.",
    moves: [
      { action: "scroll_down", say: "Four farms, and they name the places. Good, clear writing", mood: "interested" },
      { action: "click", on: "About", say: "I’d like to know who runs it", mood: "interested" },
      { action: "click", on: "Teas", say: "Two sisters who visit every farm. I’m happy to buy here", mood: "delighted" },
      { action: "click", on: "Add Late Ember", say: "Caffeine-free is a safe choice for a present", mood: "interested" },
      { action: "type", on: "Email", text: "ingrid.solberg@example.com", say: "Delivery is dear, but it’s a present", mood: "neutral", issue: "Delivery cost appears only in the basket" },
      { action: "click", on: "Place order", say: "That’s the order in", mood: "interested" },
      { action: "leave", say: "All done", mood: "delighted", leave: "satisfied" },
    ],
    after: over("A small family business that sells loose tea from four farms", ["Buy tins of tea", "Subscribe", "Learn about the farms"], [5, 4, 4, 4], "act_now", "The page about the two sisters", "No way to add a gift note", "They say who they are and where the tea comes from", "Offer a gift note"),
  },
  "Kwame Asante": {
    situation: "Your sister wants to drink less coffee and asked you to find her something. You pay for data by the day.",
    moves: [
      { action: "click", on: "Teas", say: "Loads quickly. Let me see the prices", mood: "interested" },
      { action: "scroll_down", say: "Prices are right there, good", mood: "interested" },
      { action: "scroll_up", say: "Back up to the menu", mood: "neutral" },
      { action: "click", on: "Subscribe", say: "Monthly could work for her", mood: "neutral" },
      { action: "leave", say: "Cancel by post? Twelve months? That’s how they catch you", mood: "suspicious", issue: "Subscription locks people in for 12 months", leave: "lost_trust" },
    ],
    after: over("Tea delivered to your house in tins, once or every month", ["Buy one tin", "Subscribe"], [5, 3, 2, 2], "unlikely", "It opened fast on my phone", "Cancelling by post", "Nobody asks for a letter unless they hope you won’t send it", "Let people cancel online"),
  },
};
export const people = Object.keys(scripts);

export const answerKey = {
  name: "Larkmoor Tea", purpose: "Sells loose tea in tins, one at a time or as a monthly subscription.", audience: "People who drink tea at home or give it as a present.",
  features: [{ name: "Buy a tin of tea", primary: true }, { name: "Subscribe to a monthly tin", primary: true }, { name: "Get help choosing a tea", primary: false }, { name: "Read about the farms", primary: false }],
};
const find = (title: string, area: string, severity: string, detail: string, recommendation: string, effort: string, visitors: string[], evidence: [string, number][]) => ({ title, area, severity, detail, recommendation, effort, visitors, evidence: evidence.map(([visitor, step]) => ({ visitor, step: step - 1 })) });
export const analysis = {
  headline: "Everyone understood the shop, but almost everyone left before ordering",
  summary: "Visitors knew within a few seconds that this is a shop for loose tea in tins. Trouble started when they tried to buy. The main button on the home page does nothing, delivery is only mentioned in the basket, and the basket can show the wrong price. Fix the button and the basket first, then say what a subscription commits people to in normal-sized text.",
  understood: ["V01", "V02", "V03", "V04", "V05", "V06"],
  features: [{ feature: "Buy a tin of tea", visitors: ["V01", "V02", "V03", "V05", "V06"] }, { feature: "Subscribe to a monthly tin", visitors: ["V01", "V02", "V03", "V05", "V06"] }, { feature: "Get help choosing a tea", visitors: ["V01", "V04"] }, { feature: "Read about the farms", visitors: ["V03", "V05"] }],
  findings: [
    find("The main button does nothing", "navigation", "critical", "“Find my tea” is the largest button on the home page and nothing happens when it’s pressed. One visitor tried twice before moving on, and another left at once.", "Link it to a short quiz, or replace it with a link to the list of teas until the quiz exists.", "small", ["V01", "V04"], [["V01", 1], ["V04", 1]]),
    find("The basket shows the wrong price", "pricing", "critical", "A $19 tin appears in the basket as $14. The visitor who noticed stopped trusting the total and left.", "Show the chosen tea’s name and its own price in the basket.", "medium", ["V03"], [["V03", 6]]),
    find("Delivery is a surprise at the end", "pricing", "high", "Nothing mentions delivery until the basket adds $9.50, about two thirds of the price of a tin. One visitor left over it.", "Give the delivery price on the tea list and the home page, and consider free delivery from two tins.", "small", ["V01", "V03", "V05"], [["V01", 5], ["V05", 5]]),
    find("Subscription terms are hard to read and off-putting", "trust", "high", "The 12-month renewal and cancelling by post are printed in small, very pale text. Both visitors who read them left without subscribing.", "Put the terms beside the price in normal text, and let people cancel online.", "medium", ["V02", "V06"], [["V02", 3], ["V06", 5]]),
    find("Some teas are described in trade words", "content", "medium", "“Second flush kabusecha, umami-forward” meant little even to someone who drinks green tea every day.", "Describe the taste first, as the Morning Lark card does, and keep the grade for the details.", "small", ["V03"], [["V03", 2]]),
  ],
  strengths: [
    { title: "The first screen explains the shop", detail: "All six visitors could say what Larkmoor sells and how it arrives.", visitors: ["V01", "V02", "V03", "V04", "V05", "V06"] },
    { title: "The story behind it builds trust", detail: "Visitors who read about the sisters and the picking dates went back to buy.", visitors: ["V03", "V05"] },
  ],
  group_notes: ["Two of the three people on a phone pressed “Find my tea” first. On a laptop nobody did."],
  earlier: [], check_with_people: ["Would a lower delivery price change how many people finish an order?", "Would customers accept a subscription they can cancel at any time at a higher monthly price?"],
};
