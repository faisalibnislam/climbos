"use client";
// How wide the sidebar is, kept on this device.
import { useCallback, useState } from "react";

export const SIDEBAR = { min: 200, max: 360, usual: 240 } as const;
const KEY = "climbos.sidebarWidth";

export function clampWidth(px: number): number {
  if (!Number.isFinite(px)) return SIDEBAR.usual;
  return Math.min(SIDEBAR.max, Math.max(SIDEBAR.min, Math.round(px)));
}
export function readWidth(stored: string | null): number {
  if (stored === null || stored.trim() === "") return SIDEBAR.usual;
  const n = Number(stored);
  return Number.isFinite(n) ? clampWidth(n) : SIDEBAR.usual;
}
/** The width, and a way to change it. */
export function useSidebarWidth(): [number, (px: number) => void] {
  const [width, set] = useState<number>(() => {
    if (typeof window === "undefined") return SIDEBAR.usual;
    try { return readWidth(localStorage.getItem(KEY)); } catch { return SIDEBAR.usual; }
  });
  const change = useCallback((px: number) => {
    const w = clampWidth(px);
    set(w);
    try { localStorage.setItem(KEY, String(w)); } catch { /* private mode: the width just isn't kept */ }
  }, []);
  return [width, change];
}
