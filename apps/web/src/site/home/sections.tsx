/* eslint-disable @next/next/no-img-element */
// The home page's other sections. Everything that looks like the product is coded here.
import Link from "next/link";
import { Fragment, type CSSProperties, type ReactNode } from "react";
import { Grade, Icon, Tag, type IconName } from "@/ui/kit";
import { Hill, type Tone } from "../hill";
import { btn, cx } from "../look";
import { Patience, who } from "../mock/people";
import { Shop } from "../mock/shop";
import { page, type Path } from "../pages";
import { Count, Describe, InView, LastButton, Lens } from "./play";

const go = <Icon name="arrow-right" size={13} className="transition-transform group-hover:translate-x-1" />;
/** A headline whose words come up one after another, like steps. */
export const Words = ({ children }: { children: string }) => children.split(" ").map((w, n) => <Fragment key={n}>{n > 0 && " "}<span className="word" style={{ "--n": n } as CSSProperties}>{w}</span></Fragment>);
export const Head = ({ title, children, className }: { title: string; children?: ReactNode; className?: string }) => <div className={cx("mx-auto max-w-[56rem] text-center", className)}><h2 className="huge"><Words>{title}</Words></h2>{children && <p className="mx-auto mt-6 max-w-[40rem] text-[18px] leading-[28px] text-fg-2 text-pretty">{children}</p>}</div>;
const pointer = <svg width="26" height="30" viewBox="0 0 24 28"><path d="M2 1.5l19.5 12.2-8.6 1.9-4.6 8.2z" fill="#171f13" stroke="#fff" strokeWidth="2" strokeLinejoin="round" /></svg>;
const Slide = ({ v, n = 0 }: { v: number; n?: number }) => <span className="relative mt-2.5 block h-1.5 rounded-full bg-[#e4e6df]"><span className="absolute inset-0 overflow-hidden rounded-full"><span className="knob absolute inset-y-0 right-full w-full rounded-full bg-leaf" style={{ transform: `translateX(${v}%)`, "--n": n } as CSSProperties} /></span><span className="knob absolute inset-x-0 top-0" style={{ transform: `translateX(${v}%)`, "--n": n } as CSSProperties}><span className="absolute -left-2 -top-[5px] size-4 rounded-full border border-line-3 bg-white shadow-sm" /></span></span>;

/** Four steps that climb, on a hillside. */
const STEPS: { name: string; say: string; art: ReactNode }[] = [
  { name: "Add it", say: "Paste a link, or drop in the email, ad or deck.", art: <div className="p-4"><p className="text-ui font-medium">Website</p><p className="mt-2 flex h-11 items-center gap-2 rounded-control border border-sage px-3 text-[14px] ring-3 ring-sage/20"><Icon name="globe" size={14} className="text-fg-3" /><span className="type">larkmoor.example</span></p><span className="mt-3 flex h-10 items-center justify-center gap-2 rounded-control bg-lime text-ui font-medium text-lime-ink shadow-xs"><Icon name="play" size={11} />Start test</span></div> },
  { name: "Pick who visits", say: "Take them from fifty ready-made people, or describe your own customers.", art: <div className="space-y-4 p-4">{([["Skims everything", 18], ["Reads the small print", 92], ["Waits for a slow page", 34]] as const).map(([t, v], n) => <p key={t} className="text-ui font-medium">{t}<Slide v={v} n={n} /></p>)}</div> },
  { name: "Watch them try", say: "They read, click and say what they’re thinking as they go.", art: <div className="relative h-full"><div className="mock phone"><div><div style={{ transform: "translateY(calc(-150 * var(--u)))" }}><Shop page="home" /></div></div></div><span className="absolute left-[30%] top-[90px]">{pointer}</span><p className="lifted absolute bottom-3 left-4 right-3 p-3 font-display text-[17px] leading-5">“Nothing happened. Maybe I missed it”</p></div> },
  { name: "Fix the worst first", say: "You get a grade and a list of problems, each with its fix.", art: <div className="p-4"><div className="flex items-center gap-2.5"><Grade letter="C" size={34} /><p className="font-display text-[20px]">71 of 100</p></div><ul className="mt-3 divide-y divide-line border-t border-line text-ui">{([["Dead button", "Critical", "red"], ["Wrong price", "Critical", "red"], ["Delivery charge", "High", "amber"]] as const).map(([t, l, c]) => <li key={t} className="flex items-center justify-between py-2">{t}<Tag text={l} tone={c} /></li>)}</ul></div> },
];
const LIFT = ["xl:mt-[132px]", "xl:mt-[88px]", "xl:mt-[44px]", ""];
/** `more`: videos, songs and writing can be tested too. */
export const Steps = ({ more }: { more: boolean }) => (
  <div className="relative overflow-clip rounded-panel bg-[#dcecee] p-4 pt-10 sm:p-8 sm:pt-14 xl:pb-12"><Hill tone="mist" className="max-xl:top-auto max-xl:h-[760px]" />
    <ol className="relative grid gap-4 sm:grid-cols-2 xl:grid-cols-4 xl:items-start">{STEPS.map((x, n) => <li key={x.name} className={cx("climb-in lifted flex flex-col p-2.5", LIFT[n])} style={{ "--d": `${n * 44 + 24}px` } as CSSProperties}><InView at={0.7} className="h-[218px] overflow-hidden rounded-control border border-line bg-surface-2"><div aria-hidden="true" className="h-full">{x.art}</div></InView><div className="px-3 pb-3.5 pt-5"><h3 className="flex items-center gap-2.5 font-display text-[26px] leading-8 tracking-[-0.02em]"><span className="grid size-6 place-items-center rounded-full bg-lime-soft font-sans text-[12px] font-semibold tracking-normal text-sage">{n + 1}</span>{x.name}</h3><p className="mt-1.5 text-[15px] leading-6 text-[#5c6058]">{more && !n ? "Paste a link, or drop in the email, video, song or manuscript." : x.say}</p></div></li>)}</ol>
  </div>
);

const Stat = ({ big, say, foot, good }: { big: string; say: string; foot: string; good?: boolean }) => <div className="lifted flex min-h-[240px] flex-col p-6"><p className="font-display text-[56px] leading-[58px] tracking-[-0.045em]"><Count to={big} /></p><p className="mt-2 text-[16px] leading-6 text-[#5c6058]">{say}</p><p className="mt-auto pt-5"><Tag text={foot} tone={good ? "green" : "amber"} /></p></div>;
function Quote({ name, say, left, children }: { name: string; say: string; left: number; children: ReactNode }) {
  const p = who(name);
  return (
    <figure className="lifted grid min-h-[240px] p-2.5 sm:col-span-2 sm:grid-cols-[210px_1fr]">
      <div aria-hidden="true" className="relative h-[220px] overflow-hidden rounded-control border border-line bg-[#fffaf0]">{children}</div>
      <div className="flex flex-col p-4 sm:py-3 sm:pl-6"><blockquote className="font-display text-[25px] leading-[31px] tracking-[-0.02em]">“{say}”</blockquote><figcaption className="mt-auto flex items-center gap-3 pt-5"><Patience face={p.face} left={left} size={42} /><span className="text-ui"><span className="block font-medium">{p.name}, {p.age}</span><span className="block text-[#5c6058]">Left with {left}% of their patience</span></span></figcaption></div>
    </figure>
  );
}
const crop = (at: "home" | "subscribe" | "basket", hot: "find" | "terms" | "tin") => <div className="mock phone absolute inset-x-0 top-0"><Shop page={at} hot={hot} /></div>;
export const Results = () => (
  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
    <Quote name="Priya Nair" left={49} say="The basket says $14, the page said $19. I don’t trust this total">{crop("basket", "tin")}</Quote>
    <Stat big="2 of 6" say="pressed the biggest button on the home page, and nothing happened." foot="Small fix" />
    <Stat big="$9.50" say="for delivery, which nobody saw until the basket." foot="Small fix" />
    <Stat big="6 of 6" say="could say what the shop sells after one screen." foot="Worth keeping" good />
    <Stat big="1 of 6" say="reached the last button. climbOS stopped the order there." foot="Nothing was bought" good />
    <Quote name="Kwame Asante" left={57} say="Cancel by post? Twelve months? That’s how they catch you">{crop("subscribe", "terms")}</Quote>
  </div>
);

const plain = (up: number, look?: CSSProperties) => <div className="mock phone" style={look}><div><div style={{ transform: `translateY(calc(${-up} * var(--u)))` }}><Shop page="home" /></div></div></div>;
/** Their view of the page, with yours under the pointer. */
const view = (extra: ReactNode, look?: CSSProperties, up = 0) => <div className="lifted absolute inset-x-7 top-7 h-[300px] bg-[#fffaf0]!"><Lens theirs={<>{plain(up, look)}{extra}</>} yours={plain(up)} /></div>;
const EYES: { name: string; say: string; hill: number; art: ReactNode }[] = [
  { name: "Low vision", say: "Small, pale text might as well not be there.", hill: 3, art: view(null, { filter: "blur(3.2px) contrast(0.8)" }) },
  { name: "Color blindness", say: "Red and green come out as nearly the same brown.", hill: 2, art: view(null, { filter: "url(#deutan)" }, 285) },
  { name: "A slow connection", say: "They’re still waiting while everyone else is shopping.", hill: 4, art: view(<><span className="absolute inset-x-0 bottom-0 top-[128px] bg-[linear-gradient(#fffaf000,#fffaf0_22%)]" /><span className="absolute inset-x-5 top-[180px] space-y-2.5">{[92, 74, 84].map((w) => <i key={w} className="block h-3 rounded-full bg-[#eadfc8]" style={{ width: `${w}%` }} />)}</span><span className="absolute inset-x-0 top-0 h-1 bg-[#eadfc8]"><i className="block h-full w-[46%] bg-[#31543d]" /></span></>) },
  { name: "In a hurry", say: "They see the headline and the button, and skip the rest.", hill: 9, art: view(<span className="absolute inset-0 bg-[#fffaf0]/90 [mask-image:radial-gradient(ellipse_52%_20%_at_40%_21%,transparent_70%,#000),radial-gradient(ellipse_34%_13%_at_25%_58%,transparent_70%,#000)] [mask-composite:intersect]" />, undefined, 84) },
  { name: "A screen reader", say: "Add someone who uses one, and they hear the page read out in the order of its code.", hill: 5, art: <div className="lifted absolute inset-x-7 top-7 h-[300px] overflow-hidden bg-[#10160c]! p-5 text-[15px] leading-6 text-white/75!"><p>Larkmoor Tea, banner</p><p>Teas, link</p><p>Subscribe, link</p><p>About, link</p><p>Basket, link</p><p className="mt-2 rounded-chip bg-lime px-2.5 py-1.5 font-medium text-ink">Loose tea, posted to you in tins, heading level 1</p><p className="mt-2">Find my tea, button</p><p>See all teas, link</p></div> },
  { name: "Your own customers", say: "Describe them in a sentence and climbOS writes the people.", hill: 11, art: <div className="lifted absolute inset-x-7 top-7 h-[300px] p-5"><p className="text-ui font-medium">Who are they?</p><p className="mt-2 rounded-control border border-line-3 p-3 text-[14px] leading-[21px]">Parents of small children, on a phone with one hand, after nine at night</p><Describe /></div> },
];
/** The same page as different people meet it. */
export const Eyes = () => (
  <>
    <svg width="0" height="0" aria-hidden="true" className="absolute"><filter id="deutan" colorInterpolationFilters="linearRGB"><feColorMatrix values="0.367 0.861 -0.228 0 0 0.280 0.673 0.047 0 0 -0.012 0.043 0.969 0 0 0 0 0 1 0" /></filter></svg>
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{EYES.map((e) => <li key={e.name} className="rounded-panel border border-line-2 bg-surface p-2.5 shadow-xs"><div aria-hidden={e.name === "Your own customers" ? undefined : true} className="relative h-[290px] overflow-clip rounded-control"><Hill small={e.hill} />{e.art}</div><div className="px-3.5 pb-3.5 pt-5"><h3 className="font-display text-[27px] leading-8 tracking-[-0.02em]">{e.name}</h3><p className="mt-1 text-[16px] leading-6 text-fg-2">{e.say}</p></div></li>)}</ul>
  </>
);

const MORE: { icon: IconName; name: string; say: string; to: Path }[] = [
  { icon: "arrows-rotate", name: "Retest one problem", say: "Send back only the visitors who ran into it.", to: "/how-it-works" }, { icon: "calendar-clock", name: "Test on a schedule", say: "Weekly, monthly or when the page changes. You get an email if the grade drops.", to: "/how-it-works" }, { icon: "code-compare", name: "Try a competitor’s site", say: "The same people use both, and you see where each one does better.", to: "/test/websites" },
  { icon: "clock", name: "Choose between versions", say: "Show up to three. When the gap is small, the report says it’s too close.", to: "/test/ads-and-social" }, { icon: "message-question", name: "Ask a visitor", say: "Open any visit, type a question and get an answer from what they saw.", to: "/how-it-works" }, { icon: "bullhorn", name: "Rehearse a campaign", say: "The same people meet the ad, land on its page and get the emails.", to: "/for/marketing-teams" },
];
const GRADES = [["Dec", 71], ["Jan", 75], ["Feb", 73], ["Mar", 82], ["Apr", 88], ["May", 94]] as const;
/** What happens after the first test: the grade climbing, and the ways to keep it there. */
const BATTLE: (typeof MORE)[number] = { icon: "code-compare", name: "Battle your competitors", say: "Buyers visit your site and up to five others, then go with one or none.", to: "/test/competitors" };
export const After = ({ battles }: { battles: boolean }) => (
  <div className="grid gap-4 lg:grid-cols-[1.05fr_1fr]">
    <div aria-hidden="true" className="relative min-h-[470px] overflow-clip rounded-panel p-5 sm:p-10"><Hill tone="dawn" />
      <div className="lifted relative p-5 sm:p-7"><div className="flex items-center justify-between gap-3"><p><span className="block text-ui text-[#5c6058]">larkmoor.example</span><span className="font-display text-[26px] leading-8 tracking-[-0.02em]">From C to A in six months</span></p><Grade letter="A" size={44} /></div>
        <InView className="mt-6 flex h-[190px] items-end gap-2 sm:gap-3">{GRADES.map(([m, g], n) => <p key={m} className="flex h-full flex-1 flex-col justify-end text-center text-meta text-[#5c6058]"><span className="mb-1.5 text-ui font-medium tabular-nums text-[#161815]">{g}</span><span className={cx("sprout grain block rounded-control", n === 5 ? "bg-leaf" : "bg-lime")} style={{ height: `${(g - 55) * 3.3}px`, "--n": n } as CSSProperties} /><span className="mt-2">{m}</span></p>)}</InView>
      </div>
      <p className="lifted relative -mt-3 ml-auto flex w-fit items-center gap-2.5 px-4 py-3 text-[15px] sm:-mr-4"><Icon name="circle-check" size={16} className="text-[#6fa02f]" />“The main button does nothing” is gone</p>
    </div>
    <ul className="divide-y divide-line-2 rounded-panel border border-line-2 bg-surface shadow-xs">{MORE.map((m) => (battles && m.icon === BATTLE.icon ? BATTLE : m)).map((m) => <li key={m.name}><Link href={m.to} className="group flex items-center gap-4 rounded-panel px-5 py-[17px] hover:bg-surface-2 sm:px-6"><span className="grid size-11 shrink-0 place-items-center rounded-control bg-lime-soft text-sage"><Icon name={m.icon} size={18} /></span><span className="min-w-0 flex-1"><span className="block text-[17px] font-medium leading-6">{m.name}</span><span className="block text-[15px] leading-[22px] text-fg-2">{m.say}</span></span>{go}</Link></li>)}</ul>
  </div>
);

/** What visitors can't do, beside the moment climbOS steps in. */
export const Limits = () => (
  <div className="grid overflow-clip rounded-panel border border-line-2 bg-surface shadow-xs lg:grid-cols-2">
    <div className="flex flex-col justify-center gap-11 p-7 sm:p-12 lg:p-16">
      <div><h2 className="font-display text-[36px] leading-[40px] tracking-[-0.03em] sm:text-[46px] sm:leading-[50px]">They never press the last button</h2><p className="mt-4 text-[17px] leading-7 text-fg-2">They may fill in a form, but climbOS stops every send, purchase and sign-up before it leaves the browser. Nothing is ordered and nobody gets an email.</p></div>
      <div><h2 className="font-display text-[36px] leading-[40px] tracking-[-0.03em] sm:text-[46px] sm:leading-[50px]">They can’t tell you what will sell</h2><p className="mt-4 text-[17px] leading-7 text-fg-2">They’re good at finding what is confusing, broken or off-putting, and poor at predicting how many real people will buy. Every report says so.</p></div>
    </div>
    <LastButton />
  </div>
);

const TEAMS: { path: Path; tone: Tone; art: ReactNode }[] = [
  { path: "/for/agencies", tone: "mist", art: <div className="lifted absolute inset-x-8 top-9 h-[270px] overflow-hidden"><p className="flex items-center gap-2.5 bg-[#2f6670] px-5 py-3.5 text-[15px] font-semibold text-white"><svg width="22" height="22" viewBox="0 0 26 26"><path d="M13 1l3.300 8.700L25 13l-8.700 3.300L13 25l-3.300-8.700L1 13l8.700-3.300z" fill="#fff" /></svg>Northlight Studio</p><p className="px-5 pt-5 font-display text-[26px] leading-[30px] tracking-[-0.02em]">Website review for Larkmoor Tea</p><div className="mt-4 space-y-3 px-5">{([["Clarity", 92], ["Navigation", 83], ["Trust", 42]] as const).map(([t, v]) => <p key={t} className="flex items-center gap-3 text-ui"><span className="w-20">{t}</span><span className="h-2 flex-1 rounded-full bg-[#e4e6df]"><i className="block h-full rounded-full bg-[#2f6670]" style={{ width: `${v}%` }} /></span><span className="tabular-nums">{v}</span></p>)}</div></div> },
  { path: "/for/online-shops", tone: "lime", art: <div className="absolute left-1/2 top-9 w-[250px] -translate-x-1/2"><div className="handset"><div className="mock phone h-[420px] bg-[#fffaf0]"><Shop page="basket" hot="delivery" /></div></div></div> },
  { path: "/for/marketing-teams", tone: "dawn", art: <div className="absolute inset-x-8 top-10">{([["rectangle-ad", "The ad", "5 of 6 tapped"], ["globe", "Its landing page", "3 of 5 stayed"], ["envelope", "The emails", "1 of 3 opened"]] as const).map(([i, t, r], n) => <p key={t} className="lifted relative mb-4 flex items-center gap-3 p-3 pr-4 text-[15px]" style={{ marginLeft: (2 - n) * 14, marginRight: n * 14 }}><span className="grid size-10 place-items-center rounded-control bg-lime-soft text-sage"><Icon name={i} size={16} /></span><span className="font-medium">{t}</span><span className="ml-auto text-ui text-[#5c6058]">{r}</span></p>)}</div> },
];
export const Teams = () => <ul className="grid gap-4 lg:grid-cols-3">{TEAMS.map((t) => { const p = page(t.path); return <li key={t.path}><Link href={t.path} className="group flex h-full flex-col rounded-panel border border-line-2 bg-surface p-2.5 shadow-xs hover:border-line-3 hover:shadow-sm"><span aria-hidden="true" className="relative block h-[290px] overflow-clip rounded-control"><Hill tone={t.tone} />{t.art}</span><span className="flex flex-1 flex-col px-4 pb-4 pt-6"><span className="font-display text-[32px] leading-9 tracking-[-0.025em]">{p.name}</span><span className="mt-2 text-[16px] leading-6 text-fg-2">{p.description}</span><span className="mt-auto flex items-center gap-2.5 pt-6 text-[15px] font-medium">See how they use it{go}</span></span></Link></li>; })}</ul>;

const GUIDES: [Path, string][] = [["/guides/why-people-leave-your-website", "door"], ["/guides/how-to-test-an-email", "envelope"], ["/guides/how-to-test-ad-copy", "bubbles"], ["/guides/simulated-users-or-real-people", "scales"]];
export const Reading = () => <ul className="-mx-5 flex snap-x gap-4 overflow-x-auto px-5 pb-2 sm:-mx-8 sm:px-8 xl:mx-0 xl:grid xl:grid-cols-4 xl:px-0">{GUIDES.map(([path, art]) => { const p = page(path); return <li key={path} className="w-[300px] shrink-0 snap-start xl:w-auto"><Link href={path} className="group relative flex h-[500px] flex-col overflow-clip rounded-panel p-6 text-[#161815]"><img src={`/site/pictures/${art}.webp`} alt="" width={800} height={1000} loading="lazy" className="drift absolute inset-0 size-full object-cover object-bottom" /><span className="relative font-display text-[29px] leading-[33px] tracking-[-0.025em]">{p.name}</span><span className="relative mt-2.5 text-[15px] leading-[22px]">{p.description}</span><span className={cx(btn, "relative mt-auto w-fit bg-white text-[#161815]")}>Read the guide{go}</span></Link></li>; })}</ul>;
