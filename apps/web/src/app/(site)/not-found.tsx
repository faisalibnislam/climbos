import Link from "next/link";
import { btn } from "@/site/look";
export default function NotFound() {
  return <div className="mx-auto w-full max-w-[84rem] px-5 pb-48 pt-20 sm:px-8"><h1 className="font-display text-site-display">This page isn’t here</h1><p className="mt-5 text-site-lede text-fg-2">The address may be mistyped, or the page has moved.</p><div className="mt-8"><Link href="/" className={`${btn} bg-lime text-lime-ink hover:bg-lime-hover`}>Go to the home page</Link></div></div>;
}
