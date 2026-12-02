"use client";

// A side sheet from the right (DESIGN.md: 480px, scrim, drawer ease). Base UI's
// Dialog traps focus, closes on Escape and returns focus to the trigger.
// TODO(ui-controls): move to components/ui once a shared Sheet exists.

import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";
import { IconX } from "@/components/icons";
import { Tooltip } from "@/components/ui/tooltip";

export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  width = "w-[480px]",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-[70] bg-[rgb(22_24_21/0.32)] transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <Dialog.Popup
          className={`fixed inset-y-0 right-0 z-[70] flex ${width} max-w-full flex-col border-l border-line bg-surface text-fg shadow-lg outline-none transition-transform duration-[280ms] ease-[cubic-bezier(0.32,0.72,0,1)] data-[ending-style]:translate-x-full data-[starting-style]:translate-x-full motion-reduce:transition-opacity motion-reduce:data-[ending-style]:translate-x-0 motion-reduce:data-[ending-style]:opacity-0 motion-reduce:data-[starting-style]:translate-x-0 motion-reduce:data-[starting-style]:opacity-0 sm:rounded-l-panel`}
        >
          <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
            <div className="min-w-0">
              <Dialog.Title className="truncate text-title font-semibold leading-snug">{title}</Dialog.Title>
              {description ? <Dialog.Description className="mt-0.5 truncate text-xs text-fg-2">{description}</Dialog.Description> : null}
            </div>
            <Tooltip content="Close">
              <Dialog.Close aria-label="Close" className="-mr-1 grid size-8 shrink-0 place-items-center rounded-control text-fg-2 hover:bg-hover hover:text-fg">
                <IconX className="size-4" />
              </Dialog.Close>
            </Tooltip>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer ? <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div> : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
