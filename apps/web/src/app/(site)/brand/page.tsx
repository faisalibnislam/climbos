/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import { Swatch, Value } from "@/site/brand/copy";
import { GREENS, NEUTRALS, ratio, SIGNALS, triple, value } from "@/site/brand/colors";
import { Above, Beside, type Section } from "@/site/brand/nav";
import { Block, Caption, Lessons, Part, Rules, Shown, type Pin } from "@/site/brand/parts";
import { lengthOf, seconds } from "@/site/brand/score";
import { Curves, Stage } from "@/site/brand/stage";
import { cx, wrap } from "@/site/look";
import { Note, Patience, who } from "@/site/mock/people";
import { link } from "@/site/parts";
import { crumbs, Facts, meta, organization } from "@/site/seo";
import { icons } from "@/ui/icons";
import { Button, Grade, Icon, Tag } from "@/ui/kit";

export const metadata = meta("/brand");

const SECTIONS: Section[] = [
  { id: "overview", name: "Overview" }, { id: "voice", name: "Voice" }, { id: "logo", name: "Logo" }, { id: "colors", name: "Colors" }, { id: "typography", name: "Typography" },
  { id: "visual-language", name: "Visual language" }, { id: "motion", name: "Motion" }, { id: "applications", name: "In use" },
];
const FILES = { light: "/brand/climbos-logo.svg", dark: "/brand/climbos-logo-dark.svg", mono: "/brand/climbos-logo-mono.svg", mark: "/brand/climbos-mark.svg" };
/** The logo in one of its files, as wide as its height asks for. */
const Logo = ({ file = FILES.light, height, className }: { file?: string; height: number; className?: string }) => <img src={file} alt="climbOS" width={Math.round((height * 2939) / 512)} height={height} className={className} style={{ height, width: "auto" }} />;
const card = "overflow-hidden rounded-panel border border-line-2 bg-surface";

/** Where the logo stands today, each at the size it has there. */
const PLACES: { place: string; size: string; ground: string; file?: string; height: number; mark?: boolean }[] = [
  { place: "Website header", size: "22 px high", ground: "bg-surface", height: 22 }, { place: "Website footer", size: "22 px high", ground: "bg-ink", file: FILES.dark, height: 22 },
  { place: "App sidebar", size: "18 px high", ground: "bg-shell", height: 18 }, { place: "App on a phone", size: "16 px high", ground: "bg-shell", height: 16 },
  { place: "Sign-in, on the picture", size: "22 px high", ground: "grain bg-lime", height: 22 }, { place: "Email header", size: "30 px high", ground: "bg-lime", height: 30 },
];
const WORDS: [string, string][] = [
  ["simulated visitors", "Who takes a test. Never customers, reviewers or testers."], ["test", "One run with a group of people."], ["report", "What you get, with a grade and the fixes."],
  ["the fix", "What to change. Buttons say “Copy the fix”."], ["credits", "What tests are paid with. There’s no subscription."], ["Marketing critics", "The second tool: specialists who judge, kept apart from visitors who try."],
];
type Style = { name: string; say: string; look: string; size: string; phone?: string; more: string; use: string };
const SITE: Style[] = [
  { name: "Page headline", say: "You can’t see your own website for the first time twice", look: "font-display text-[44px] leading-[47px] tracking-[-0.035em] sm:text-[74px] sm:leading-[77px]", size: "74 / 77", phone: "44 / 47", more: "Regular 400, tracking −0.035 em", use: "The top of an inner page. The home page goes from 44 to 96 px" },
  { name: "Section headline", say: "Put it in front of people today", look: "huge", size: "68 / 71", phone: "42 / 45", more: "Regular 400, tracking −0.035 em", use: "Sections of the home page" },
  { name: "Smaller headline", say: "Nobody sees the page the way you do", look: "font-display text-[36px] leading-[38px] tracking-[-0.03em] sm:text-[52px] sm:leading-[54px]", size: "52 / 54", phone: "36 / 38", more: "Regular 400, tracking −0.03 em", use: "Sections of inner pages, like the ones here" },
  { name: "Title", say: "We leave no mess", look: "font-display text-site-title", size: "22 / 28", more: "Medium 500, tracking −0.015 em", use: "Steps, rules and footer lists" },
  { name: "Lead", say: "climbOS sends simulated visitors to your website, email, video or song.", look: "text-site-lede", size: "18 / 28", more: "Inter 400, tracking −0.005 em", use: "The lines under a headline" },
  { name: "Text", say: "climbOS finds problems. It doesn’t forecast revenue.", look: "text-[17px] leading-7", size: "17 / 28", more: "Inter 400", use: "Running text" },
  { name: "Button", say: "Read an example report", look: "text-[15px] leading-5 font-medium", size: "15 / 20", more: "Inter 500, in a button 44 px high", use: "Every button with words" },
];
const APP: Style[] = [
  { name: "Page title", say: "Marketing critics", look: "text-page-title", size: "22 / 28", more: "Inter 600, tracking −0.02 em", use: "The top of a page" },
  { name: "Section title", say: "Fix these first", look: "text-[16px] leading-[22px] font-semibold", size: "16 / 22", more: "Inter 600", use: "Panels and cards" },
  { name: "Interface", say: "Nora is gone for three pages in the engine room", look: "text-[14px] leading-5", size: "14 / 20", more: "Inter 400, or 500 on controls", use: "Buttons, lists, tables" },
  { name: "Helper text", say: "Test websites that are yours or that you have permission to test.", look: "text-[13px] leading-[18px] text-fg-2", size: "13 / 18", more: "Inter 400", use: "Notes and dates" },
  { name: "Figure", say: "75 of 100", look: "text-figure tabular-nums", size: "28 / 31", more: "Inter 600, figures of equal width", use: "Grades and counts" },
  { name: "Code", say: "climbos.app/brand", look: "font-mono text-code", size: "12 / 18", more: "The device’s own monospace", use: "Addresses and values" },
];
const Styles = ({ list }: { list: Style[] }) => <ul className="border-t border-line-2">{list.map((s) => <li key={s.name} className="grid gap-x-10 gap-y-3 border-b border-line-2 py-6 xl:grid-cols-[minmax(0,1fr)_250px]"><p className={cx("min-w-0 self-center text-balance", s.look)}>{s.say}</p><div className="self-center text-ui"><p className="font-medium">{s.name}</p><p className="tabular-nums text-fg-2">{s.size} px{s.phone && `, on phones ${s.phone}`}</p><p className="text-fg-2">{s.more}</p><p className="text-fg-2">{s.use}</p></div></li>)}</ul>;

/** Pairs of words and ground that are used together. */
const PAIRS: { name: string; words: string; ground: string; say: string }[] = [
  { name: "Lime ink on lime", words: value("lime-ink"), ground: value("lime"), say: "Request an invitation" }, { name: "White on lime ink", words: "#ffffff", ground: value("lime-ink"), say: "Set a new password" },
  { name: "Ink on white", words: value("fg"), ground: "#ffffff", say: "Fix these first" }, { name: "Second ink on white", words: value("fg-2"), ground: "#ffffff", say: "Who visits when you test" },
  { name: "Sage on lime wash", words: value("sage"), ground: value("lime-soft"), say: "Did what they came for" }, { name: "Lime on night green", words: value("lime"), ground: "#171f13", say: "Read the whole report" },
  { name: "Amber on its wash", words: value("amber"), ground: value("amber-soft"), say: "Medium" }, { name: "Red on its wash", words: value("red"), ground: value("red-soft"), say: "Critical" },
];
const HILLS: { tone: string; name: string; use: string; hexes: string[] }[] = [
  { tone: "lime", name: "Lime", use: "The usual one: the home page, sign-in, most pages", hexes: ["#c3ef88", "#b3e273", "#94c256", "#5c7f33", "#2f3c29"] }, { tone: "dawn", name: "Dawn", use: "Emails, shops, prices and critics", hexes: ["#fde6d3", "#f8cfa8", "#efae78", "#94c256", "#4d6043"] },
  { tone: "mist", name: "Mist", use: "People, ads, agencies and questions", hexes: ["#dcecee", "#c3dde0", "#93bfc4", "#5f959d", "#2f4f4a"] }, { tone: "night", name: "Night", use: "Dark bands between light sections", hexes: ["#171f13", "#24321c", "#1e2a17", "#1a2414", "#141b10"] },
];
const ICONS: (keyof typeof icons)[] = ["globe", "envelope", "bullhorn", "film", "headphones", "book-open", "lightbulb", "basket-shopping", "users", "message", "arrow-pointer", "circle-exclamation", "copy", "calendar-clock", "sliders", "sparkles"];
const OBJECTS: [string, string][] = [["cart-abandonment-reasons", "Why carts get abandoned"], ["emails", "Emails"], ["checklists", "Checklists"], ["glossary", "Glossary"]];
const HOME: Pin[] = [{ at: [20, 3.4], say: "The logo stands in a white bar that hangs from the top of the window, so it has the same ground on every page." }, { at: [51.5, 22.5], say: "One headline in Reckless Neue, in one color. The line under it says what happens in plain words." }, { at: [61.5, 49], say: "The hill explains the product. Each person stands on the step where they gave up." }];
const REPORT: Pin[] = [{ at: [98.6, 24], say: "The grade’s color follows its letter, and the number stands below it, so color is never the only sign." }, { at: [31.5, 21], say: "A report’s headline is set in Reckless Neue. Everything you work with is in Inter." }, { at: [98.6, 48], say: "Lime marks the next step: test again, or copy the fix." }];
const EMAIL: Pin[] = [{ at: [45, 8], say: "30 px logo on the picture’s own sky, so the two run together." }, { at: [73, 34], say: "One small object from the subject of the email, standing on the terraces." }, { at: [48, 65], say: "One dark button. Corners are 8 px here as well." }];

export default function Brand() {
  const tone = (t: string) => value(t), on = (hex: string) => (ratio("#ffffff", hex) >= 4.5 ? "#ffffff" : ratio("#1e2719", hex) >= 4.5 ? "#1e2719" : "#000000");
  return (
    <>
      <Facts data={[organization, crumbs([["Brand", "/brand"]])]} />
      <section id="top" tabIndex={-1} aria-label="climbOS brand" className="grain relative -mt-15 bg-lime text-lime-ink outline-none">
        <img src="/site/hills/top.webp" alt="" width={1900} height={420} className="absolute inset-x-0 bottom-0 h-[260px] w-full object-cover object-bottom [mask-image:linear-gradient(transparent,#000_40%)] sm:h-[330px]" />
        <div className={cx(wrap, "relative pb-16 pt-30 text-center sm:pb-24 sm:pt-36")}>
          <h1 className="mx-auto max-w-[18ch] font-display text-[44px] leading-[47px] tracking-[-0.035em] text-balance sm:text-[74px] sm:leading-[77px]">How climbOS looks, sounds and moves</h1>
          <p className="mx-auto mt-6 max-w-[40rem] text-[18px] leading-7 text-pretty">climbOS sends simulated visitors to your website, email, video or song. You see where they give up, why, and what to fix first. This page is for everyone who designs, writes or builds with its brand.</p>
          <div className="lifted mx-auto mt-12 grid min-h-[190px] max-w-[960px] place-items-center p-8 sm:mt-14 sm:min-h-[340px]"><img src={FILES.light} alt="The climbOS logo: three rounded steps climbing through a green square, then the name in a high-contrast serif" width={2939} height={512} className="h-auto w-[min(100%,660px)]" /></div>
        </div>
      </section>

      <Above list={SECTIONS} />
      <div className={cx(wrap, "grid gap-16 pb-24 pt-10 sm:pb-32 lg:grid-cols-[176px_minmax(0,1fr)] lg:pt-20")}>
        <Beside list={SECTIONS} />
        <div className="min-w-0 space-y-20 sm:space-y-28">

          <Part id="overview" title="Overview" intro="You can’t see your own website for the first time twice. climbOS lends you people who can.">
            <Block title="One product, two tools" note="They share an account and a look, and their results are never mixed.">
              <dl className="grid gap-4 md:grid-cols-2">
                {([["Visitor tests", "Simulated people use your website, read your email, watch your video or hear your song, and say where they stopped. You get a graded report with the worst problem first."], ["Marketing critics", "Simulated specialists in positioning, pricing, copy and brand read your page, ad or email, quote your own words and say what to change first."]] as const).map(([t, d]) => <div key={t} className={cx(card, "p-6")}><dt className="font-display text-[26px] leading-8 tracking-[-0.02em]">{t}</dt><dd className="mt-2 text-[16px] leading-[26px] text-fg-2">{d}</dd></div>)}
              </dl>
            </Block>
            <Block title="Who it serves"><p className="max-w-[42rem] text-[17px] leading-7">Agencies, online shops and marketing teams, and anyone with something to put in front of people. climbOS is made by Space Cherries LLC, a small software company in Alexandria, Virginia.</p></Block>
            <Block title="The name">
              <div className={cx(card, "grid items-center gap-x-10 gap-y-4 p-6 sm:grid-cols-2 sm:p-8")}><p className="font-display text-[36px] leading-10 tracking-[-0.03em] sm:text-[46px] sm:leading-[50px]">climbOS finds<br />problems.</p><p className="max-w-[26rem] text-[16px] leading-[26px] text-fg-2">A small c and a capital OS, also at the start of a sentence and in headlines. Addresses are all lowercase: climbos.app.</p></div>
            </Block>
          </Part>

          <Part id="voice" title="Voice" intro="Plain, short and friendly, like a helpful colleague. Say what happens, and say what climbOS can’t do.">
            <Block title="The website speaks to someone deciding">
              <ul className="grid gap-4 md:grid-cols-3">{([["See where people give up, before real people do", "Home page. The promise, from the visitor’s side."], ["Find out if they’d open it, before you press send", "Email tests. A moment the reader knows."], ["Pay for tests, when you test", "Prices. The whole offer in six words."]] as const).map(([t, d]) => <li key={t} className="grain flex flex-col rounded-panel bg-lime-soft p-6"><p className="font-display text-[27px] leading-8 tracking-[-0.025em] text-balance">{t}</p><p className="mt-auto pt-6 text-ui text-fg-2">{d}</p></li>)}</ul>
            </Block>
            <Block title="The app speaks to someone working" note="Labels are in sentence case and name what happens next. A message says what is wrong and what to do.">
              <dl className="border-t border-line-2">
                {([["Buttons", <span key="b" className="flex flex-wrap gap-2"><Button kind="primary" tabIndex={-1}>Test again</Button><Button icon="copy" tabIndex={-1}>Copy the fix</Button><Button tabIndex={-1}>Mark as fixed</Button></span>], ["Headings", "What needs you"], ["Guidance", "An address is enough. The rest is filled in for you."], ["Asking for something", "Type the website’s address."], ["What works", "One line told viewers that something is wrong with this ferry."]] as const).map(([t, d]) => <div key={t} className="grid gap-1.5 border-b border-line-2 py-4 sm:grid-cols-[180px_1fr] sm:items-center"><dt className="text-[14px] text-fg-2">{t}</dt><dd className="text-[15px] leading-6">{d}</dd></div>)}
              </dl>
            </Block>
            <Block title="Words we use"><dl className="grid gap-x-12 gap-y-6 sm:grid-cols-2">{WORDS.map(([t, d]) => <div key={t}><dt className="font-display text-site-title">{t}</dt><dd className="mt-1 text-[15px] leading-6 text-fg-2">{d}</dd></div>)}</dl></Block>
            <Block title="What we never leave out">
              <div className="grid gap-4 md:grid-cols-2">{([["We say they’re simulated", "On this site, in every report and in reports with someone else’s logo. A simulated person is never a customer, a review or a testimonial."], ["We don’t promise sales", "climbOS finds problems. It doesn’t forecast revenue."]] as const).map(([t, d]) => <div key={t} className="rounded-panel bg-surface-2 p-6"><p className="font-display text-site-title">{t}</p><p className="mt-2 text-[15px] leading-6 text-fg-2">{d}</p></div>)}</div>
              <Caption>These are two of the five rules on the <Link href="/about" className={link}>About page</Link>.</Caption>
            </Block>
          </Part>

          <Part id="logo" title="Logo" intro="Three rounded steps climb from the lower left to the upper right of a green square. The same steps carry the hills on every page.">
            <Block title="The files">
              <ul className="grid gap-4 md:grid-cols-2">
                {([["Logo for light grounds", FILES.light, "bg-surface", "White, the app’s grey, and lime"], ["Logo for dark grounds", FILES.dark, "bg-ink", "The footer and the dark theme. Only the name changes color"], ["Mark", FILES.mark, "bg-surface-2", "On its own where the name is already nearby, as in the sign-in picture"], ["One color", FILES.mono, "bg-surface", "Black, with the steps cut out. The website and the app don’t use it today"]] as const).map(([t, file, ground, d]) => (
                  <li key={t} className={card}>
                    <div className={cx("grid h-[200px] place-items-center border-b border-line-2 px-8", ground)}><img src={file} alt={t} width={file === FILES.mark ? 104 : 320} height={file === FILES.mark ? 104 : 56} loading="lazy" className={file === FILES.mark ? "size-[104px]" : "h-auto w-[min(100%,320px)]"} /></div>
                    <div className="p-5"><h4 className="text-[15px] font-medium">{t}</h4><p className="mt-1 text-[14px] leading-[22px] text-fg-2">{d}</p><p className="mt-1"><Value text={file} name="the file’s address" /></p></div>
                  </li>))}
              </ul>
            </Block>
            <Block title="Real sizes" note="These are the sizes in use, drawn one to one. They describe where the logo is today and aren’t a minimum.">
              <ul className="grid gap-px overflow-hidden rounded-panel border border-line-2 bg-line-2 sm:grid-cols-2 xl:grid-cols-3">
                {PLACES.map((p) => <li key={p.place} className="flex flex-col bg-surface"><div className={cx("flex h-24 items-center px-6", p.ground)}><Logo file={p.file} height={p.height} /></div><p className="px-6 py-3 text-ui"><span className="font-medium">{p.place}</span><span className="block text-fg-2">{p.size}</span></p></li>)}
              </ul>
              <ul className="mt-4 flex flex-wrap items-end gap-x-10 gap-y-6 rounded-panel border border-line-2 bg-surface p-6">
                {([["/icon.png", 16, "Browser tab, 16 px"], ["/icon.png", 32, "Browser tab on a sharp screen, 32 px"], ["/apple-icon.png", 60, "Phone home screen, 60 px"]] as const).map(([src, size, t]) => <li key={t} className="flex items-center gap-3"><img src={src} alt="" width={size} height={size} loading="lazy" style={{ borderRadius: src === "/apple-icon.png" ? 13 : 0 }} /><span className="text-ui text-fg-2">{t}</span></li>)}
              </ul>
            </Block>
            <Block title="Proportions" note="Measured in the file. Everything is a share of the mark’s height, so it holds at any size.">
              <div className={cx(card, "px-5 pb-6 pt-14 sm:px-12 sm:pt-20")}>
                <div className="relative">
                  <img src={FILES.light} alt="The logo with its measures marked A to E" width={2939} height={512} loading="lazy" className="block h-auto w-full" />
                  {/* Lengths along the top: the mark, the gap, the name. */}
                  {([["A", 0, 17.23], ["B", 17.23, 3.62], ["C", 20.85, 79.15]] as const).map(([n, x, w]) => <span key={n} aria-hidden="true" className="absolute -top-4 h-2 border-x border-t border-sage" style={{ left: `${x}%`, width: `${w}%` }}><span className="absolute bottom-full left-1/2 mb-1 -translate-x-1/2 text-ui font-medium text-sage">{n}</span></span>)}
                  <span aria-hidden="true" className="absolute border-l border-t border-dashed border-[#a12f4b]" style={{ left: 0, top: "1.1%", width: "3.84%", height: "22%" }}><span className="absolute right-full top-0 mr-1 text-ui font-medium text-red sm:mr-2">D</span></span>
                  <span aria-hidden="true" className="absolute left-0 right-0 border-t border-dashed border-sage" style={{ top: "97.3%" }}><span className="absolute left-full ml-1 -translate-y-1/2 text-ui font-medium text-sage sm:ml-2">E</span></span>
                </div>
                <dl className="mt-10 grid gap-x-8 gap-y-3 text-[14px] leading-[22px] sm:grid-cols-2 xl:grid-cols-3">
                  {([["A", "Mark", "100% high and wide"], ["B", "Gap", "21%"], ["C", "Name", "459% wide"], ["D", "Corner of the mark", "22%"], ["E", "Line the letters stand on", "3% above the foot of the mark"], ["", "Whole logo", "5.74 times as wide as it is high"]] as const).map(([n, t, d]) => <div key={t} className="flex gap-3"><dt className="flex gap-3 font-medium"><span className="w-3 text-sage">{n}</span>{t}</dt><dd className="text-fg-2">{d}</dd></div>)}
                </dl>
              </div>
              <Caption>The file has no empty border: the dot of the i touches its top edge and the S its right one. Any space around the logo comes from the layout. The separate file of the mark has tighter corners, 12.5% of its height.</Caption>
            </Block>
            <Block title="Space around it, in the website header" note="Drawn at twice its size. The shaded parts are the header’s own space.">
              <div className="overflow-hidden rounded-panel border border-line-2 bg-lime-soft px-4 pb-10 sm:px-10">
                <div className="relative h-[120px] overflow-hidden rounded-b-[24px] border border-t-0 border-line-2 bg-surface">
                  <span aria-hidden="true" className="absolute inset-y-0 left-0 grid w-10 place-items-center bg-lime/45 text-ui font-medium tabular-nums">20</span><span aria-hidden="true" className="absolute left-10 top-0 grid h-[38px] w-[253px] place-items-center bg-lime/45 text-ui font-medium tabular-nums">19</span><span aria-hidden="true" className="absolute bottom-0 left-10 grid h-[38px] w-[253px] place-items-center bg-lime/45 text-ui font-medium tabular-nums">19</span>
                  <img src={FILES.light} alt="The logo in the website header, with 20 pixels to its left and 19 above and below" width={253} height={44} loading="lazy" className="absolute left-10 top-[38px] h-[44px] w-[253px] max-w-none" />
                </div>
              </div>
              <Caption>The logo is 22 px high in a bar of 60 px. That leaves 19 px above and below it, and 20 px to its left, or 16 px on phones.</Caption>
            </Block>
          </Part>

          <Part id="colors" title="Colors" intro="Greens from new leaves to night. They climb from the logo’s lime to the footer’s dark green, and one warm grey family does the quiet work.">
            <Block title="The greens" note="Press a step to copy its value.">
              <div className="flex flex-col gap-1.5 md:h-[400px] md:flex-row md:items-end md:gap-0">
                {GREENS.map((g, n) => <Swatch key={g.token} hex={g.hex} name={g.name} className={cx("min-h-20 p-4 max-md:w-full max-md:rounded-control md:h-(--up) md:flex-1 md:rounded-tl-[20px] md:px-3.5 md:pt-5 xl:px-4.5", n === GREENS.length - 1 && "md:rounded-tr-panel")} style={{ color: on(g.hex), "--up": `${148 + n * 42}px` } as React.CSSProperties}><span className="text-[15px] font-medium leading-5">{g.name}</span></Swatch>)}
              </div>
              <div className="mt-8 overflow-x-auto"><table className="w-full min-w-[680px] text-left text-[14px] leading-5"><thead className="text-ui text-fg-2"><tr className="border-b border-line-2">{["Color", "Hex", "RGB", "Token", "Where it’s used"].map((t) => <th key={t} scope="col" className="py-2 pr-5 font-normal">{t}</th>)}</tr></thead><tbody>{GREENS.map((g) => <tr key={g.token} className="border-b border-line-2"><th scope="row" className="whitespace-nowrap py-2 pr-5 font-medium"><span aria-hidden="true" className="mr-2.5 inline-block size-4 rounded-tiny border border-line-2 align-[-3px]" style={{ background: g.hex }} />{g.name}</th><td className="pr-5"><Value text={g.hex} name={g.name} /></td><td className="whitespace-nowrap pr-5 font-mono text-code">{triple(g.hex)}</td><td className="whitespace-nowrap pr-5 font-mono text-code">{g.token}</td><td className="py-2 text-fg-2">{g.use}</td></tr>)}</tbody></table></div>
            </Block>
            <Block title="Quiet colors, light and dark" note="The app follows the device’s theme, or the one a person picks. The website is always light. Inks and lines are one color with an opacity.">
              <div className="grid gap-4 lg:grid-cols-2">
                {(["light", "dark"] as const).map((t) => <div key={t} className={cx(t === "dark" ? "theme-dark" : "theme-light", "overflow-hidden rounded-panel border border-line-2 bg-surface text-fg")}><h4 className="border-b border-line-2 px-5 py-3.5 text-[15px] font-medium">{t === "dark" ? "Dark" : "Light"}</h4><ul className="px-5 py-1.5">{NEUTRALS.map(([name, token, use]) => { const v = value(token, t); return <li key={token} className="flex flex-wrap items-center gap-x-3 border-b border-line py-1.5 last:border-0"><span aria-hidden="true" className="size-7 shrink-0 rounded-chip border border-line-3" style={{ background: v }} /><span className="min-w-0 flex-1 text-[14px] leading-5"><span className="font-medium">{name}</span><span className="block text-ui text-fg-2">{use}</span></span><span className="max-sm:w-full max-sm:pl-10"><Value text={v} name={`${name}, ${t}`} /></span></li>; })}</ul></div>)}
              </div>
            </Block>
            <Block title="Colors that mean something" note="These say how something went and aren’t used for decoration. Each has words in the strong color on a pale wash of it, and always comes with a letter or a word.">
              <ul className="grid gap-4 sm:grid-cols-2">{SIGNALS.map(([name, strong, wash, use]) => <li key={name} className="rounded-panel p-5" style={{ background: tone(wash), color: tone(strong) }}><p className="text-[16px] font-semibold">{name}</p><p className="mt-1 text-[14px] leading-[22px]">{use}</p><p className="mt-3 flex flex-wrap gap-x-5"><Value text={tone(strong)} name={`${name}, words`} /><Value text={tone(wash)} name={`${name}, wash`} /></p></li>)}</ul>
              <div className="mt-5 flex flex-wrap items-center gap-3">{["A", "B", "C", "D", "F"].map((l) => <Grade key={l} letter={l} size={44} />)}<Tag text="Critical" icon="circle-exclamation" tone="red" /><Tag text="Medium" tone="amber" /><Tag text="Low" /></div>
            </Block>
            <Block title="Pairs that work together" note="Contrast as WCAG measures it. Text needs 4.5, and large text or icons need 3.">
              <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{PAIRS.map((p) => <li key={p.name}><div className="grid h-28 place-items-center rounded-panel border border-line-2 px-4 text-center text-[17px] font-medium leading-6" style={{ background: p.ground, color: p.words }}>{p.say}</div><p className="mt-2.5 flex justify-between gap-3 text-ui"><span>{p.name}</span><span className="font-medium tabular-nums">{(Math.floor(ratio(p.words, p.ground) * 10) / 10).toFixed(1)}</span></p></li>)}</ul>
            </Block>
          </Part>

          <Part id="typography" title="Typography" intro="Reckless Neue says the one thing that matters on a page. Inter does everything else.">
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="grain flex min-h-[340px] flex-col rounded-panel bg-lime p-6 text-lime-ink sm:p-8"><p className="font-display text-[150px] leading-[130px] tracking-[-0.04em] sm:text-[190px] sm:leading-[160px]">Ag</p><div className="mt-auto pt-8"><h3 className="font-display text-[26px] leading-8">Reckless Neue</h3><p className="mt-1 max-w-[30rem] text-[15px] leading-6">Regular 400 for headlines, Medium 500 for small titles. Used on the website, in emails and for the headline of a report. Until it loads, and where it can’t, Georgia stands in. It’s a licensed typeface, so its files aren’t offered here.</p></div></div>
              <div className="flex min-h-[340px] flex-col rounded-panel border border-line-2 bg-surface p-6 sm:p-8"><p className="text-[150px] font-medium leading-[130px] tracking-[-0.05em] sm:text-[190px] sm:leading-[160px]">Ag</p><div className="mt-auto pt-8"><h3 className="text-[22px] font-semibold leading-8 tracking-[-0.02em]">Inter</h3><p className="mt-1 max-w-[30rem] text-[15px] leading-6 text-fg-2">A variable font, used from 400 to 600, with the alternates cv11 and ss01. All text, controls and numbers. The device’s system font stands in for it. Inter is free under the SIL Open Font License.</p></div></div>
            </div>
            <Block title="On the website" note="Sizes are type size and line height."><Styles list={SITE} /></Block>
            <Block title="In the app"><Styles list={APP} /></Block>
            <Block title="How it’s set"><Rules list={["Headlines are one color, in sentence case, without a period.", "Inter’s figures have equal widths wherever numbers stand under each other.", "Lines of text stop at about 72 characters.", "Nothing is set in all capitals."]} /></Block>
          </Part>

          <Part id="visual-language" title="Visual language" intro="A hillside with steps. People climb it, and stop where something stopped them.">
            <Block title="Terraces" note="Four hills stand behind each other, lit from the upper left, with the logo’s rounded steps. Light and shade are laid down as single dots, so there’s no smooth gradient in them.">
              <ul className="grid gap-4 sm:grid-cols-2">{HILLS.map((h) => <li key={h.tone} className={card}><img src={`/site/hills/${h.tone}.webp`} alt={`Terraces in the ${h.name} colors`} width={1400} height={900} loading="lazy" decoding="async" className="block h-auto w-full" /><div className="flex h-3" aria-hidden="true">{h.hexes.map((c) => <span key={c} className="flex-1" style={{ background: c }} />)}</div><p className="px-5 py-4 text-[15px] font-medium leading-5">{h.name}<span className="mt-1 block text-[14px] font-normal leading-[22px] text-fg-2">{h.use}</span></p></li>)}</ul>
            </Block>
            <Block title="Three details">
              <ul className="grid gap-4 md:grid-cols-3">
                <li><div className="grain h-44 rounded-panel bg-lime [background-size:440px_440px]!" /><Caption>Grain. Fine dots over flat lime and white, so large areas don’t look empty. Shown at twice its size.</Caption></li>
                <li><div className="grid h-44 place-items-center overflow-hidden rounded-panel bg-[#5c7f33]"><svg viewBox="0 0 320 176" aria-hidden="true" className="size-full"><path d="M0 146H64Q92 146 92 118V116Q92 88 120 88H178Q206 88 206 60V58Q206 30 234 30H320" fill="none" stroke="#fff" strokeWidth="5" className="trail" /></svg></div><Caption>Trail. White dots, one every 15 px, along the front of the steps. It shows the way up.</Caption></li>
                <li><div className="relative h-44 overflow-hidden rounded-panel"><img src="/site/hills/mist.webp" alt="" width={1400} height={900} loading="lazy" className="size-full object-cover" /><span className="absolute -bottom-px left-0 h-9 w-[46%] rounded-tr-[28px] bg-white" /></div><Caption>White step. The page below a picture begins as one more terrace, 36 px high with a 28 px corner.</Caption></li>
              </ul>
            </Block>
            <Block title="People" note="Every simulated visitor has a face, a name and an age. The ring is the patience they have left: green, then orange under 60, then red under 35.">
              <div className="flex flex-wrap items-center gap-x-10 gap-y-7 rounded-panel bg-surface-2 p-6 sm:p-8">
                {([["Ingrid Solberg", 82], ["Kwame Asante", 48], ["Carlos Mendoza", 14]] as const).map(([n, left]) => <figure key={n} className="flex items-center gap-3"><Patience face={who(n).face} left={left} size={62} /><figcaption className="text-ui"><span className="font-medium">{n}</span><span className="block text-fg-2">{left} of 100 left</span></figcaption></figure>)}
                <Note name="Maya Thompson" say="Delivery is $9.50? On a $14 tin? No" className="max-w-[340px]" />
              </div>
              <Caption>What people say is short, in their own words, and set in Reckless Neue. These people don’t exist, and we wrote their words for the <Link href="/sample" className={link}>example report</Link>.</Caption>
            </Block>
            <Block title="Objects" note="Articles and resources open with one object that stands on a terrace: rounded, a little toy-like, in the brand’s greens and warm tones.">
              <ul className="grid grid-cols-2 gap-4 xl:grid-cols-4">{OBJECTS.map(([file, t]) => <li key={file}><img src={`/blog/${file}-s.webp`} alt={`Drawing for ${t}`} width={640} height={360} loading="lazy" className="aspect-[4/3] w-full rounded-panel object-cover" /><p className="mt-2 text-ui text-fg-2">{t}</p></li>)}</ul>
            </Block>
            <Block title="Icons" note="Font Awesome 7 Sharp Regular, one color, usually 13 to 16 px. An icon always takes the color of the words beside it.">
              <ul className="grid grid-cols-4 gap-px overflow-hidden rounded-panel border border-line-2 bg-line-2 sm:grid-cols-8">{ICONS.map((i) => <li key={i} className="grid h-20 place-items-center bg-surface"><Icon name={i} size={20} /></li>)}</ul>
            </Block>
            <Block title="Corners, shadows and space" note="A corner is never rounder than what it stands in, and never more than 12 px. Only faces, dots, switches and counts are round.">
              <ul className="grid grid-cols-2 gap-4 sm:grid-cols-4">{([["12 px", "Panels, menus, pictures", 12], ["10 px", "Cards", 10], ["8 px", "Buttons and fields", 8], ["6 px", "Tags and labels", 6]] as const).map(([t, d, r]) => <li key={t}><span aria-hidden="true" className="block h-24 border-l-2 border-t-2 border-leaf bg-lime-soft" style={{ borderTopLeftRadius: r * 2 }} /><p className="mt-2.5 text-[14px] font-medium">{t}</p><p className="text-ui text-fg-2">{d}</p></li>)}</ul>
              <Caption className="mt-2">Corners are drawn at twice their size.</Caption>
              <ul className="mt-8 grid gap-5 rounded-panel bg-shell p-6 sm:grid-cols-3 sm:p-8">{([["Resting", "Buttons, header cards", "shadow-xs"], ["Floating", "Menus and tooltips", "shadow-md"], ["Above everything", "Dialogs", "shadow-lg"]] as const).map(([t, d, s]) => <li key={t} className={cx("rounded-card bg-surface p-5", s)}><p className="text-[14px] font-medium">{t}</p><p className="text-ui text-fg-2">{d}</p></li>)}</ul>
              <Rules className="mt-8" list={["Spacing moves in steps of 4 px.", "The website is at most 1,344 px wide, with 32 px at the sides and 20 px on phones.", "Cards have a fine line around them. Shadows are for things that float."]} />
            </Block>
          </Part>

          <Part id="motion" title="Motion" intro="Things climb. The logo builds its own steps, visitors hop up the hill, and in the app motion only confirms what you did.">
            <Block title="Signature reveal" note={`New, made for this guide. The three steps rise out of each other, the treads land on them, and the letters climb up after them. ${seconds(lengthOf("signature"))}, for places where the logo has the screen to itself, such as the opening of a video or a talk.`}><Stage kind="signature" name="signature reveal" /></Block>
            <Block title="Short reveal" note={`Also new. The same climb for the mark alone, in ${seconds(lengthOf("short"))}. For small places, such as an app that is opening. The green square stays put, so the mark never leaves its place.`}><Stage kind="short" name="short reveal" /></Block>
            <Block title="How to play it"><Rules list={["Once, then leave the logo standing. Don’t repeat it.", "Start from the green square and end on the unchanged logo. Every part moves up or into place, and none spins, bounces or changes shape.", "Where someone has asked for less motion, show the finished logo. It then plays only when they press Play.", "Neither reveal is in the website’s header or the app. The logo stands still there."]} /></Block>
            <Block title="Motion already on the website and in the app">
              <dl className="grid gap-x-12 gap-y-7 sm:grid-cols-2">{([["The climb", "On the home page, six visitors walk up the hill and hop onto each step. Each stops where they gave up."], ["Signing in", "The mark hops one step higher as you fill in each field, and the sun rises with it. A hop takes 0.9 s."], ["Depth", "The hills behind lag a little as you scroll, by up to 130 px. The hill people stand on stays put."], ["In the app", "Presses and hovers take 0.12 s, menus 0.16 s. A pressed button shrinks to 97%."]] as const).map(([t, d]) => <div key={t}><dt className="font-display text-site-title">{t}</dt><dd className="mt-1.5 text-[15px] leading-6 text-fg-2">{d}</dd></div>)}</dl>
            </Block>
            <Block title="Curves" note="The logo uses the first one."><Curves /></Block>
          </Part>

          <Part id="applications" title="In use" intro="Real pages, screens and emails, with what to take from each.">
            <Block title="Home page"><div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_280px]"><Shown src="/site/brand/home.webp" alt="The home page: the headline in the sky, and six faces on a green hillside" w={1600} h={1000} pins={HOME} /><Lessons list={HOME.map((p) => p.say)} /></div></Block>
            <Block title="A report in the app, light and dark"><div className="grid gap-4 lg:grid-cols-2"><Shown src="/site/brand/report-light.webp" alt="A report on a film script in the light theme, with a C grade" w={1600} h={1000} pins={REPORT} /><Shown src="/site/brand/report-dark.webp" alt="The same report in the dark theme" w={1600} h={1000} /></div><Lessons className="mt-6" list={[...REPORT.map((p) => p.say), "In the dark theme the name in the logo turns nearly white. The mark stays as it is."]} /></Block>
            <Block title="On a phone">
              <div className="grid items-center gap-8 md:grid-cols-[minmax(0,560px)_minmax(0,1fr)]"><div className="grid grid-cols-2 gap-4"><Shown src="/site/brand/home-phone.webp" alt="The home page on a phone" w={780} h={1560} /><Shown src="/site/brand/app-phone.webp" alt="Marketing critics in the app on a phone" w={780} h={1560} /></div>
                <Rules list={["On the website the hill turns into a taller picture, and buttons take the full width.", "In the app the logo goes down to 16 px, and the button for the next step stays in the bar.", "The website’s buttons are 44 px high, on every screen."]} /></div>
            </Block>
            <Block title="Email"><div className="grid items-center gap-8 md:grid-cols-[minmax(0,560px)_minmax(0,1fr)]"><Shown src="/site/brand/email.webp" alt="An email that says a password was changed" w={1200} h={1341} pins={EMAIL} /><Lessons list={EMAIL.map((p) => p.say)} /></div></Block>
            <Block title="Sign-in and shared links">
              <div className="grid gap-x-4 gap-y-8 lg:grid-cols-2"><div><Shown src="/site/brand/sign-in.webp" alt="The sign-in page, with the mark standing on the first step of a hill" w={1600} h={1000} /><Caption>Sign-in. The mark takes the place of a visitor and climbs with every field.</Caption></div><div><Shown src="/site/og/home.jpg" alt="The picture other apps show for climbos.app" w={1200} h={630} /><Caption>The picture other apps show when someone shares climbos.app. It has the logo, one headline and the hill, and no button.</Caption></div></div>
            </Block>
            <p className="max-w-[44rem] border-t border-line-2 pt-6 text-[14px] leading-[22px] text-fg-2">The shop, the people, the film and the team in these pictures are made up. Questions about the brand go to <a className={link} href="mailto:hello@climbos.app">hello@climbos.app</a>.</p>
          </Part>
          <p id="brand-end" className="mt-0!"><a href="#top" className={cx(link, "text-[15px]")}>Back to top</a></p>
        </div>
      </div>
    </>
  );
}
