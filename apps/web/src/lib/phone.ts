"use client";
import { useSyncExternalStore } from "react";

const query = () => (typeof matchMedia === "function" ? matchMedia("(max-width: 767px)") : null);
const listen = (l: () => void) => { const q = query(); q?.addEventListener("change", l); return () => q?.removeEventListener("change", l); };
/** Is the window as narrow as a phone's? For what has to be counted differently there. Looks alone belong in CSS. */
export const usePhone = () => useSyncExternalStore(listen, () => query()?.matches ?? false, () => false);
