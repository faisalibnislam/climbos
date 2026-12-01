import Link from "next/link";

// The full-colour logo (mark and wordmark), 2968 × 512; `size` is its height in pixels.
// The dark version only swaps the wordmark's black for near-white; the mark keeps its colours.
const LOGO_RATIO = 2939 / 512;

export function Logo({ href = "/", size = 20 }: { href?: string; size?: number }) {
  const width = Math.round(size * LOGO_RATIO);
  return (
    <Link href={href} aria-label="climbOS home" className="inline-flex items-center rounded-chip transition-opacity duration-150 hover:opacity-80">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/climbos-logo.svg" alt="climbOS" width={width} height={size} className="dark:hidden" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/climbos-logo-dark.svg" alt="climbOS" width={width} height={size} className="hidden dark:block" />
    </Link>
  );
}

/** The logo mark alone (the green stairs), for tight spots like the collapsed sidebar. */
export function LogoMark({ href = "/", size = 24 }: { href?: string; size?: number }) {
  return (
    <Link href={href} aria-label="climbOS home" className="inline-flex items-center rounded-chip transition-opacity duration-150 hover:opacity-80">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/climbos-mark.svg" alt="climbOS" width={size} height={size} />
    </Link>
  );
}
