"use client";

import { Toast } from "@base-ui/react/toast";
import { useEffect } from "react";
import { attachToastHost, type ToastInput } from "./toast";
import { IconAlert, IconCheck, IconX } from "@/components/icons";

/** The toast stack (Base UI Toast). Loaded the first time toast() is called. */
export default function ToastHost() {
  const manager = useManagerOnce();
  return (
    <Toast.Provider toastManager={manager} limit={3}>
      <Toast.Portal>
        <Toast.Viewport className="fixed bottom-4 right-4 z-[80] flex w-[calc(100vw-2rem)] max-w-sm flex-col-reverse gap-2 outline-none sm:bottom-6 sm:right-6">
          <ToastList />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}

let shared: ReturnType<typeof Toast.createToastManager> | null = null;
function useManagerOnce() {
  shared ??= Toast.createToastManager();
  const manager = shared;
  useEffect(
    () =>
      attachToastHost(({ action, ...t }: ToastInput) => {
        const id: string = manager.add({
          ...t,
          actionProps: action
            ? {
                children: action.label,
                onClick: () => {
                  manager.close(id);
                  action.onClick();
                },
              }
            : undefined,
        });
      }),
    [manager],
  );
  return manager;
}

function ToastList() {
  const { toasts } = Toast.useToastManager();
  return toasts.map((t) => (
    <Toast.Root
      key={t.id}
      toast={t}
      className="relative flex w-full items-start gap-2.5 rounded-control border border-line bg-surface py-2.5 pl-3 pr-9 text-fg shadow-md transition-[opacity,translate] duration-200 ease-[var(--ease)] data-[starting-style]:translate-y-2 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 data-[limited]:opacity-0"
    >
      {t.type === "error" ? <IconAlert className="mt-px size-4 shrink-0 text-red" /> : t.type === "success" ? <IconCheck className="mt-px size-4 shrink-0 text-sage" /> : null}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <Toast.Title className="text-ui font-medium leading-snug" />
        <Toast.Description className="text-xs leading-snug text-fg-2 empty:hidden" />
      </div>
      {t.actionProps ? (
        <Toast.Action className="-my-0.5 h-6 shrink-0 rounded-chip px-2 text-ui font-medium text-sage hover:bg-hover" />
      ) : null}
      <Toast.Close aria-label="Dismiss" className="absolute right-1.5 top-1.5 grid size-6 place-items-center rounded-chip text-fg-3 hover:bg-hover hover:text-fg">
        <IconX className="size-3.5" />
      </Toast.Close>
    </Toast.Root>
  ));
}
