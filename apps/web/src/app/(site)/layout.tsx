import localFont from "next/font/local";
import Link from "next/link";
import { Logo } from "@/components/ui";
import { HeaderAuth, MenuAuth, menuLinkClass } from "@/components/site/auth-cta";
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

// climbOS is an invite-only beta: the only call to action is Request a demo. No pricing, no sign-up, and the header
// carries no page links (the owner's call): just the big centred logo and sign-in; Request a demo sits in the hero.

const footerColumns: { title: string; links: [string, string][] }[] = [
  { title: "Product", links: [["/#product", "Product"], ["/demo", "Request a demo"]] },
  { title: "Company", links: [["/privacy", "Privacy"], ["/terms", "Terms"]] },
];

const wrap = "mx-auto w-full max-w-[64rem] px-5 sm:px-8";

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    // The public site keeps one look whatever the visitor's theme: the header sits on the hero's deep green, so it takes
    // the dark theme (light text, the light logo); the page and footer take the light one.
    <div className={`${reckless.variable} flex min-h-full flex-1 flex-col bg-white text-lime-ink`}>
      <div className="theme-dark bg-lime-ink">
        <header className={`${wrap} grid grid-cols-[1fr_auto_1fr] items-center gap-3 pb-1 pt-9`}>
          <span />
          <Logo size={40} />
          <div className="flex min-w-0 items-center justify-end gap-1">
            <HeaderAuth />
            <MobileMenuButton />
          </div>
        </header>
        {/* Plain links: each loads a page, which closes the sheet. */}
        <MobileMenu>
          <a href="/demo" className={menuLinkClass}>
            Request a demo
          </a>
          <MenuAuth />
        </MobileMenu>
      </div>
      <div className="theme-light flex flex-1 flex-col">
        <main className="flex-1">{children}</main>
      </div>
      {/* The footer continues the demo section's fade into the hero's deep green, so it takes the dark theme. */}
      <div className="theme-dark bg-lime-ink">
        <footer>
          <div className={`${wrap} grid gap-10 py-14 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] sm:py-16`}>
            <div className="flex flex-col items-start gap-4">
              <Logo />
              <p className="max-w-[40ch] text-meta text-fg-2">
                climbOS is one Mac app for outbound sales: find the people who fit, email them from your own mailbox, sort every reply and track the deals.
                Nothing sends until an owner approves it. An invite-only beta for Macs with Apple silicon.
              </p>
            </div>
            {footerColumns.map((col) => (
              <nav key={col.title} aria-label={col.title} className="flex flex-col gap-1">
                <p className="pb-2 text-meta text-fg-3">{col.title}</p>
                {col.links.map(([href, label]) => (
                  <Link key={href} href={href} className="-mx-2 inline-flex h-8 w-fit items-center rounded-control px-2 text-ui text-fg hover:bg-hover">
                    {label}
                  </Link>
                ))}
              </nav>
            ))}
          </div>
        </footer>
      </div>
    </div>
  );
}
