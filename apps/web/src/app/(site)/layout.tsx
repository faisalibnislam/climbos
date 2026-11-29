import Link from "next/link";
import { ButtonLink, Logo } from "@/components/ui";

const nav = [
  { href: "/#how", label: "How it works" },
  { href: "/pricing", label: "Pricing" },
  { href: "https://github.com/faisalibnislam/climbos", label: "Open source" },
];

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-full flex-1 flex-col bg-surface">
      <header className="sticky top-0 z-20 border-b border-line bg-surface/85 backdrop-blur">
        <nav className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <Logo />
          <div className="flex items-center gap-1">
            {nav.map((n) => (
              <Link key={n.href} href={n.href} className="hidden rounded-md px-2.5 py-1.5 text-[13px] text-fg-2 hover:bg-hover hover:text-fg sm:inline-flex">
                {n.label}
              </Link>
            ))}
            <Link href="/sign-in" className="rounded-md px-2.5 py-1.5 text-[13px] text-fg-2 hover:bg-hover hover:text-fg">
              Sign in
            </Link>
            <ButtonLink href="/sign-in" size="sm">Start free</ButtonLink>
          </div>
        </nav>
      </header>
      <main className="flex-1">{children}</main>
      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-6 text-[13px] text-fg-3 sm:px-6">
          <p>Open source under AGPL-3.0. Hosted at climbos.app.</p>
          <div className="flex gap-1">
            {[["/privacy", "Privacy"], ["/terms", "Terms"], ["https://github.com/faisalibnislam/climbos", "Source code"]].map(([href, label]) => (
              <Link key={href} href={href} className="rounded-md px-2 py-1 hover:bg-hover hover:text-fg">{label}</Link>
            ))}
          </div>
        </div>
      </footer>
    </div>
  );
}
