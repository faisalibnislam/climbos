/* eslint-disable @next/next/no-img-element */
export function Logo({ size = 20 }: { size?: number }) {
  const width = Math.round((size * 2939) / 512);
  return <><img src="/brand/climbos-logo.svg" alt="climbOS" width={width} height={size} className="dark:hidden" /><img src="/brand/climbos-logo-dark.svg" alt="climbOS" width={width} height={size} className="hidden dark:block" /></>;
}
