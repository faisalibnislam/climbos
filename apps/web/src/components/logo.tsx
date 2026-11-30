import Link from "next/link";

/** The v1 mark with the wordmark set in text, so it follows light and dark mode. */
// The wordmark artwork is 16852 × 2893; `size` is its height in pixels.
const LOGO_RATIO = 16852 / 2893;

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
