// Shown wherever a workspace is: the switcher, the command palette, All workspaces.

/** A workspace's logo fitted in a square on a neutral tile (never stretched or cropped), else its initial. */
export function WorkspaceTile({ name, logo, size = 24 }: { name: string; logo?: string | null; size?: number }) {
  if (logo) {
    return (
      <span className="grid shrink-0 place-items-center overflow-hidden rounded-[6px] border border-line bg-white p-0.5" style={{ width: size, height: size }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={logo} alt="" width={size} height={size} decoding="async" className="size-full object-contain" />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center rounded-[6px] bg-pine font-semibold text-lime"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.45) }}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}
