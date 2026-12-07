import localFont from "next/font/local";
import Link from "next/link";
import { Logo } from "@/components/ui";
import { HeaderAuth, MenuAuth, menuLinkClass, siteLinkClass } from "@/components/site/auth-cta";
import { MobileMenu, MobileMenuButton } from "@/components/site/mobile-menu";
import "./site.css";

// Reckless Neue sets every title on the public site; Inter (from the root layout) does the rest.
const reckless = localFont({
  variable: "--font-reckless",
  display: "swap",
  src: [
    { path: "../fonts/reckless/RecklessNeue-Regular.woff2", weight: "400", style: "normal" },
    { path: "../fonts/reckless/RecklessNeue-RegularItalic.woff2", weight: "400", style: "italic" },
    { path: "../fonts/reckless/RecklessNeue-Medium.woff2", weight: "500", style: "normal" },
    { path: "../fonts/reckless/RecklessNeue-MediumItalic.woff2", weight: "500", style: "italic" },
    { path: "../fonts/reckless/RecklessNeue-SemiBold.woff2", weight: "600", style: "normal" },
    { path: "../fonts/reckless/RecklessNeue-SemiBoldItalic.woff2", weight: "600", style: "italic" },
  ],
});

// climbOS is an invite-only beta: the only call to action is Request a demo. No pricing, no sign-up.
const nav = [
  { href: "/#how", label: "How it works" },
  { href: "/#features", label: "Features" },
  { href: "/#mac", label: "Why climbOS" },
  { href: "/#faq", label: "FAQ" },
];

const footerColumns: { title: string; links: [string, string][] }[] = [
  { title: "Product", links: [["/#how", "How it works"], ["/#features", "Features"], ["/#mac", "Why climbOS"], ["/#faq", "FAQ"]] },
  { title: "Company", links: [["/demo", "Request a demo"], ["/privacy", "Privacy"], ["/terms", "Terms"]] },
];

const wrap = "mx-auto w-full max-w-[80rem] px-5 sm:px-8";

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    // The public site is always dark (theme-dark), whatever the visitor's theme; lime is its one accent.
    <div className={`${reckless.variable} theme-dark flex min-h-full flex-1 flex-col bg-shell text-fg`}>
      <header className="sticky top-0 z-20 border-b border-line bg-shell/80 backdrop-blur-md">
        {/* Logo left, the page links centred, the one action right. */}
        <div className={`${wrap} grid h-14 grid-cols-[1fr_auto] items-center gap-3 md:grid-cols-[1fr_auto_1fr]`}>
          <Logo />
          <nav aria-label="Site" className="flex items-center gap-1 max-md:hidden">
            {nav.map((n) => (
              <Link key={n.href} href={n.href} className={siteLinkClass}>
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="flex min-w-0 items-center justify-end gap-1">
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
      <footer>
        <div className={`${wrap} flex flex-col gap-12 border-t border-line-2 pb-8 pt-14 sm:pt-16`}>
          <div className="grid gap-10 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <div className="flex flex-col gap-3">
              <p className="font-display text-site-title">Outbound sales for small teams, in one Mac app.</p>
              <p className="max-w-[40ch] text-body text-fg-2">An invite-only beta for Macs with Apple silicon.</p>
            </div>
            {footerColumns.map((col) => (
              <nav key={col.title} aria-label={col.title} className="flex flex-col gap-1">
                <p className="pb-2 text-meta text-fg-3">{col.title}</p>
                {col.links.map(([href, label]) => (
                  <Link key={href} href={href} className="-mx-2 inline-flex h-8 w-fit items-center rounded-control px-2 text-ui text-fg-2 hover:bg-hover hover:text-fg">
                    {label}
                  </Link>
                ))}
              </nav>
            ))}
          </div>
          {/* The dark lockup across the full width: the mark keeps its colours, the wordmark turns near-white. */}
          <Link href="/" aria-label="climbOS home" className="block rounded-panel transition-opacity duration-150 hover:opacity-90">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/climbos-logo-dark.svg" alt="" width={2939} height={512} className="block h-auto w-full opacity-90" />
          </Link>
        </div>
      </footer>
    </div>
  );
}
