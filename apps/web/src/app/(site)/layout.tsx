import Link from "next/link";
import { Logo } from "@/components/ui";
import { HeaderAuth, MenuAuth, menuLinkClass, siteLinkClass } from "@/components/site/auth-cta";
import { MobileMenu, MobileMenuButton } from "@/components/site/mobile-menu";

const SOURCE = "https://github.com/faisalibnislam/climbos";

const nav = [
  { href: "/#how", label: "How it works" },
  { href: "/pricing", label: "Pricing" },
  { href: SOURCE, label: "Open source" },
];

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-full flex-1 flex-col bg-surface">
      <header className="sticky top-0 z-20 border-b border-line bg-surface/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <Logo />
          <div className="flex min-w-0 items-center gap-1">
            <nav aria-label="Site" className="flex items-center gap-1 max-md:hidden">
              {nav.map((n) => (
                <Link key={n.href} href={n.href} className={siteLinkClass}>
                  {n.label}
                </Link>
              ))}
            </nav>
            <HeaderAuth />
            <MobileMenuButton />
          </div>
        </div>
      </header>
      {/* Plain links: each loads a page, which closes the sheet. How it works is on the home page itself. */}
      <MobileMenu>
        {nav
          .filter((n) => n.href !== "/#how")
          .map((n) => (
            <a key={n.href} href={n.href} className={menuLinkClass}>
              {n.label}
            </a>
          ))}
        <a href="/demo" className={menuLinkClass}>
          Request a demo
        </a>
        <div className="my-1 h-px bg-line" />
        <MenuAuth />
      </MobileMenu>
      <main className="flex-1">{children}</main>
      <footer className="border-t border-line bg-shell">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex flex-col gap-1">
            <Logo size={16} />
            <p className="text-meta text-fg-2">Open source under AGPL-3.0. Hosted at climbos.app.</p>
          </div>
          <nav aria-label="Footer" className="-mx-3 flex flex-wrap">
            {[
              ["/#how", "How it works"],
              ["/pricing", "Pricing"],
              ["/demo", "Request a demo"],
              ["/privacy", "Privacy"],
              ["/terms", "Terms"],
              [SOURCE, "Source code"],
            ].map(([href, label]) => (
              <Link key={href} href={href} className={siteLinkClass}>
                {label}
              </Link>
            ))}
          </nav>
        </div>
      </footer>
    </div>
  );
}
