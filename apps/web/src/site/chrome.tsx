"use client";
import { Dialog } from "@base-ui/react/dialog";
import { NavigationMenu as Nav } from "@base-ui/react/navigation-menu";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { ButtonLink, Icon } from "@/ui/kit";
import { Logo } from "@/ui/logo";
import { cx, wrap } from "./look";
import { inGroup, page, type Page, type Path } from "./pages";

/** The example report is a plain file, so its link loads it instead of asking the app for a page. */
const SAMPLE = { path: "/sample", name: "Example report", note: "A whole report, from a shop we made up" };
type Item = Pick<Page, "path" | "name" | "note">;
const pick = (...paths: Path[]): Item[] => paths.map(page);
const MENUS: { name: string; items: Item[]; all?: Item }[] = [
  { name: "What you can test", items: inGroup("test"), all: page("/test") },
  { name: "Who it’s for", items: inGroup("for") },
  { name: "Learn", items: [...pick("/how-it-works", "/people"), SAMPLE, ...pick("/guides", "/questions", "/docs")] },
];
const To = ({ to, ...p }: { to: string } & Omit<React.ComponentProps<"a">, "href">) => (to === SAMPLE.path ? <a href={to} {...p} /> : <Link href={to} {...p} />);
const Entry = ({ item, tall }: { item: Item; tall?: boolean }) => <><span className={cx("block font-medium", tall ? "text-[17px] leading-6" : "text-body")}>{item.name}</span>{item.note && <span className="block text-ui text-fg-2">{item.note}</span>}</>;

export function Header({ open }: { open: boolean }) {
  const here = usePathname(), [menu, setMenu] = useState(false);
  useEffect(() => setMenu(false), [here]);
  const top = "flex h-9 items-center gap-1.5 rounded-control px-3 text-body text-fg-2 hover:bg-hover hover:text-fg data-[popup-open]:bg-hover data-[popup-open]:text-fg";
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-surface">
      <div className={`${wrap} flex h-16 items-center`}>
        <Link href="/" className="mr-5 rounded-tiny" aria-label="climbOS home"><Logo size={22} /></Link>
        <Nav.Root className="hidden lg:block" aria-label="Site">
          <Nav.List className="flex items-center gap-0.5">
            {MENUS.map((m) => (
              <Nav.Item key={m.name}>
                <Nav.Trigger className={top}>{m.name}<Nav.Icon className="transition-transform duration-150 data-[popup-open]:rotate-180"><Icon name="chevron-down" size={9} /></Nav.Icon></Nav.Trigger>
                <Nav.Content className="w-[340px] p-2">
                  <ul>{m.items.map((i) => <li key={i.path}><Nav.Link closeOnClick active={here === i.path} render={<To to={i.path} />} className="block rounded-control px-3 py-2.5 hover:bg-hover data-[active]:bg-lime-soft"><Entry item={i} /></Nav.Link></li>)}</ul>
                  {m.all && <div className="mt-1 border-t border-line pt-1"><Nav.Link closeOnClick render={<Link href={m.all.path} />} className="block rounded-control px-3 py-2.5 text-body font-medium text-sage hover:bg-hover">{m.all.name}</Nav.Link></div>}
                </Nav.Content>
              </Nav.Item>
            ))}
            <Nav.Item><Nav.Link render={<Link href="/pricing" />} active={here === "/pricing"} className={top}>Pricing</Nav.Link></Nav.Item>
          </Nav.List>
          <Nav.Portal><Nav.Positioner sideOffset={8} align="start" className="z-50 h-(--positioner-height) w-(--positioner-width) max-w-(--available-width)"><Nav.Popup className="pop h-(--popup-height) w-(--popup-width) overflow-hidden rounded-panel border border-line-2 bg-surface text-fg shadow-lg"><Nav.Viewport className="relative size-full" /></Nav.Popup></Nav.Positioner></Nav.Portal>
        </Nav.Root>
        <div className="ml-auto flex items-center gap-2">
          <ButtonLink href="/sign-in" kind={open ? "ghost" : "primary"}>Sign in</ButtonLink>
          {open && <ButtonLink href="/sign-in?new=1" kind="primary">Sign up</ButtonLink>}
          <Dialog.Root open={menu} onOpenChange={setMenu}>
            <Dialog.Trigger aria-label="Menu" className="flex size-9 items-center justify-center rounded-control border border-line-2 lg:hidden"><Icon name="bars" size={15} /></Dialog.Trigger>
            <Dialog.Portal>
              <Dialog.Popup className="fixed inset-0 z-50 overflow-y-auto bg-surface text-fg">
                <div className={`${wrap} flex h-16 items-center border-b border-line`}><Logo size={22} /><Dialog.Title className="sr-only">Menu</Dialog.Title><Dialog.Close aria-label="Close the menu" className="ml-auto flex size-9 items-center justify-center rounded-control border border-line-2"><Icon name="xmark" size={15} /></Dialog.Close></div>
                <nav aria-label="Site" className={`${wrap} pb-16 pt-4`}>
                  {MENUS.map((m) => <div key={m.name} className="border-b border-line py-5"><h2 className="font-display text-site-title">{m.name}</h2><ul className="mt-2">{[...m.items, ...(m.all ? [m.all] : [])].map((i) => <li key={i.path}><To to={i.path} onClick={() => setMenu(false)} className="block rounded-control py-2.5"><Entry tall item={i} /></To></li>)}</ul></div>)}
                  <Link href="/pricing" onClick={() => setMenu(false)} className="block py-5 font-display text-site-title">Pricing</Link>
                </nav>
              </Dialog.Popup>
            </Dialog.Portal>
          </Dialog.Root>
        </div>
      </div>
    </header>
  );
}

const COLUMNS: [string, Item[]][] = [
  ["What you can test", [page("/test"), ...inGroup("test")]], ["Who it’s for", inGroup("for")],
  ["Learn", [...pick("/how-it-works", "/people"), SAMPLE, ...pick("/pricing", "/questions", "/docs")]], ["Guides", inGroup("guide")],
];
export function Footer() {
  const link = "rounded-tiny text-fg-2 hover:text-fg";
  return (
    <footer className="theme-dark bg-[#171f13] text-fg">
      <div className={`${wrap} pb-10 pt-16`}>
        <nav aria-label="All pages" className="grid grid-cols-2 gap-x-8 gap-y-10 md:grid-cols-4">
          {COLUMNS.map(([name, items]) => <div key={name}><h2 className="font-display text-[19px] leading-6">{name}</h2><ul className="mt-4 space-y-2.5 text-body">{items.map((i) => <li key={i.path}><To to={i.path} className={link}>{i.name}</To></li>)}</ul></div>)}
        </nav>
        <div className="mt-16 flex flex-wrap items-end justify-between gap-x-10 gap-y-6 border-t border-line-2 pt-8">
          <div><Logo size={22} /><p className="mt-3 text-ui text-fg-2">Space Cherries LLC, 5242 Elbetee Lane, Alexandria, VA 22312, United States</p></div>
          <ul className="flex gap-6 text-ui">{pick("/about", "/terms", "/privacy").map((i) => <li key={i.path}><Link href={i.path} className={link}>{i.name}</Link></li>)}</ul>
        </div>
      </div>
    </footer>
  );
}
