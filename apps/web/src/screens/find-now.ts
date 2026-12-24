"use client";
/** Puts the cursor in the sidebar's search. Where the sidebar is in a menu, that opens first. */
export function findNow() {
  const seen = () => [...document.querySelectorAll<HTMLInputElement>("[data-find] input")].find((x) => x.getClientRects().length > 0), field = seen();
  if (field) return field.focus();
  dispatchEvent(new Event("climbos-menu"));
  setTimeout(() => seen()?.focus(), 250);
}
