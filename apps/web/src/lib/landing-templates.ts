// Starting points for new landing pages. Each is an ordinary Puck document
// using the blocks in components/landing/puck-config.tsx.
import type { PageData } from "./landing";

export type TemplateKey = "blank" | "local_business" | "ecommerce_offer" | "saas_waitlist";

export const PAGE_TEMPLATES: { key: TemplateKey; label: string; hint: string; theme: string }[] = [
  { key: "local_business", label: "Local business", hint: "Services, reviews, opening FAQs and an enquiry form.", theme: "#1f5f8b" },
  { key: "ecommerce_offer", label: "Online store offer", hint: "One offer with a code, what's included and a sign-up for the next drop.", theme: "#b4462f" },
  { key: "saas_waitlist", label: "Software waitlist", hint: "Headline, features, pricing preview and a waitlist form.", theme: "#4f46e5" },
  { key: "blank", label: "Blank page", hint: "Start from nothing and add blocks yourself.", theme: "#2f3c29" },
];

const CONSENT = "I agree to {business} contacting me about my enquiry. I can ask them to stop at any time.";

let n = 0;
const id = (type: string) => `${type}-${(++n).toString(36)}`;
const TONE: Record<string, string> = { Testimonial: "muted", LeadForm: "muted", CallToAction: "accent" };
const block = (type: string, props: Record<string, unknown>) => ({ type, props: { id: id(type), tone: TONE[type] ?? "light", ...props } });

export function templateData(key: TemplateKey, business: string): PageData {
  n = 0;
  const name = business.trim() || "Your business";
  if (key === "local_business") {
    return {
      root: { props: { title: name } },
      content: [
        block("Hero", {
          eyebrow: "Trusted locally",
          headline: `${name}: friendly, reliable and close to home`,
          subheadline: "Book a visit in minutes. Clear prices, no surprises, and a team that answers the phone.",
          primaryLabel: "Get a free quote",
          primaryHref: "#contact",
          secondaryLabel: "",
          secondaryHref: "",
          imageUrl: "",
          imageAlt: "",
          align: "left",
          tone: "light",
        }),
        block("Features", {
          heading: "Why people choose us",
          intro: "",
          columns: "3",
          items: [
            { title: "Same-week appointments", body: "Most visits are booked within a few days." },
            { title: "Upfront pricing", body: "You get the price before we start. No hidden extras." },
            { title: "Fully insured", body: "Qualified, insured and happy to show the paperwork." },
          ],
        }),
        block("Testimonial", {
          quote: "Quick to reply, turned up on time and did a great job. We'll be using them again.",
          name: "A happy customer",
          role: "Google review",
          avatarUrl: "",
        }),
        block("Faq", {
          heading: "Questions people ask",
          items: [
            { question: "Which areas do you cover?", answer: "Tell visitors the towns or postcodes you serve." },
            { question: "When are you open?", answer: "List your opening hours here." },
            { question: "Do you offer free quotes?", answer: "Yes. Send the form below and we'll reply within one working day." },
          ],
        }),
        block("LeadForm", {
          anchor: "contact",
          heading: "Ask for a free quote",
          intro: "Tell us what you need and we'll get back to you within one working day.",
          showName: true,
          showPhone: true,
          showMessage: true,
          buttonLabel: "Send my enquiry",
          consentText: CONSENT,
          successMessage: "Thanks, we've got your message and will reply soon.",
        }),
      ],
    };
  }
  if (key === "ecommerce_offer") {
    return {
      root: { props: { title: name } },
      content: [
        block("Hero", {
          eyebrow: "This week only",
          headline: "20% off your first order",
          subheadline: `Use code WELCOME20 at checkout on ${name}. Free delivery over £40.`,
          primaryLabel: "Shop the offer",
          primaryHref: "#signup",
          secondaryLabel: "",
          secondaryHref: "",
          imageUrl: "",
          imageAlt: "",
          align: "center",
          tone: "accent",
        }),
        block("Features", {
          heading: "What you get",
          intro: "",
          columns: "3",
          items: [
            { title: "Made to last", body: "Say what makes your products worth it." },
            { title: "Free returns", body: "30 days to change your mind." },
            { title: "Fast delivery", body: "Dispatched within one working day." },
          ],
        }),
        block("Testimonial", {
          quote: "Lovely quality and it arrived the next day. Already ordered again.",
          name: "Verified buyer",
          role: "",
          avatarUrl: "",
        }),
        block("CallToAction", {
          heading: "Don't miss the next drop",
          body: "Leave your email and we'll tell you first when new stock lands.",
          buttonLabel: "Shop now",
          buttonHref: "#signup",
          tone: "dark",
        }),
        block("LeadForm", {
          anchor: "signup",
          heading: "Get early access",
          intro: "One email per drop. No spam.",
          showName: true,
          showPhone: false,
          showMessage: false,
          buttonLabel: "Sign me up",
          consentText: "I agree to {business} emailing me about new products and offers. I can unsubscribe at any time.",
          successMessage: "You're on the list. Watch your inbox.",
        }),
      ],
    };
  }
  if (key === "saas_waitlist") {
    return {
      root: { props: { title: name } },
      content: [
        block("Hero", {
          eyebrow: "Early access",
          headline: "The simplest way to get it done",
          subheadline: `${name} takes the busywork off your plate so your team can focus on what matters.`,
          primaryLabel: "Join the waitlist",
          primaryHref: "#waitlist",
          secondaryLabel: "See pricing",
          secondaryHref: "#pricing",
          imageUrl: "",
          imageAlt: "",
          align: "center",
          tone: "dark",
        }),
        block("Features", {
          heading: "Built for small teams",
          intro: "Everything you need, nothing you don't.",
          columns: "3",
          items: [
            { title: "Set up in minutes", body: "Connect your tools and you're ready." },
            { title: "Works where you work", body: "Email, chat and calendar in one place." },
            { title: "Private by default", body: "Your data stays yours. Export it any time." },
          ],
        }),
        block("Pricing", {
          anchor: "pricing",
          heading: "Simple pricing",
          intro: "Early members keep their launch price for life.",
          plans: [
            { name: "Starter", price: "£0", period: "/month", description: "For trying it out.", features: "1 user\nCore features\nCommunity support", ctaLabel: "Join the waitlist", ctaHref: "#waitlist", highlighted: false },
            { name: "Team", price: "£19", period: "/month", description: "For growing teams.", features: "Up to 10 users\nEverything in Starter\nPriority support", ctaLabel: "Join the waitlist", ctaHref: "#waitlist", highlighted: true },
          ],
        }),
        block("Faq", {
          heading: "FAQ",
          items: [
            { question: "When does it launch?", answer: "We're letting people in from the waitlist in small groups." },
            { question: "Will it cost anything?", answer: "There's a free plan. Paid plans start when you need more." },
          ],
        }),
        block("LeadForm", {
          anchor: "waitlist",
          heading: "Join the waitlist",
          intro: "We'll email you when your spot opens up.",
          showName: true,
          showPhone: false,
          showMessage: false,
          buttonLabel: "Join the waitlist",
          consentText: "I agree to {business} emailing me about early access and product news. I can unsubscribe at any time.",
          successMessage: "You're on the waitlist. We'll be in touch.",
        }),
      ],
    };
  }
  return { root: { props: { title: name } }, content: [] };
}
