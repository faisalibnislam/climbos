import { avatarSrc, personName, type Person } from "@/lib/user-settings";

/** A person's photo, or their initial on a soft tile. Round. */
export function Avatar({ person, size = 28, className = "" }: { person: Person | null | undefined; size?: number; className?: string }) {
  const src = avatarSrc(person);
  const initial = personName(person).slice(0, 1).toUpperCase();
  const style = { width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.42)) };
  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={src} alt="" width={size} height={size} referrerPolicy="no-referrer" className={`shrink-0 rounded-full bg-hover object-cover ${className}`} style={style} />
    );
  }
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-full bg-lime font-semibold text-lime-ink ${className}`} style={style}>
      {initial}
    </span>
  );
}
