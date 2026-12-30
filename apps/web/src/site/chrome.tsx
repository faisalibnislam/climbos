"use client";
import { Dialog } from "@base-ui/react/dialog";
import { NavigationMenu as Nav } from "@base-ui/react/navigation-menu";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/ui/kit";
import { Logo } from "@/ui/logo";
import { btn, cx, wrap } from "./look";
import { Mini } from "./mini";
import { inGroup, page, type Page, type Path } from "./pages";

const SAMPLE = page("/sample");

type Item = Pick<Page, "path" | "name" | "note">;
const pick = (...paths: Path[]): Item[] => paths.map(page);
const ALL: Item = { path: "/test", name: "Everything else", note: "All the kinds of test in one list" };
/** The first menu once there are more kinds than fit in a row: four short columns, each about one moment. The page about all of them has a line of its own below. */
const KINDS: [string, Path[]][] = [
  ["On the web", ["/test/websites", "/test/competitors", "/test/listings-and-ai-answers"]], ["Sent to people", ["/test/emails", "/test/ads-and-social", "/test/documents"]],
  ["Watched, heard or read", ["/test/videos", "/test/music-and-audio", "/test/writing"]], ["Ideas, work and life", ["/test/ideas-and-names", "/test/jobs-and-career", "/test/everyday"]],
];
type Menu = { name: string; items: Item[]; /** Four across, for a short menu. */ wide?: boolean; more?: Item[]; groups?: [string, Item[]][]; /** Below the groups. */ rest?: Item };
const MENUS: Menu[] = [
  { name: "What you can test", items: [...inGroup("test").filter((p) => !p.waits), ALL] },
  { name: "Who it’s for", items: [...inGroup("for"), SAMPLE], wide: true },
  { name: "How it works", items: [...pick("/how-it-works", "/people", "/marketing-critics"), SAMPLE, ...pick("/questions", "/docs")] },
  { name: "Resources", items: pick("/blog", "/guides", "/checklists", "/tools", "/glossary", "/compare"), more: [{ path: "/blog/what-is-ai-user-testing", name: "What is AI user testing?" }, { path: "/blog/cart-abandonment-reasons", name: "Why carts get abandoned" }, { path: "/blog/how-many-people-usability-test", name: "How many testers you need" }] },
];
/** The resources are drawn with the blog's own objects. */
const PICTURE: Record<string, string> = { "/blog": "questions-after-a-usability-test", "/guides": "usability-test-tasks", "/checklists": "checklists", "/tools": "can-chatgpt-review-your-website", "/glossary": "glossary", "/compare": "compare" };
const To = ({ to, ...p }: { to: string } & Omit<React.ComponentProps<typeof Link>, "href">) => <Link href={to} {...p} />;
/** A link with its drawing. */
const Tile = ({ item }: { item: Item }) => <>{PICTURE[item.path] ? <span aria-hidden="true" className="relative block aspect-[230/135] overflow-hidden rounded-control">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={`/blog/${PICTURE[item.path]}-s.webp`} alt="" width={640} height={360} className="size-full object-cover transition-transform duration-500 group-hover:scale-105" /></span> : <Mini path={item.path} />}<span className="mt-3 flex items-center gap-1.5 px-1 text-[15px] font-medium leading-5">{item.name}<Icon name="arrow-right" size={10} className="-translate-x-1 opacity-0 transition group-hover:translate-x-0 group-hover:opacity-100" /></span>{item.note && <span className="mt-0.5 block px-1 pb-1 text-ui text-fg-2">{item.note}</span>}</>;
const tile = "group block h-full rounded-panel p-2 hover:bg-hover data-[active]:bg-lime-soft";

/** The developer documentation is listed only while the API is open to everyone. */
const listed = (items: Item[], api: boolean) => items.filter((i) => api || i.path !== "/docs");
/** The menus as they are now. `arrived` are the pages about types that waited until they could be started; without any, the menus are as short as they were. */
const menusOf = (api: boolean, arrived: Path[]): Menu[] => MENUS.map((m, n) => ({ ...m, items: listed(m.items, api), ...(!n && arrived.length ? { groups: KINDS.map(([name, all]): [string, Item[]] => [name, all.filter((p) => !page(p).waits || arrived.includes(p)).map(page)]), rest: { ...ALL, name: page("/test").name } } : {}) }));
/** In a short column a link has its drawing beside it. */
const Line = ({ item }: { item: Item }) => <><Mini path={item.path} className="w-[92px] shrink-0 lg:max-xl:w-16" /><span className="min-w-0"><span className="block text-[15px] font-medium leading-5">{item.name}</span>{item.note && <span className="mt-0.5 block text-ui text-fg-2">{item.note}</span>}</span></>;
const line = "group flex items-center gap-3 rounded-panel p-2 hover:bg-hover data-[active]:bg-lime-soft";
/** A bar that hangs from the top of the window, over the page. Each menu opens as wide as the bar itself. */
export function Header({ open, api, arrived }: { open: boolean; /** Developers may use the API, so its documentation is listed. */ api: boolean; arrived: Path[] }) {
  const menus = menusOf(api, arrived);
  const here = usePathname(), [menu, setMenu] = useState(false), bar = useRef<HTMLDivElement>(null);
  useEffect(() => setMenu(false), [here]);
  const top = "flex h-10 items-center gap-1.5 whitespace-nowrap rounded-control px-2.5 text-[15px] xl:px-3.5 font-medium text-fg-2 hover:bg-hover hover:text-fg data-[popup-open]:bg-lime-soft data-[popup-open]:text-fg";
  return (
    <header className="pointer-events-none sticky top-0 z-40 h-15">
      <div className={wrap}>
        <div ref={bar} className="pointer-events-auto relative flex h-15 items-center rounded-b-panel border border-t-0 border-line-2 bg-surface pl-4 pr-2 shadow-sm sm:pl-5">
          <span aria-hidden="true" className="absolute inset-x-3 -bottom-px h-0.5 overflow-hidden rounded-full"><span className="progress block size-full origin-left bg-leaf" /></span>
          <Link href="/" className="min-w-0 rounded-tiny" aria-label="climbOS home"><Logo size={22} /></Link>
          <Nav.Root className="mx-auto hidden lg:block" aria-label="Site" delay={40}>
            <Nav.List className="flex items-center gap-1">
              {menus.map((m) => (
                <Nav.Item key={m.name}>
                  <Nav.Trigger className={top}>{m.name}<Nav.Icon className="transition-transform duration-150 data-[popup-open]:rotate-180"><Icon name="chevron-down" size={9} /></Nav.Icon></Nav.Trigger>
                  <Nav.Content className="w-[calc(min(84rem,100vw)-64px)] p-3">
                    {m.groups ? <div className="grid grid-cols-4 gap-x-3">{m.groups.map(([name, all]) => <div key={name}><h3 className="px-2 pb-1.5 pt-1 text-ui text-fg-2">{name}</h3><ul className="grid gap-1">{all.map((i) => <li key={i.path}><Nav.Link closeOnClick active={here === i.path} render={<To to={i.path} />} className={line}><Line item={i} /></Nav.Link></li>)}</ul></div>)}</div>
                      : <ul className={cx("grid gap-1", m.wide || m.items.length === 4 ? "grid-cols-4" : m.items.length === 5 ? "grid-cols-5" : "grid-cols-6")}>{m.items.map((i) => <li key={i.path}><Nav.Link closeOnClick active={here === i.path} render={<To to={i.path} />} className={tile}><Tile item={i} /></Nav.Link></li>)}</ul>}
                    {m.rest && <p className="mx-2 mt-2 border-t border-line-2 pb-1 pt-4 text-ui"><Nav.Link closeOnClick active={here === m.rest.path} render={<To to={m.rest.path} />} className="group inline-flex items-center gap-2 rounded-tiny font-medium hover:text-sage hover:underline underline-offset-3">{m.rest.name}<span className="font-normal text-fg-2">{m.rest.note}</span><Icon name="arrow-right" size={10} /></Nav.Link></p>}
                    {m.more && <ul className="mx-2 mt-2 flex flex-wrap items-center gap-x-7 gap-y-2 border-t border-line-2 px-1 pb-1 pt-4 text-ui"><li className="text-fg-2">Popular</li>{m.more.map((i) => <li key={i.path}><Nav.Link closeOnClick render={<Link href={i.path} />} className="rounded-tiny font-medium hover:text-sage hover:underline underline-offset-3">{i.name}</Nav.Link></li>)}</ul>}
                  </Nav.Content>
                </Nav.Item>
              ))}
              <Nav.Item><Nav.Link render={<Link href="/pricing" />} active={here === "/pricing"} className={cx(top, "data-[active]:text-fg")}>Pricing</Nav.Link></Nav.Item>
            </Nav.List>
            <Nav.Portal><Nav.Positioner anchor={bar} sideOffset={8} align="center" collisionPadding={8} className="z-50 h-(--positioner-height) w-(--positioner-width) max-w-(--available-width)"><Nav.Popup className="pop h-(--popup-height) w-(--popup-width) overflow-hidden rounded-panel border border-line-2 bg-surface text-fg shadow-lg"><Nav.Viewport className="relative size-full" /></Nav.Popup></Nav.Positioner></Nav.Portal>
          </Nav.Root>
          <div className="ml-auto flex shrink-0 items-center gap-2 pl-2 lg:ml-0 lg:pl-0">
            <Link href="/sign-in" className={cx(btn, "border border-line-2 bg-surface hover:border-line-3 hover:bg-surface-2")}>Sign in</Link>
            <Link href="/sign-in?new=1" className={cx(btn, "bg-lime text-lime-ink hover:bg-lime-hover", open ? "max-sm:hidden" : "max-md:hidden lg:max-[1140px]:hidden")}>{open ? "Sign up" : "Request an invitation"}</Link>
            <Dialog.Root open={menu} onOpenChange={setMenu}>
              <Dialog.Trigger aria-label="Menu" className="flex size-11 items-center justify-center rounded-control border border-line-2 bg-surface shadow-xs lg:hidden"><Icon name="bars" size={15} /></Dialog.Trigger>
              <Dialog.Portal>
                <Dialog.Popup className="fixed inset-0 z-50 overflow-y-auto bg-surface text-fg">
                  <div className={`${wrap} sticky top-0 z-10 bg-surface`}><div className="flex h-15 items-center rounded-b-panel border border-t-0 border-line-2 pl-4 pr-2.5 shadow-sm"><Logo size={22} /><Dialog.Title className="sr-only">Menu</Dialog.Title><Dialog.Close aria-label="Close the menu" className="ml-auto flex size-11 items-center justify-center rounded-control border border-line-2 shadow-xs"><Icon name="xmark" size={15} /></Dialog.Close></div></div>
                  <nav aria-label="Site" className={`${wrap} pb-16`}>
                    <Link href="/pricing" onClick={() => setMenu(false)} className="mt-5 flex items-center justify-between gap-4 rounded-panel border border-line-2 p-4"><span><span className="block font-display text-site-title">Pricing</span><span className="mt-0.5 block text-ui text-fg-2">{page("/pricing").note}</span></span><Icon name="arrow-right" size={13} /></Link>
                    {menus.map((m) => <div key={m.name} className="pt-8"><h2 className="font-display text-site-headline">{m.name}</h2>{m.groups ? <div className="-mx-2 mt-1 grid gap-x-4 sm:grid-cols-2">{m.groups.map(([name, all]) => <div key={name}><h3 className="px-2 pb-1 pt-4 text-ui text-fg-2">{name}</h3><ul>{all.map((i) => <li key={i.path}><To to={i.path} onClick={() => setMenu(false)} className={line}><Line item={i} /></To></li>)}</ul></div>)}{m.rest && <ul className="mt-3 border-t border-line-2 pt-3 sm:col-span-2"><li><To to={m.rest.path} onClick={() => setMenu(false)} className={line}><Line item={m.rest} /></To></li></ul>}</div>
                      : <ul className="-mx-2 mt-2 grid grid-cols-2 gap-1 sm:grid-cols-3">{m.items.map((i) => <li key={i.path}><To to={i.path} onClick={() => setMenu(false)} className={tile}><Tile item={i} /></To></li>)}</ul>}</div>)}
                  </nav>
                </Dialog.Popup>
              </Dialog.Portal>
            </Dialog.Root>
          </div>
        </div>
      </div>
    </header>
  );
}

const COLUMNS: [string, Item[]][] = [
  ["What you can test", [page("/test"), ...inGroup("test")]], ["Who it’s for", inGroup("for")],
  ["How it works", [...pick("/how-it-works", "/people", "/marketing-critics"), SAMPLE, ...pick("/pricing", "/questions", "/docs")]], ["Resources", pick("/blog", "/guides", "/checklists", "/tools", "/glossary", "/compare")],
];
export function Footer({ api, arrived }: { api: boolean; arrived: Path[] }) {
  const link = "rounded-tiny text-fg-2 hover:text-fg";
  return (
    <footer className="theme-dark grain-dark relative bg-[#171f13] text-fg">
      <div className={`${wrap} pb-10 pt-16`}>
        <nav aria-label="All pages" className="grid grid-cols-2 gap-x-8 gap-y-10 md:grid-cols-4">
          {COLUMNS.map(([name, items]) => <div key={name}><h2 className="font-display text-[19px] leading-6">{name}</h2><ul className="mt-4 space-y-2.5 text-body">{listed(items, api).filter((i) => !page(i.path as Path).waits || arrived.includes(i.path as Path)).map((i) => <li key={i.path}><To to={i.path} className={link}>{i.name}</To></li>)}</ul></div>)}
        </nav>
        <div className="mt-16 flex flex-wrap items-end justify-between gap-x-10 gap-y-6 border-t border-line-2 pt-8">
          <div><Logo size={22} /><p className="mt-3 text-ui text-fg-2">Space Cherries LLC, 5242 Elbetee Lane, Alexandria, VA 22312, United States</p></div>
          <ul className="flex gap-6 text-ui">{pick("/about", "/brand", "/terms", "/privacy").map((i) => <li key={i.path}><Link href={i.path} className={link}>{i.name}</Link></li>)}</ul>
        </div>
      </div>
    </footer>
  );
}
