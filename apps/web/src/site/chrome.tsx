"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ButtonLink, IconButton, Menu } from "@/ui/kit";
import { Logo } from "@/ui/logo";

export const wrap = "mx-auto w-full max-w-[72rem] px-5 sm:px-8";
const LINKS = [["Example report", "/sample"], ["Pricing", "/#pricing"], ["Mac app", "/#mac"], ["Developers", "/docs"]] as const;

export function Header() {
  const router = useRouter(), go = (to: string) => (to === "/sample" ? location.assign(to) : router.push(to));
  return (
    <header className={`${wrap} flex h-18 items-center gap-7`}>
      <Link href="/" className="rounded-tiny" aria-label="climbOS home"><Logo size={22} /></Link>
      <nav aria-label="Site" className="hidden gap-6 text-body md:flex">
        {LINKS.map(([name, to]) => to === "/sample" ? <a key={to} href={to} className="rounded-tiny text-fg-2 hover:text-fg">{name}</a> : <Link key={to} href={to} className="rounded-tiny text-fg-2 hover:text-fg">{name}</Link>)}
      </nav>
      <div className="ml-auto flex items-center gap-2">
        <ButtonLink href="/sign-in" kind="ghost" className="hidden! sm:inline-flex!">Sign in</ButtonLink>
        <ButtonLink href="/sign-in?new=1" kind="primary">Test a website</ButtonLink>
        <span className="md:hidden"><Menu trigger={<IconButton name="bars" title="Menu" />} items={[...LINKS.map(([title, to]) => ({ title, onClick: () => go(to) })), null, { title: "Sign in", onClick: () => go("/sign-in") }]} /></span>
      </div>
    </header>
  );
}
export function Footer() {
  return (
    <footer className="theme-dark bg-[#171f13] text-fg">
      <div className={`${wrap} flex flex-wrap items-end justify-between gap-x-12 gap-y-8 py-12`}>
        <div>
          <Logo size={22} />
          <p className="mt-4 text-ui text-fg-2">Space Cherries LLC, 5242 Elbetee Lane, Alexandria, VA 22312, United States</p>
        </div>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-2 text-ui">
          {[...LINKS, ["Terms", "/terms"], ["Privacy", "/privacy"]].map(([name, to]) => <a key={to} href={to} className="rounded-tiny text-fg-2 hover:text-fg">{name}</a>)}
        </nav>
      </div>
    </footer>
  );
}
