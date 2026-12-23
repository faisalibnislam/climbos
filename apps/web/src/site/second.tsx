"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
/** The quieter of the two buttons. On the page it would lead to, it leads on instead. */
export function Second({ className }: { className: string }) {
  const [to, name] = usePathname() === "/how-it-works" ? ["/test", "See what you can test"] : ["/how-it-works", "See how it works"];
  return <Link href={to!} className={className}>{name}</Link>;
}
