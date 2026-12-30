"use client";
// Things that can be copied, each saying so when it is done.
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { IconButton, Icon } from "@/ui/kit";
import { cx } from "../look";

function useCopied(): [boolean, (text: string) => void] {
  const [done, setDone] = useState(false);
  useEffect(() => { if (!done) return; const t = setTimeout(() => setDone(false), 1600); return () => clearTimeout(t); }, [done]);
  return [done, (text) => void navigator.clipboard.writeText(text).then(() => setDone(true), () => {})];
}
/** A value that can be selected, with a button to copy it. */
export function Value({ text, name }: { text: string; name: string }) {
  const [done, copy] = useCopied();
  return <span className="inline-flex items-center gap-1 whitespace-nowrap"><code className="font-mono text-code">{text}</code><button type="button" aria-label={`Copy ${name}, ${text}`} onClick={() => copy(text)} className="grid size-8 shrink-0 place-items-center rounded-chip text-fg-3 hover:bg-hover hover:text-fg max-lg:size-11"><Icon name={done ? "check" : "copy"} size={12} /></button><span role="status" className={done ? "text-ui text-sage" : "sr-only"}>{done ? "Copied" : ""}</span></span>;
}
/** A field of color that copies its own value. */
export function Swatch({ hex, name, className, style, children }: { hex: string; name: string; className?: string; style?: CSSProperties; children?: ReactNode }) {
  const [done, copy] = useCopied();
  return <button type="button" aria-label={`Copy ${name}, ${hex}`} onClick={() => copy(hex)} className={cx("group flex flex-col items-start text-left focus-visible:z-10", className)} style={{ background: hex, ...style }}>{children}<span className="mt-auto flex items-center gap-1.5 font-mono text-code"><span role="status">{done ? "Copied" : hex}</span><Icon name={done ? "check" : "copy"} size={11} /></span></button>;
}
/** Copies the address of a section. */
export function SectionLink({ id, name }: { id: string; name: string }) {
  const [done, copy] = useCopied();
  return <span className="inline-flex shrink-0"><IconButton name={done ? "check" : "copy"} title={done ? "Link copied" : `Copy the link to ${name}`} kind="ghost" className="max-lg:h-11! max-lg:w-11!" onClick={() => copy(`${location.origin}${location.pathname}#${id}`)} /><span role="status" className="sr-only">{done ? "Link copied" : ""}</span></span>;
}
