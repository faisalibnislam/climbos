import Link from "next/link";
import { Logo } from "@/components/ui";
import { HeaderAuth, MenuAuth, menuLinkClass, siteLinkClass } from "@/components/site/auth-cta";
import { MobileMenu, MobileMenuButton } from "@/components/site/mobile-menu";

// climbOS is an invite-only beta: the only call to action is Request a demo. No pricing, no sign-up.
const nav = [
  { href: "/#how", label: "How it works" },
  { href: "/#mac", label: "On your Mac" },
  { href: "/#features", label: "Features" },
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
      {/* Plain links: each loads a page, which closes the sheet. */}
      <MobileMenu>
        {nav.map((n) => (
          <a key={n.href} href={n.href} className={menuLinkClass}>
            {n.label}
          </a>
        ))}
        <a href="/demo" className={menuLinkClass}>
          Request a demo
        </a>
        <MenuAuth />
      </MobileMenu>
      <main className="flex-1">{children}</main>
      <footer className="bg-pine text-white dark:bg-shell">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-10 sm:flex-row sm:items-end sm:justify-between sm:px-6">
          <div className="flex flex-col gap-3">
            {/* The dark lockup: the mark keeps its colours, the wordmark turns near-white. */}
            <Link href="/" aria-label="climbOS home" className="inline-flex w-fit rounded-chip transition-opacity duration-150 hover:opacity-80">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/brand/climbos-logo-dark.svg" alt="climbOS" width={103} height={18} />
            </Link>
            <p className="text-meta text-white/70">Sales and marketing for small teams, on the Mac. Invite-only beta.</p>
          </div>
          <nav aria-label="Footer" className="-mx-3 flex flex-wrap">
            {[
              ["/demo", "Request a demo"],
              ["/privacy", "Privacy"],
              ["/terms", "Terms"],
            ].map(([href, label]) => (
              <Link key={href} href={href} className="inline-flex h-9 items-center rounded-control px-3 text-ui text-white/75 hover:bg-white/10 hover:text-white">
                {label}
              </Link>
            ))}
          </nav>
        </div>
      </footer>
    </div>
  );
}
