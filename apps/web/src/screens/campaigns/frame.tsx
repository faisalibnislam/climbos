"use client";
// An email drawn by the code that sends it. It stands in a frame of its own where no script runs and nothing can reach climbOS.
import { cx } from "@/ui/kit";

export const EmailFrame = ({ html, title, className }: { html: string; title: string; className?: string }) => <iframe title={title} sandbox="" srcDoc={html} referrerPolicy="no-referrer" className={cx("theme-light block bg-[#f4f4f2]", className)} />;
/** A small picture of it, 160px wide. */
export const EmailThumb = ({ html }: { html: string }) => <div aria-hidden inert className="relative h-[200px] w-40 shrink-0 overflow-hidden rounded-chip border border-line-2"><iframe title="The email, small" tabIndex={-1} sandbox="" srcDoc={html} referrerPolicy="no-referrer" className="absolute left-0 top-0 h-[800px] w-[640px] origin-top-left scale-25" /></div>;
