"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";
import { buttonClass } from "./ui/styles";
import { Spinner } from "./ui/spinner";

/**
 * What an error boundary shows when a page fails to load (a timeout, the
 * database not answering): a plain explanation and Try again, instead of an
 * empty list that looks like the data is gone. Try again re-fetches the
 * page from the server and re-renders it.
 */
export function ErrorView({
  error,
  reset,
  home,
  homeLabel = "Back to the start",
}: {
  error: Error & { digest?: string };
  reset: () => void;
  home?: string;
  homeLabel?: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();

  useEffect(() => {
    // Reported only when error tracking is on (see instrumentation-client.ts).
    if (process.env.NEXT_PUBLIC_SENTRY_DSN) void import("@sentry/nextjs").then((S) => S.captureException(error)).catch(() => {});
  }, [error]);

  return (
    <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-20 text-center">
      <div className="mb-1 grid size-10 place-items-center rounded-control border border-line bg-red-soft text-red" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M8 4.5v4M8 11.2v.1" />
          <circle cx="8" cy="8" r="6.25" />
        </svg>
      </div>
      <h1 className="text-title">This page didn&apos;t load</h1>
      <p className="max-w-[48ch] text-body text-fg-2">Nothing is lost. climbOS couldn&apos;t reach your data just now. Try again in a moment.</p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        {/* A plain button (not the ui barrel): error boundaries are in every route's first load. */}
        <button
          type="button"
          disabled={pending}
          aria-busy={pending || undefined}
          data-pending={pending || undefined}
          className={buttonClass("primary")}
          onClick={() =>
            start(() => {
              router.refresh();
              reset();
            })
          }
        >
          {pending ? <Spinner /> : null}
          Try again
        </button>
        {home ? (
          <Link href={home} className="inline-flex h-8 items-center rounded-control px-3 text-ui font-medium text-fg-2 hover:bg-hover hover:text-fg">
            {homeLabel}
          </Link>
        ) : null}
      </div>
      {error.digest ? <p className="mt-2 text-meta text-fg-2">Reference {error.digest}</p> : null}
    </div>
  );
}
