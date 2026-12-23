"use client";
import { useSyncExternalStore } from "react";

const page = () => (typeof document === "undefined" ? null : document.querySelector("main"));
const narrow = () => { const w = page()?.clientWidth; return w ? w < 768 : typeof matchMedia === "function" && matchMedia("(max-width: 767px)").matches; };
const listen = (l: () => void) => {
  const el = page(), o = el && typeof ResizeObserver === "function" ? new ResizeObserver(l) : null;
  if (el) o?.observe(el);
  addEventListener("resize", l);
  return () => { o?.disconnect(); removeEventListener("resize", l); };
};
/** Is the page as narrow as a phone's, beside the sidebar? For what has to be counted differently there. Looks alone belong in CSS (`@max-[768px]/page:`). */
export const usePhone = () => useSyncExternalStore(listen, narrow, () => false);
