/* eslint-disable @next/next/no-img-element */
import Link from "next/link";
import type { CSSProperties } from "react";
import { GREENS, NEUTRALS, ratio, SIGNALS, triple, value } from "@/site/brand/colors";
import { Value } from "@/site/brand/copy";
import { Choose, Climb, Greens, Opening, Seen, Sizes, Terraces, type Place, type Tone } from "@/site/brand/live";
import { Above, Beside, type Section } from "@/site/brand/nav";
import { Block, Goods, Lessons, Mail, Part, Shown, Slide, type Pin } from "@/site/brand/parts";
import { lengthOf, seconds } from "@/site/brand/score";
import { Curves, Stage } from "@/site/brand/stage";
import { cx, wrap } from "@/site/look";
import { Patience, who } from "@/site/mock/people";
import { link } from "@/site/parts";
import { crumbs, Facts, meta, organization } from "@/site/seo";
import { icons } from "@/ui/icons";
import { Button, Grade, Icon, Tag } from "@/ui/kit";
import "@/site/brand/brand.css";

export const metadata = meta("/brand");

const SECTIONS: Section[] = [
  { id: "overview", name: "Overview" }, { id: "voice", name: "Voice" }, { id: "logo", name: "Logo" }, { id: "colors", name: "Colors" }, { id: "typography", name: "Typography" },
  { id: "visual-language", name: "Visual language" }, { id: "motion", name: "Motion" }, { id: "applications", name: "In use" }, { id: "emails", name: "Emails" }, { id: "stationery", name: "Stationery and goods" },
];
const FILES = { light: "/brand/climbos-logo.svg", dark: "/brand/climbos-logo-dark.svg", mono: "/brand/climbos-logo-mono.svg", mark: "/brand/climbos-mark.svg" };
const card = "overflow-hidden rounded-panel border border-line-2 bg-surface";
const nth = (n: number) => ({ "--n": n }) as CSSProperties;

/** Where the logo stands today, at the size it has there. */
const PLACES: Place[] = [
  { place: "Website header", short: "Header", height: 22, ground: "#ffffff" }, { place: "Website footer", short: "Footer", height: 22, ground: "#171f13", dark: true }, { place: "App sidebar", short: "App", height: 18, ground: "#f2f2f0" },
  { place: "App on a phone", short: "Phone", height: 16, ground: "#f2f2f0" }, { place: "Sign-in", short: "Sign-in", height: 22, ground: "#c3ef88" }, { place: "Email", short: "Email", height: 30, ground: "#c3ef88" },
];
type Style = { name: string; say: string; look: string; size: string };
const SITE: Style[] = [
  { name: "Page headline", say: "You can’t see your own website for the first time twice", look: "font-display text-[44px] leading-[47px] tracking-[-0.035em] sm:text-[74px] sm:leading-[77px]", size: "74/77, phone 44/47, Regular" },
  { name: "Section headline", say: "Put it in front of people today", look: "huge", size: "68/71, phone 42/45, Regular" },
  { name: "Smaller headline", say: "Nobody sees the page the way you do", look: "font-display text-[36px] leading-[38px] tracking-[-0.03em] sm:text-[52px] sm:leading-[54px]", size: "52/54, phone 36/38, Regular" },
  { name: "Title", say: "We leave no mess", look: "font-display text-site-title", size: "22/28, Medium" }, { name: "Lead", say: "You see where they give up, why, and what to fix first.", look: "text-site-lede", size: "18/28, Inter 400" }, { name: "Text", say: "climbOS finds problems. It doesn’t forecast revenue.", look: "text-[17px] leading-7", size: "17/28, Inter 400" }, { name: "Button", say: "Read an example report", look: "text-[15px] leading-5 font-medium", size: "15/20, Inter 500" },
];
const APP: Style[] = [
  { name: "Report headline", say: "The ferry holds viewers until the story goes down to the engine room.", look: "font-display text-[26px] leading-8 tracking-[-0.02em]", size: "Reckless Neue, Regular" }, { name: "Page title", say: "Marketing critics", look: "text-page-title", size: "22/28, Inter 600" }, { name: "Section title", say: "Fix these first", look: "text-[16px] leading-[22px] font-semibold", size: "16/22, Inter 600" },
  { name: "Interface", say: "Nora is gone for three pages in the engine room", look: "text-[14px] leading-5", size: "14/20, Inter 400" }, { name: "Helper text", say: "Specialists review your marketing", look: "text-[13px] leading-[18px] text-fg-2", size: "13/18, Inter 400" }, { name: "Figure", say: "75 of 100", look: "text-figure tabular-nums", size: "28/31, Inter 600" }, { name: "Code", say: "climbos.app/brand", look: "font-mono text-code", size: "12/18, the device’s own" },
];
const Styles = ({ list }: { list: Style[] }) => <ul className="border-t border-line-2">{list.map((s) => <li key={s.name} className="border-b border-line-2 py-4 sm:py-6"><p className={cx("text-balance", s.look)}>{s.say}</p><p className="mt-2 flex flex-wrap justify-between gap-x-4 text-ui text-fg-2"><span className="font-medium text-fg">{s.name}</span><span className="tabular-nums">{s.size}</span></p></li>)}</ul>;

/** Pairs of words and ground that are used together. */
const PAIRS: [string, string, string][] = [[value("lime-ink"), value("lime"), "Lime ink on lime"], ["#ffffff", value("lime-ink"), "White on lime ink"], [value("lime"), "#171f13", "Lime on night"], [value("sage"), value("lime-soft"), "Sage on wash"], [value("fg"), "#ffffff", "Ink on white"], [value("fg-2"), "#ffffff", "Second ink"], [value("amber"), value("amber-soft"), "Amber"], [value("red"), value("red-soft"), "Red"]];
const HILLS: Tone[] = [
  { tone: "lime", name: "Lime", use: "Home, sign-in, most pages", hexes: ["#c3ef88", "#b3e273", "#94c256", "#5c7f33", "#2f3c29"] }, { tone: "dawn", name: "Dawn", use: "Shops, prices, critics", hexes: ["#fde6d3", "#f8cfa8", "#efae78", "#94c256", "#4d6043"] },
  { tone: "mist", name: "Mist", use: "People, ads, agencies", hexes: ["#dcecee", "#c3dde0", "#93bfc4", "#5f959d", "#2f4f4a"] }, { tone: "night", name: "Night", use: "Dark bands", hexes: ["#171f13", "#24321c", "#1e2a17", "#1a2414", "#141b10"] },
];
const ICONS: (keyof typeof icons)[] = ["globe", "envelope", "bullhorn", "film", "headphones", "book-open", "lightbulb", "basket-shopping", "users", "message", "arrow-pointer", "circle-exclamation", "copy", "calendar-clock", "sliders", "sparkles"];
const OBJECTS: [string, string][] = [["cart-abandonment-reasons", "A shopping bag and a tin of tea"], ["emails", "An open envelope"], ["checklists", "A clipboard with ticks"], ["glossary", "A green book"], ["how-many-people-usability-test", "The drawing for an article on how many testers you need"], ["compare", "The drawing for the comparisons"]];
const CRITICS = ["positioning", "offer", "copy", "brand", "trust", "psychology", "attention", "response"];
const CLIMBERS: [string, number, number, number][] = [["Carlos Mendoza", 14, 17, 66], ["Kwame Asante", 48, 48, 48], ["Ingrid Solberg", 82, 80, 28]];
/** The mockups, two to a row. `tall` ones are cut to their middle and stand side by side on phones too. */
const GOODS: { file: string; name: string; alt: string; look?: "wide" | "tall" }[] = [
  { file: "cards", name: "Business cards", alt: "Two business cards: a dark one with the logo, and a white one with a name over the terraces", look: "wide" },
  { file: "tee", name: "T-shirt", alt: "A dark green T-shirt that says: You can’t see your own website for the first time twice", look: "tall" }, { file: "tote", name: "Tote bag", alt: "A canvas bag with terraces and the words: See where people give up, before real people do", look: "tall" },
  { file: "mugs", name: "Mugs", alt: "A white mug with terraces on the lower step, and a dark one that says climbOS finds problems on the higher step" }, { file: "cap", name: "Cap", alt: "A white cap with the logo, on a lime step" },
  { file: "desk", name: "Letter, envelope and notebook", alt: "A letter, a dark envelope with the address and a lime notebook, all with the logo", look: "wide" },
  { file: "bottles", name: "Bottles", alt: "A white bottle with terraces and a lime one with the logo running up it, on two steps" },
  { file: "badges", name: "Badges", alt: "A name badge and a lime badge with terraces, on lime lanyards" }, { file: "board", name: "Billboard", alt: "A billboard on a green hill with the home page’s headline and terraces", look: "wide" },
];
const HOME: Pin[] = [{ at: [20, 3.4], say: "The logo in its white bar" }, { at: [56, 22.5], say: "One headline, one color" }, { at: [61.5, 49], say: "A hill that explains the product" }];
const REPORT: Pin[] = [{ at: [98.2, 24], say: "The letter and its color agree" }, { at: [34.5, 30.5], say: "The verdict in Reckless Neue" }, { at: [98.2, 48], say: "Lime is the next step" }];
const Report = ({ theme }: { theme: "light" | "dark" }) => <Shown src={`/site/brand/report-${theme}.webp`} small={`/site/brand/report-${theme}-s.webp`} alt={`A report on a film script in the ${theme} theme, with a C grade`} w={1600} h={1000} pins={REPORT} />;
const Quiet = ({ theme: t }: { theme: "light" | "dark" }) => <ul className={cx(t === "dark" ? "theme-dark" : "theme-light", "grid overflow-hidden rounded-panel border border-line-2 bg-surface px-4 py-1.5 text-fg sm:px-6 lg:grid-cols-2 lg:gap-x-12")}>{NEUTRALS.map(([name, token]) => <li key={token} className="flex min-h-12 items-center gap-3"><span aria-hidden="true" className="size-7 shrink-0 rounded-chip border border-line-3" style={{ background: value(token, t) }} /><span className="flex-1 text-[14px] font-medium leading-5">{name}</span><Value text={value(token, t).replace("rgb(22 24 21 / ", "#161815, ").replace("rgb(236 240 232 / ", "#ecf0e8, ").replace(/, 0?\.(\d+)\)$/, (_, d: string) => `, ${d.padEnd(2, "0").replace(/^0/, "")}%`)} name={`${name}, ${t}`} /></li>)}</ul>;

export default function Brand() {
  const ink = (hex: string) => (ratio("#ffffff", hex) >= 4.5 ? "#ffffff" : ratio("#1e2719", hex) >= 4.5 ? "#1e2719" : "#000000");
  return (
    <>
      <Facts data={[organization, crumbs([["Brand", "/brand"]])]} />
      <section id="top" tabIndex={-1} aria-label="climbOS brand" className="grain relative -mt-15 flex overflow-clip bg-lime text-lime-ink outline-none">
        <img src="/site/hills/top.webp" alt="" width={1900} height={420} className="absolute inset-x-0 bottom-0 h-[42%] w-full object-cover object-bottom [mask-image:linear-gradient(transparent,#000_40%)]" />
        <div className={cx(wrap, "relative flex min-h-[calc(100svh-68px)] flex-col pb-8 pt-22 text-center sm:pb-12 sm:pt-28 lg:min-h-svh lg:pt-30")}>
          <h1 className="font-display text-[clamp(60px,19.5vw,120px)] leading-[0.94] tracking-[-0.045em] sm:text-[clamp(80px,min(11.4vw,19svh),168px)]">Brand <br className="sm:hidden" />guidelines</h1>
          <p className="mx-auto mt-4 whitespace-nowrap text-[16px] leading-[26px] sm:mt-5 sm:text-[20px] sm:leading-7">How climbOS looks, sounds and moves.</p>
          <Opening />
        </div>
      </section>

      <Above list={SECTIONS} />
      <div className={cx(wrap, "grid gap-16 pb-20 pt-8 sm:pb-32 lg:grid-cols-[176px_minmax(0,1fr)] lg:pt-20")}>
        <Beside list={SECTIONS} />
        <div className="min-w-0 space-y-20 sm:space-y-32">

          <Part id="overview" at={0} title="Overview">
            <Seen className="grid gap-3 md:grid-cols-2 md:gap-4">
              <div className={card}><div className="relative h-52 overflow-hidden bg-lime sm:h-64"><img src="/site/brand/hill-lime.webp" alt="" width={800} height={514} loading="lazy" className="size-full object-cover" />{CLIMBERS.map(([n, left, x, y], k) => <span key={n} className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${x}%`, top: `${y}%` }}><span className="brand-climb block" style={nth(k * 2)}><Patience face={who(n).face} left={left} size={62} className="shadow-md" /></span></span>)}</div><div className="p-5"><h3 className="font-display text-[26px] leading-8 tracking-[-0.02em]">Visitor tests</h3><p className="text-[15px] leading-6 text-fg-2">Simulated people try it, and say where they stopped.</p></div></div>
              <div className={card}><div className="relative h-52 overflow-hidden sm:h-64"><img src="/site/brand/hill-dawn.webp" alt="" width={800} height={514} loading="lazy" className="size-full object-cover" /><div className="absolute inset-0 grid grid-cols-4 place-content-center justify-items-center gap-3 px-5">{CRITICS.map((c, k) => <span key={c} className="brand-climb" style={nth(k)}><img src={`/critics/${c}.webp`} alt="" width={64} height={64} loading="lazy" className="size-14 rounded-full border-2 border-white object-cover shadow-md sm:size-16" /></span>)}</div></div><div className="p-5"><h3 className="font-display text-[26px] leading-8 tracking-[-0.02em]">Marketing critics</h3><p className="text-[15px] leading-6 text-fg-2">Simulated specialists judge it, and say what to change.</p></div></div>
            </Seen>
            <Block title="Write it like this">
              <Seen className="grain grid place-items-center rounded-panel bg-lime px-4 pb-14 pt-10 text-lime-ink sm:pb-20 sm:pt-16">
                <p className="flex text-[clamp(58px,17vw,150px)] font-medium leading-none tracking-[-0.05em]" aria-label="climbOS">{([["c", "small"], ["limb", ""], ["OS", "capitals"]] as const).map(([t, d], n) => <span key={t} aria-hidden="true" className="relative">{t}{d && <span className="absolute inset-x-0.5 -bottom-3 sm:-bottom-5"><span className="brand-draw block h-1 rounded-full bg-lime-ink" style={nth(n + 2)} /><span className="absolute left-1/2 top-2.5 -translate-x-1/2 text-[14px] font-normal leading-5 tracking-normal">{d}</span></span>}</span>)}</p>
              </Seen>
            </Block>
          </Part>

          <Part id="voice" at={1} title="Voice" intro="Plain, short and friendly. Say what happens.">
            <Slide label="Headlines from the website">{["See where people give up, before real people do", "Find out if they’d open it, before you press send", "Pay for tests, when you test", "You can’t see your own website for the first time twice"].map((t, n) => <p key={t} className={cx("grain flex h-[230px] w-[78vw] sm:h-[300px] max-w-[340px] items-end rounded-panel p-6 font-display text-[34px] leading-[37px] tracking-[-0.03em]", ["bg-lime text-lime-ink", "bg-[#fde6d3] text-lime-ink", "bg-ink text-white", "bg-[#dcecee] text-lime-ink"][n])}>{t}</p>)}</Slide>
            <Block title="Buttons say what happens"><div className="flex flex-wrap gap-2 rounded-panel bg-surface-2 p-5 sm:p-8">{(["Test again", "Copy the fix", "Mark as fixed", "Read the report"] as const).map((t, n) => <Button key={t} kind={n ? "secondary" : "primary"} icon={n === 1 ? "copy" : undefined} className="h-11! text-[15px]!" tabIndex={-1}>{t}</Button>)}</div></Block>
            <Block title="Two things we always say">
              <div className="grid gap-3 md:grid-cols-2">{([["They’re simulated.", "Never a customer, a review or a testimonial."], ["We find problems.", "We don’t forecast revenue."]] as const).map(([t, d]) => <div key={t} className="rounded-panel border border-line-2 bg-surface p-5 sm:p-7"><p className="font-display text-[30px] leading-9 tracking-[-0.025em]">{t}</p><p className="mt-1 text-[15px] leading-6 text-fg-2">{d}</p></div>)}</div>
            </Block>
          </Part>

          <Part id="logo" at={2} title="Logo" intro="Three steps, climbing.">
            <ul className="grid grid-cols-2 gap-3 md:gap-4">
              {([["Light", FILES.light, "bg-surface"], ["Dark", FILES.dark, "bg-ink"], ["Mark", FILES.mark, "bg-lime-soft"], ["One color, not in use today", FILES.mono, "bg-surface"]] as const).map(([t, file, ground]) => <li key={t} className={cx(card, "flex flex-col")}><div className={cx("grid h-32 place-items-center px-4 sm:h-60", ground)}><img src={file} alt={`The logo: ${t}`} width={file === FILES.mark ? 104 : 320} height={file === FILES.mark ? 104 : 56} loading="lazy" className={file === FILES.mark ? "size-[72px] sm:size-[120px]" : "h-auto w-[min(100%,340px)]"} /></div><div className="flex flex-1 flex-wrap items-center justify-between gap-x-3 border-t border-line-2 px-3 py-1 sm:px-5"><p className="py-2 text-[14px] font-medium leading-5">{t}</p><span className="max-sm:hidden"><Value text={file} name="the file’s address" /></span></div></li>)}
            </ul>
            <Block title="As large as it really is" note="Today’s sizes. They aren’t a minimum."><Sizes list={PLACES} /></Block>
            <Block title="Proportions" note="Shares of the mark’s height.">
              <Seen className={cx(card, "px-6 pb-6 pt-12 sm:px-14 sm:pb-12 sm:pt-20")}>
                <div className="relative">
                  <img src={FILES.light} alt="The logo with its measures: a gap of 21%, a name 459% wide and corners of 22%" width={2939} height={512} loading="lazy" className="block h-auto w-full" />
                  {([["100", 0, 17.23], ["21", 17.23, 3.62], ["459", 20.85, 79.15]] as const).map(([n, x, w], k) => <span key={n} aria-hidden="true" className="absolute -top-3 h-0.5" style={{ left: `${x}%`, width: `${w}%` }}><span className={cx("brand-draw block h-full", k === 1 ? "bg-leaf" : "bg-fg")} style={nth(k * 2)} /><span className={cx("absolute bottom-full left-1/2 mb-1.5 -translate-x-1/2 text-ui font-medium leading-4 tabular-nums", k === 1 && "text-sage")}>{n}</span></span>)}
                  <span aria-hidden="true" className="absolute border-l-2 border-t-2 border-red" style={{ left: 0, top: "1.1%", width: "3.84%", height: "22%" }} />
                </div>
                <p className="mt-5 text-ui text-fg-2 sm:mt-8"><span className="font-medium text-red">Corner 22.</span> The file has no space of its own around the logo.</p>
              </Seen>
            </Block>
            <Block title="Room in the website header" note="In pixels, drawn at twice the size.">
              <div className="overflow-hidden rounded-panel bg-[#c3ef88]/45 px-4 pb-8 sm:px-10">
                <Seen className="relative h-[120px] overflow-hidden rounded-b-[24px] bg-surface">
                  {([["20", "inset-y-0 left-0 w-10"], ["19", "left-10 top-0 h-[38px] w-[253px]"], ["19", "bottom-0 left-10 h-[38px] w-[253px]"]] as const).map(([n, c], k) => <span key={c} aria-hidden="true" className={cx("absolute", c)}><span className="brand-draw absolute inset-0 bg-lime/60" style={nth(k * 2)} /><span className="relative grid size-full place-items-center text-ui font-medium tabular-nums">{n}</span></span>)}
                  <img src={FILES.light} alt="The logo with 20 pixels to its left and 19 above and below" width={253} height={44} loading="lazy" className="absolute left-10 top-[38px] h-[44px] w-[253px] max-w-none" />
                </Seen>
              </div>
            </Block>
          </Part>

          <Part id="colors" at={3} title="Colors" intro="Press a step.">
            <Greens list={GREENS.map((g) => ({ ...g, rgb: triple(g.hex), ink: ink(g.hex) }))} />
            <Block title="Quiet colors"><Choose label="Theme" options={[{ id: "light", title: "Light" }, { id: "dark", title: "Dark" }]}>{[<Quiet key="l" theme="light" />, <Quiet key="d" theme="dark" />]}</Choose></Block>
            <Block title="Colors with a meaning" note="Always with a letter or a word beside them.">
              <Seen className="grid grid-cols-5 gap-2 sm:gap-3">{["A", "B", "C", "D", "F"].map((l, n) => <span key={l} className="brand-climb [&>span]:h-20! [&>span]:w-full! [&>span]:text-[34px]! sm:[&>span]:h-32! sm:[&>span]:text-[54px]!" style={nth(n)}><Grade letter={l} size={64} /></span>)}</Seen>
              <ul className="mt-3 grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">{SIGNALS.map(([name, strong, wash]) => <li key={name} className="rounded-panel p-4 [&_*]:text-inherit" style={{ background: value(wash), color: value(strong) }}><p className="text-[15px] font-semibold">{name}</p><p className="mt-1 flex flex-col items-start"><Value text={value(strong)} name={`${name}, words`} /><Value text={value(wash)} name={`${name}, wash`} /></p></li>)}</ul>
              <div className="mt-3 flex gap-2"><Tag text="Critical" icon="circle-exclamation" tone="red" /><Tag text="Medium" tone="amber" /><Tag text="Low" /></div>
            </Block>
            <Block title="Readable pairs" note="Contrast. Text needs 4.5.">
              <Seen><ul className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">{PAIRS.map(([words, ground, name], n) => <li key={name} className="brand-climb rounded-panel border border-line-2 p-4" style={{ background: ground, color: words, ...nth(n) }}><p className="text-[32px] font-semibold leading-9 tabular-nums tracking-[-0.03em]">{(Math.floor(ratio(words, ground) * 10) / 10).toFixed(1)}</p><p className="mt-3 text-[14px] leading-5">{name}</p></li>)}</ul></Seen>
            </Block>
          </Part>

          <Part id="typography" at={4} title="Typography">
            <div className="grid grid-cols-2 gap-3 md:gap-4">
              <div className="grain rounded-panel bg-lime p-4 text-lime-ink sm:p-8"><p className="font-display text-[104px] leading-[100px] tracking-[-0.04em] sm:text-[210px] sm:leading-[230px]">Ag</p><h3 className="mt-3 font-display text-[21px] leading-6 sm:text-[28px] sm:leading-8">Reckless Neue</h3><p className="mt-1 text-[14px] leading-5">Headlines, 400 and 500. Then Georgia.</p></div>
              <div className="rounded-panel bg-ink p-4 text-white sm:p-8"><p className="text-[104px] font-medium leading-[100px] tracking-[-0.05em] sm:text-[210px] sm:leading-[230px]">Ag</p><h3 className="mt-3 text-[20px] font-semibold leading-6 tracking-[-0.02em] sm:text-[26px] sm:leading-8">Inter</h3><p className="mt-1 text-[14px] leading-5 text-white/80">Everything else, 400 to 600. Then the system font.</p></div>
            </div>
            <Block title="Sizes" note="Type size and line height, in pixels."><Choose label="Where" options={[{ id: "site", title: "Website" }, { id: "app", title: "App" }]}>{[<Styles key="s" list={SITE} />, <Styles key="a" list={APP} />]}</Choose></Block>
            <p className="text-[14px] leading-[22px] text-fg-2">Reckless Neue is licensed, so its files aren’t offered here. Inter is free under the SIL Open Font License.</p>
          </Part>

          <Part id="visual-language" at={5} title="Visual language" intro="People climb, and stop where something stopped them.">
            <Climb />
            <Block title="Four kinds of light"><Terraces list={HILLS} /></Block>
            <Block title="Grain, trail, step">
              <ul className="grid grid-cols-3 gap-2 text-center text-[14px] sm:gap-4">
                <li><div className="grain h-32 rounded-panel bg-lime [background-size:440px_440px]! sm:h-56" /><p className="mt-2">Grain</p></li>
                <li><div className="h-32 overflow-hidden rounded-panel bg-[#5c7f33] sm:h-56"><svg viewBox="0 0 160 160" preserveAspectRatio="xMidYMid slice" aria-hidden="true" className="size-full"><path d="M-10 128H30Q50 128 50 108V104Q50 84 70 84H86Q106 84 106 64V60Q106 40 126 40H172" fill="none" stroke="#fff" strokeWidth="5" className="trail brand-walk" /></svg></div><p className="mt-2">Trail</p></li>
                <li><Seen className="relative h-32 overflow-hidden rounded-panel sm:h-56"><img src="/site/brand/hill-mist.webp" alt="" width={800} height={514} loading="lazy" className="size-full object-cover" /><span className="brand-rise absolute -bottom-px left-0 h-12 w-[58%] rounded-tr-[24px] bg-white sm:h-20" style={nth(4)} /></Seen><p className="mt-2">Step</p></li>
              </ul>
            </Block>
            <Block title="Objects" note="One rounded object on a terrace."><Slide label="Drawings of objects">{OBJECTS.map(([file, alt]) => <img key={file} src={`/blog/${file}-s.webp`} alt={alt} width={640} height={360} loading="lazy" className="h-48 w-64 rounded-panel object-cover sm:h-60 sm:w-80" />)}</Slide></Block>
            <Block title="Icons" note="Font Awesome 7 Sharp Regular, in the color of the words beside them."><Seen><ul className="grid grid-cols-8 rounded-panel bg-surface-2 py-3 sm:py-6">{ICONS.map((i, n) => <li key={i} className="brand-climb grid h-11 place-items-center sm:h-20" style={nth(n % 8)}><Icon name={i} size={20} /></li>)}</ul></Seen></Block>
            <Block title="Corners" note="Each one is less round than what it stands in. Drawn at four times the size.">
              <div className="grid gap-3 md:grid-cols-2 md:gap-4">
                <Seen className="h-60 overflow-hidden rounded-panel bg-surface-2 pl-6 pt-6 sm:h-72">{([12, 10, 8, 6] as const).reduceRight<React.ReactNode>((inside, r, n) => <div className="brand-climb h-full pl-3 pt-3" style={{ borderTopLeftRadius: r * 4, background: ["#dff5bd", "#c3ef88", "#94c256", "#2f3c29"][n], color: n === 3 ? "#fff" : "#1e2719", ...nth(n) }}><p className="pl-5 text-[14px] leading-5"><span className="font-semibold tabular-nums">{r} px</span> {["panels", "cards", "buttons", "tags"][n]}</p>{inside}</div>, null)}</Seen>
                <div className="grid h-60 grid-cols-3 items-center gap-3 rounded-panel bg-shell p-4 text-center text-[13px] font-medium sm:h-72 sm:p-8 sm:text-[14px]">{([["Resting", "shadow-xs"], ["Floating", "shadow-md"], ["On top", "shadow-lg"]] as const).map(([t, s], n) => <span key={t} className={cx("grid h-28 place-items-center rounded-card bg-surface", s, n === 1 && "-translate-y-2", n === 2 && "-translate-y-5")}>{t}</span>)}</div>
              </div>
            </Block>
          </Part>

          <Part id="motion" at={6} title="Motion" intro="Things climb into place, then stand still.">
            <Block title="Signature reveal" note={`New for this guide. ${seconds(lengthOf("signature"))}, for openings with the screen to themselves.`}><Stage kind="signature" name="signature reveal" /></Block>
            <Block title="Short reveal" note={`Also new. ${seconds(lengthOf("short"))}, for small places.`}><Stage kind="short" name="short reveal" /></Block>
            <Block title="Three curves" note="For the website and the app. Presses take 0.12 s, menus 0.16 s."><Curves /></Block>
            <p className="max-w-[38rem] text-[15px] leading-6 text-fg-2">Play a reveal once and leave the logo standing. For people who ask for less motion, show it finished.</p>
          </Part>

          <Part id="applications" at={7} title="In use">
            <div><Shown src="/site/brand/home.webp" small="/site/brand/home-s.webp" alt="The home page: the headline in the sky, and six faces on a green hillside" w={1600} h={1000} pins={HOME} /><Lessons className="mt-4" list={HOME.map((p) => p.say)} /></div>
            <div><Choose label="Theme of the report" options={[{ id: "light", title: "Light" }, { id: "dark", title: "Dark" }]}>{[<Report key="l" theme="light" />, <Report key="d" theme="dark" />]}</Choose><Lessons className="mt-4" list={REPORT.map((p) => p.say)} /></div>
            <Block title="Phones, sign-in and shared links">
              <Slide label="More places the brand is used">
                {([["home-phone", "The home page on a phone", 780, 1560, "w-[210px] sm:w-[250px]"], ["app-phone", "Marketing critics in the app on a phone", 780, 1560, "w-[210px] sm:w-[250px]"], ["sign-in", "The sign-in page, with the mark climbing a hill", 1600, 1000, "w-[84vw] max-w-[640px]"]] as const).map(([n, alt, w, h, c]) => <Shown key={n} src={`/site/brand/${n}.webp`} small={`/site/brand/${n}-s.webp`} alt={alt} w={w} h={h} wide={w === 780 ? 250 : 640} className={cx("self-center", c)} />)}
                <Shown src="/site/og/home.jpg" alt="The picture other apps show for climbos.app" w={1200} h={630} className="w-[84vw] max-w-[640px] self-center" />
              </Slide>
            </Block>
            <p className="text-[14px] leading-[22px] text-fg-2">The shop, people, film and team are <Link href="/sample" className={link}>made up</Link>. Questions? <a className={cx(link, "inline-block py-2")} href="mailto:hello@climbos.app">hello@climbos.app</a></p>
          </Part>
          <Part id="emails" at={8} title="Emails" intro="The subject’s own object on the hills, one dark button, and the night footer.">
            <Block title="Every Monday" note="The week in one email. Nothing is sent when nothing happened."><div className="relative overflow-hidden rounded-panel bg-[#fde6d3] px-3 pt-8 max-sm:-mx-5 max-sm:rounded-none sm:px-10 sm:pt-16"><img src="/site/brand/hill-dawn.webp" srcSet="/site/brand/hill-dawn.webp 800w, /site/hills/dawn.webp 1400w" sizes="(max-width: 639px) 100vw, 1040px" alt="" width={1400} height={900} loading="lazy" className="absolute inset-0 size-full object-cover" /><Seen className="relative mx-auto max-w-[600px]"><div className="brand-climb"><Mail file="week" h={2292} alt="The weekly email: grades that moved, new problems and fixed ones" plain /></div></Seen></div></Block>
            <Block title="When something happens"><Seen className="brand-mail">{([["ready", 1756, "A test is done"], ["paused", 1446, "A test needs credits"], ["code", 1368, "A code to set a password"], ["invited", 1284, "An invitation to a team"], ["mentioned", 1504, "Someone mentions you"], ["changed", 1362, "A password was changed"]] as const).map(([file, h, name], n) => <figure key={file} className="brand-climb" style={nth(n)}><Mail file={file} h={h} alt={`Email: ${name}`} /><figcaption className="mt-2.5 text-[14px] font-medium leading-5">{name}</figcaption></figure>)}</Seen></Block>
            <p className="text-[14px] leading-[22px] text-fg-2">Drawn by the code that sends them. The shop and the people are made up.</p>
          </Part>
          <Part id="stationery" at={9} title="Stationery and goods" intro="Dark on lime, white on dark, terraces at the foot."><Goods list={GOODS} /><p className="text-[14px] leading-[22px] text-fg-2">These are mockups. None of them has been made yet, and Ann Lee is made up.</p></Part>
          <p id="brand-end" className="mt-0! pt-6"><a href="#top" className={cx(link, "inline-flex h-11 items-center text-[15px]")}>Back to top</a></p>
        </div>
      </div>
    </>
  );
}
