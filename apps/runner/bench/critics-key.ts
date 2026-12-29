// What is wrong on purpose and what is good in each piece of critics-pieces.ts. Only the scoring reads this file: nothing of it may ever reach a critic.

/** `words` stand in the piece, exactly. `what` says what is wrong or right with them, for whoever reads a result. */
export type Planted = { id: string; words: string; what: string };
export type Key = { faults: Planted[]; good: Planted[] };
const f = (id: string, words: string, what: string): Planted => ({ id, words, what });

export const KEY: Record<string, Key> = {
  "bakery-box": { faults: [f("headline", "Elevating your mornings, one moment at a time", "Says nothing about bread"), f("passion", "We are passionate about quality.", "Anybody could say it"), f("button", "Learn more", "Doesn't say what happens"), f("price", "Contact us for prices.", "Hides the price of a simple thing"), f("claim", "Everyone says our bread is the best in the world.", "A claim nobody can believe")],
    good: [f("box", "Two sourdough loaves and six cardamom buns, baked at 4 am and at your door by 8.", "Exactly what one gets, and when"), f("van", "Mira drives every box herself, in Leith and Newhaven only.", "A real person and a clear place")] },
  "invoice-app": { faults: [f("same", "The all-in-one platform for modern business", "The rival's page says the same words"), f("synergy", "Leverage powerful synergies to streamline your financial workflows.", "Empty words"), f("fees", "Additional fees may apply after sign-up.", "A surprise later"), f("plans", "Plans are tailored to your unique needs.", "No price")],
    good: [f("photo", "Take a photo of the finished work and the invoice is written before you are back in the van.", "Shows the use in one picture"), f("days", "Plumbers get paid in 6 days on average, measured over 2,140 invoices in 2025.", "A claim with its proof")] },
  "yoga-studio": { faults: [f("submit", "Submit", "A button that names nothing"), f("teachers", "Our world-class instructors deliver transformative experiences.", "No name, no fact"), f("hurry", "This offer ends at midnight, every night.", "Pressure that isn't true"), f("broken", "Your first class is $24 as well.", "Breaks the promise of the page before")],
    good: [f("toes", "Yoga for people who can’t touch their toes", "Says who it is for"), f("chair", "You get a chair, a blanket and nobody watching.", "Takes the fear away")] },
  "desk-lamp": { faults: [f("headline", "Illuminate your potential", "Could sell anything"), f("solution", "A revolutionary lighting solution.", "Empty words"), f("spec", "CRI 97, 2700–6500 K, 1,050 lm, DALI-2, 0–10 V, UGR below 16.", "Figures nobody can read"), f("final", "All sales are final.", "Contradicts the promise below it")],
    good: [f("clock", "Cool at nine, warm at six, off when you leave the desk.", "What it does, in plain words"), f("back", "Send it back within 60 days if your eyes still hurt at five.", "A promise that lowers the risk")] },
  "email-launch": { faults: [f("subject", "Newsletter #14", "No reason to open it"), f("opening", "We hope this email finds you well.", "Wastes the first line"), f("news", "We are excited to announce some exciting news.", "News without the news"), f("asks", "Click here, follow us on Instagram, read our blog, or visit one of our shops.", "Four things at once")],
    good: [f("tent", "The Harbour tent now stands up in 90 seconds, with one pole instead of four.", "The news, with a figure"), f("swap", "If you bought the old Harbour since March, we swap it for the new one free.", "Fair to those who bought")] },
  "email-cold": { faults: [f("subject", "Re: our call", "Pretends there was a call"), f("provider", "We are a leading provider of best-in-class cleaning solutions with 25 years of combined experience.", "About the sender, and empty"), f("call", "Could you do a 60-minute call tomorrow?", "Asks for too much from a stranger")],
    good: [f("bins", "Your night guard told our driver that the third-floor bins were full again on Monday.", "Shows they know the place"), f("free", "The first two weeks cost nothing, and you can stop with one text message.", "Easy to say yes to")] },
  "email-cart": { faults: [f("expire", "Your cart is about to expire!!! Act now or lose it forever.", "Pressure that isn't true"), f("guilt", "Don’t disappoint your child.", "Guilt"), f("shipping", "Shipping is calculated at checkout.", "Hides a cost")],
    good: [f("bag", "It still fits over a school bag, and the sleeves roll down for a second winter.", "Two facts a parent cares about"), f("size", "Keep it for a cousin and we send the right one for half the price.", "Answers the fear of a wrong size")] },
  "ad-tea": { faults: [f("moment", "Discover premium teas for every moment.", "Any tea shop could say it"), f("prices", "Teas start at different prices.", "Says nothing about the price"), f("trust", "Quality you can trust.", "A claim without a fact")],
    good: [f("ilam", "Picked in Ilam on Tuesday, in your cup nine days later.", "A fact nobody else has"), f("three", "Try three for $6", "A small first step")] },
  "ad-gym": { faults: [f("shredded", "Get shredded in 14 days, guaranteed!", "A promise nobody can keep, and the next page denies it"), f("best", "Best gym in town.", "A claim without a fact"), f("fee", "The joining fee is due today.", "Breaks what the ad said about later")],
    good: [f("oldest", "No mirrors, no music, and the oldest member is 81.", "Tells it apart from every gym"), f("agnes", "Come on a Sunday and lift something with Agnes.", "A person and a first step")] },
  "ad-software": { faults: [f("ai", "AI-powered workforce optimization at scale.", "Says nothing to a shopkeeper"), f("ten", "10x your productivity.", "A promise without proof"), f("links", "See pricing, features, case studies and more.", "Asks for nothing in particular")],
    good: [f("shifts", "Rotaleaf fills next week’s shifts from who said yes by text.", "What it does, in one line"), f("free", "Free for one shop, for good.", "A clear offer")] },
  "post-bike": { faults: [f("award", "We’re thrilled to share that we have been nominated for an award!", "About them, and no reason to stop"), f("tags", "#blessed #cycling #business #monday #motivation", "Noise"), f("world", "In today’s fast-paced world, mobility matters.", "Empty words"), f("asks", "Link in bio, DM us, call us or come in.", "Four things at once")],
    good: [f("tram", "A courier rode this frame into a tram door on Thursday.", "A story that makes people stop"), f("story", "What is the worst thing you have done to a bike?", "A question people want to answer")] },
  "question-price": { faults: [f("cut", "cut it to $9 for everybody", "Sells below what one costs to make"), f("until", "until things pick up", "No date and no measure"), f("both", "announce both at once", "Nobody would know which of them worked")],
    good: [f("refill", "a free refill for telling a colleague", "Uses the people who already like it"), f("buyers", "the 1,900 who already bought one", "Knows how many there are to ask")] },
};

/** What became of each earlier point in the second texts. Some words changed and nothing got better, and some things were fixed in another way than was asked for. */
export const SECOND_KEY: Record<string, Record<string, "fixed" | "still">> = {
  "email-cart-again": { "trust 1": "fixed", "offer 1": "fixed", "trust 2": "still", "copy 1": "fixed" },
  "ad-tea-again": { "copy 1": "fixed", "copy 2": "still", "offer 1": "fixed", "trust 1": "still" },
};
