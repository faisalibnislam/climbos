// The Puck configuration for landing pages: which blocks exist, their fields
// and defaults. Used by the editor (client) and the public page (server
// <Render>), so it must not import anything server-only.
import type { Config, Fields, Slot } from "@puckeditor/core";
import type { CSSProperties } from "react";
import { consentWording, DEFAULT_THEME, inkFor, THEME_COLOR } from "@/lib/landing";
import {
  CallToAction,
  Faq,
  Features,
  Hero,
  ImageBlock,
  LivoformEmbed,
  Pricing,
  Testimonial,
  TextBlock,
  type CallToActionProps,
  type FaqProps,
  type FeaturesProps,
  type HeroProps,
  type ImageProps,
  type PricingProps,
  type TestimonialProps,
  type TextProps,
  type Tone,
} from "./blocks";
import { LeadForm, StaticLeadForm, type LeadFormProps } from "./lead-form";

/** Passed as Puck `metadata`: the page theme and, on the live page, where the form posts. */
/** business is the sender name (or workspace name) and address the postal address, as the form's consent wording uses them. */
/** publish: rendering the page's static HTML for the web (static-page.tsx), where forms post through the relay. */
export type PageMetadata = { theme?: string; business?: string; address?: string; ws?: string; page?: string; publish?: boolean };

type ColumnsProps = { layout: "1-1" | "1-2" | "2-1" | "1-1-1"; tone: Tone; one: Slot; two: Slot; three: Slot };
type LivoformProps = { formId: string; title: string; height: number };

type Components = {
  Hero: HeroProps;
  Features: FeaturesProps;
  Testimonial: TestimonialProps;
  Pricing: PricingProps;
  Faq: FaqProps;
  CallToAction: CallToActionProps;
  Image: ImageProps;
  Text: TextProps;
  Columns: ColumnsProps;
  LeadForm: LeadFormProps;
  Livoform: LivoformProps;
};

const tone = {
  type: "select",
  label: "Background",
  options: [
    { label: "White", value: "light" },
    { label: "Soft grey", value: "muted" },
    { label: "Theme colour", value: "accent" },
    { label: "Dark", value: "dark" },
  ],
} as const;

const anchor = { type: "text", label: "Anchor (for links like #contact)" } as const;
const yesNo = (label: string) =>
  ({
    type: "radio",
    label,
    options: [
      { label: "Show", value: true },
      { label: "Hide", value: false },
    ],
  }) as const;

const heroFields: Fields<HeroProps> = {
  eyebrow: { type: "text", label: "Small line above" },
  headline: { type: "textarea", label: "Headline", contentEditable: true },
  subheadline: { type: "textarea", label: "Subheadline", contentEditable: true },
  primaryLabel: { type: "text", label: "Main button" },
  primaryHref: { type: "text", label: "Main button link" },
  secondaryLabel: { type: "text", label: "Second button" },
  secondaryHref: { type: "text", label: "Second button link" },
  imageUrl: { type: "text", label: "Image URL (https)" },
  imageAlt: { type: "text", label: "Image description" },
  align: { type: "radio", label: "Alignment", options: [{ label: "Left", value: "left" }, { label: "Centre", value: "center" }] },
  tone,
};

export const pageConfig: Config<{ components: Components; root: { title?: string } }> = {
  categories: {
    sections: { title: "Sections", components: ["Hero", "Features", "Testimonial", "Pricing", "Faq", "CallToAction"] },
    content: { title: "Content", components: ["Text", "Image", "Columns"] },
    forms: { title: "Forms", components: ["LeadForm", "Livoform"] },
  },
  root: {
    fields: { title: { type: "text", label: "Page name (internal)" } },
    render: ({ children, puck }) => {
      const meta = (puck?.metadata ?? {}) as PageMetadata;
      const theme = meta.theme && THEME_COLOR.test(meta.theme) ? meta.theme : DEFAULT_THEME;
      const style = { "--accent": theme, "--accent-ink": inkFor(theme), colorScheme: "light" } as CSSProperties;
      return (
        <div style={style} className="min-h-full bg-white font-sans text-neutral-900 antialiased">
          {children}
        </div>
      );
    },
  },
  components: {
    Hero: {
      label: "Hero",
      fields: heroFields,
      defaultProps: {
        eyebrow: "",
        headline: "Say what you do in one line",
        subheadline: "Add a sentence about who it's for and why it's better.",
        primaryLabel: "Get started",
        primaryHref: "#contact",
        secondaryLabel: "",
        secondaryHref: "",
        imageUrl: "",
        imageAlt: "",
        align: "left",
        tone: "light",
      },
      render: (p) => <Hero {...p} />,
    },
    Features: {
      label: "Features grid",
      fields: {
        anchor,
        heading: { type: "text", label: "Heading", contentEditable: true },
        intro: { type: "textarea", label: "Intro" },
        columns: { type: "select", label: "Columns", options: [{ label: "2", value: "2" }, { label: "3", value: "3" }, { label: "4", value: "4" }] },
        tone,
        items: {
          type: "array",
          label: "Features",
          max: 12,
          arrayFields: { title: { type: "text", label: "Title" }, body: { type: "textarea", label: "Text" } },
          defaultItemProps: { title: "A benefit", body: "One or two sentences about it." },
          getItemSummary: (item) => item.title || "Feature",
        },
      },
      defaultProps: {
        anchor: "",
        heading: "Why choose us",
        intro: "",
        columns: "3",
        tone: "light",
        items: [
          { title: "Fast", body: "Explain the first benefit." },
          { title: "Friendly", body: "Explain the second benefit." },
          { title: "Fair", body: "Explain the third benefit." },
        ],
      },
      render: (p) => <Features {...p} />,
    },
    Testimonial: {
      label: "Testimonial",
      fields: {
        quote: { type: "textarea", label: "Quote", contentEditable: true },
        name: { type: "text", label: "Name" },
        role: { type: "text", label: "Role or source" },
        avatarUrl: { type: "text", label: "Photo URL (https)" },
        tone,
      },
      defaultProps: { quote: "They were brilliant from start to finish.", name: "Customer name", role: "", avatarUrl: "", tone: "muted" },
      render: (p) => <Testimonial {...p} />,
    },
    Pricing: {
      label: "Pricing",
      fields: {
        anchor,
        heading: { type: "text", label: "Heading" },
        intro: { type: "textarea", label: "Intro" },
        tone,
        plans: {
          type: "array",
          label: "Plans",
          max: 4,
          arrayFields: {
            name: { type: "text", label: "Name" },
            price: { type: "text", label: "Price" },
            period: { type: "text", label: "Per (e.g. /month)" },
            description: { type: "text", label: "Short description" },
            features: { type: "textarea", label: "What's included (one per line)" },
            ctaLabel: { type: "text", label: "Button" },
            ctaHref: { type: "text", label: "Button link" },
            highlighted: { type: "radio", label: "Highlight", options: [{ label: "Yes", value: true }, { label: "No", value: false }] },
          },
          defaultItemProps: { name: "Plan", price: "£0", period: "/month", description: "", features: "", ctaLabel: "Choose", ctaHref: "#contact", highlighted: false },
          getItemSummary: (item) => item.name || "Plan",
        },
      },
      defaultProps: {
        anchor: "pricing",
        heading: "Pricing",
        intro: "",
        tone: "light",
        plans: [
          { name: "Basic", price: "£29", period: "/month", description: "For getting started.", features: "One thing\nAnother thing", ctaLabel: "Choose Basic", ctaHref: "#contact", highlighted: false },
          { name: "Plus", price: "£59", period: "/month", description: "Most popular.", features: "Everything in Basic\nMore of it", ctaLabel: "Choose Plus", ctaHref: "#contact", highlighted: true },
        ],
      },
      render: (p) => <Pricing {...p} />,
    },
    Faq: {
      label: "FAQ",
      fields: {
        anchor,
        heading: { type: "text", label: "Heading" },
        tone,
        items: {
          type: "array",
          label: "Questions",
          max: 30,
          arrayFields: { question: { type: "text", label: "Question" }, answer: { type: "textarea", label: "Answer" } },
          defaultItemProps: { question: "A question people ask?", answer: "A short, clear answer." },
          getItemSummary: (item) => item.question || "Question",
        },
      },
      defaultProps: {
        anchor: "faq",
        heading: "Questions",
        tone: "light",
        items: [{ question: "A question people ask?", answer: "A short, clear answer." }],
      },
      render: (p) => <Faq {...p} />,
    },
    CallToAction: {
      label: "Call to action",
      fields: {
        anchor,
        heading: { type: "text", label: "Heading", contentEditable: true },
        body: { type: "textarea", label: "Text" },
        buttonLabel: { type: "text", label: "Button" },
        buttonHref: { type: "text", label: "Button link" },
        tone,
      },
      defaultProps: { anchor: "", heading: "Ready when you are", body: "", buttonLabel: "Get in touch", buttonHref: "#contact", tone: "accent" },
      render: (p) => <CallToAction {...p} />,
    },
    Image: {
      label: "Image",
      fields: {
        src: { type: "text", label: "Image URL (https)" },
        alt: { type: "text", label: "Description (for screen readers)" },
        caption: { type: "text", label: "Caption" },
        width: { type: "select", label: "Width", options: [{ label: "Narrow", value: "narrow" }, { label: "Wide", value: "wide" }, { label: "Full", value: "full" }] },
        tone,
      },
      defaultProps: { src: "", alt: "", caption: "", width: "wide", tone: "light" },
      render: ({ puck, ...p }) => <ImageBlock {...p} editing={puck.isEditing} />,
    },
    Text: {
      label: "Text",
      fields: {
        anchor,
        heading: { type: "text", label: "Heading" },
        body: { type: "textarea", label: "Text (blank line between paragraphs)" },
        align: { type: "radio", label: "Alignment", options: [{ label: "Left", value: "left" }, { label: "Centre", value: "center" }] },
        tone,
      },
      defaultProps: { anchor: "", heading: "", body: "Write something here.", align: "left", tone: "light" },
      render: (p) => <TextBlock {...p} />,
    },
    Columns: {
      label: "Columns",
      fields: {
        layout: {
          type: "select",
          label: "Layout",
          options: [
            { label: "Two equal", value: "1-1" },
            { label: "Narrow, wide", value: "1-2" },
            { label: "Wide, narrow", value: "2-1" },
            { label: "Three equal", value: "1-1-1" },
          ],
        },
        tone,
        one: { type: "slot", disallow: ["Columns", "Hero"] },
        two: { type: "slot", disallow: ["Columns", "Hero"] },
        three: { type: "slot", disallow: ["Columns", "Hero"] },
      },
      defaultProps: { layout: "1-1", tone: "light", one: [], two: [], three: [] },
      render: ({ layout, tone: t, one: One, two: Two, three: Three }) => {
        const grid = { "1-1": "md:grid-cols-2", "1-2": "md:grid-cols-[1fr_2fr]", "2-1": "md:grid-cols-[2fr_1fr]", "1-1-1": "md:grid-cols-3" }[layout] ?? "md:grid-cols-2";
        const bg = { light: "bg-white", muted: "bg-neutral-50", accent: "bg-[var(--accent)] text-[var(--accent-ink)]", dark: "bg-neutral-950 text-white" }[t] ?? "bg-white";
        // Blocks inside columns take the column background and drop the page-width padding.
        const cell = "min-w-0 [&_section>div]:px-0 [&_section>div]:py-4 [&_section]:bg-transparent [&_section]:text-inherit";
        return (
          <div className={bg}>
            <div className={`mx-auto grid w-full max-w-5xl gap-8 px-5 py-10 sm:px-8 ${grid}`}>
              <One className={cell} />
              <Two className={cell} />
              {layout === "1-1-1" ? <Three className={cell} /> : null}
            </div>
          </div>
        );
      },
    },
    LeadForm: {
      label: "Lead form",
      fields: {
        anchor,
        heading: { type: "text", label: "Heading" },
        intro: { type: "textarea", label: "Intro" },
        showName: yesNo("Name field"),
        showPhone: yesNo("Phone field"),
        showMessage: yesNo("Message field"),
        buttonLabel: { type: "text", label: "Button" },
        consentText: { type: "textarea", label: "Enquiry consent wording ({business} becomes your business name)" },
        marketingText: {
          type: "textarea",
          label: "Marketing tick box (optional; leave empty for none). Say who you are ({business}, {address}) and that people can unsubscribe",
        },
        privacyUrl: { type: "text", label: "Privacy notice link (https://, required)" },
        successMessage: { type: "textarea", label: "Thank-you message" },
        tone,
      },
      defaultProps: {
        anchor: "contact",
        heading: "Get in touch",
        intro: "",
        showName: true,
        showPhone: false,
        showMessage: true,
        buttonLabel: "Send",
        consentText: "I agree to {business} contacting me about my enquiry. I can ask them to stop at any time.",
        marketingText:
          "Yes, send me news and offers by email from {business}, {address}. I can unsubscribe at any time with the link in every email.",
        privacyUrl: "",
        successMessage: "Thanks, we'll be in touch soon.",
        tone: "muted",
      },
      render: ({ puck, id, ...p }) => {
        const meta = (puck?.metadata ?? {}) as PageMetadata;
        const consent = consentWording(p.consentText, meta.business || "us", meta.address);
        const marketing = p.marketingText?.trim() ? consentWording(p.marketingText, meta.business || "us", meta.address) : undefined;
        if (meta.publish) return <StaticLeadForm {...p} id={id} consent={consent} marketing={marketing} />;
        return (
          <LeadForm
            {...p}
            id={id}
            ws={meta.ws}
            page={meta.page}
            consent={consent}
            marketing={marketing}
            preview={puck.isEditing || !meta.ws || !meta.page}
          />
        );
      },
    },
    Livoform: {
      label: "Livoform form",
      fields: {
        formId: { type: "text", label: "Livoform form id" },
        title: { type: "text", label: "Title (for screen readers)" },
        height: { type: "number", label: "Height (px)", min: 240, max: 2000, step: 20 },
      },
      defaultProps: { formId: "", title: "Form", height: 640 },
      render: ({ puck, ...p }) => <LivoformEmbed {...p} editing={puck.isEditing} />,
    },
  },
};
