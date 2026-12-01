// next/form in the desktop bundle: a GET form navigates in the window.
import { useRouter } from "@tanstack/react-router";
import type { FormHTMLAttributes } from "react";

export default function Form({ action, ...rest }: Omit<FormHTMLAttributes<HTMLFormElement>, "action"> & { action: string | ((fd: FormData) => void | Promise<void>) }) {
  const router = useRouter();
  if (typeof action !== "string") return <form action={action} {...rest} />;
  return (
    <form
      action={action}
      {...rest}
      onSubmit={(e) => {
        rest.onSubmit?.(e);
        if (e.defaultPrevented) return;
        e.preventDefault();
        const q = new URLSearchParams();
        for (const [k, v] of new FormData(e.currentTarget)) if (typeof v === "string") q.append(k, v);
        void router.navigate({ href: `${action}${q.size ? `?${q}` : ""}` });
      }}
    />
  );
}
