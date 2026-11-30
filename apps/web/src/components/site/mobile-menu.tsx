import type { ReactNode } from "react";

/*
  The public site's phone menu: a sheet under the header, with no script at
  all. Opening, closing, Escape and clicking outside come from the browser's
  popover API. Its rows are plain links that load a new page, which closes
  the sheet. (A client component here would cost about 3.8 KB, because it
  pulls its own copy of next/link into the first load.)
*/

const ID = "site-menu";

export function MobileMenuButton() {
  return (
    <button
      type="button"
      popoverTarget={ID}
      aria-label="Menu"
      className="grid size-10 place-items-center rounded-control text-fg-2 hover:bg-hover hover:text-fg active:scale-[0.97] md:hidden"
    >
      <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
        <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
      </svg>
    </button>
  );
}

export function MobileMenu({ children }: { children: ReactNode }) {
  return (
    <div
      id={ID}
      popover="auto"
      className="fixed inset-x-0 bottom-auto top-14 m-0 h-auto w-full max-w-none border-0 border-b border-line bg-surface p-0 text-fg opacity-0 shadow-md transition-[opacity,translate,display,overlay] transition-discrete duration-(--dur-sheet) ease-drawer -translate-y-2 backdrop:bg-scrim/40 open:translate-y-0 open:opacity-100 starting:open:-translate-y-2 starting:open:opacity-0 md:hidden"
    >
      <nav aria-label="Menu" className="flex flex-col gap-1 px-4 pb-5 pt-3">
        {children}
      </nav>
    </div>
  );
}
