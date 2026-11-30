import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Logo } from "@/components/ui";
import { GoogleButton } from "./google-button";
import { SignedInRedirect } from "./signed-in-redirect";

export const metadata: Metadata = { title: "Sign in" };

export default function SignIn({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-8 bg-shell px-4 py-12 sm:py-16">
      <Suspense fallback={null}>
        <SignedInRedirect searchParams={searchParams} />
      </Suspense>
      <div className="flex flex-col items-center gap-3 text-center">
        <Logo size={24} />
        <p className="text-body text-fg-2">Your growth work, with you approving what goes live.</p>
      </div>
      <div className="flex w-full max-w-sm flex-col gap-6 rounded-panel border border-line bg-surface p-6 shadow-sm">
        <div className="flex flex-col gap-1">
          <h1 className="text-page-title">Sign in to climbOS</h1>
          <p className="text-ui text-fg-2">Use your Google account. We only ask for your name and email address.</p>
        </div>
        <Suspense fallback={<div aria-hidden="true" className="skeleton motion-loop h-10 rounded-control" />}>
          <GoogleButton searchParams={searchParams} />
        </Suspense>
        <p className="text-meta text-fg-2 [text-wrap:pretty]">
          By continuing you agree to the{" "}
          <Link className="underline underline-offset-2 hover:text-fg" href="/terms">
            terms
          </Link>{" "}
          and{" "}
          <Link className="underline underline-offset-2 hover:text-fg" href="/privacy">
            privacy policy
          </Link>
          .
        </p>
      </div>
      <p className="max-w-sm text-center text-ui text-fg-2 [text-wrap:pretty]">
        New to climbOS? It&apos;s invite-only for now.{" "}
        <Link className="whitespace-nowrap font-medium text-fg underline underline-offset-2 hover:text-sage" href="/demo">
          Request a demo
        </Link>
      </p>
    </main>
  );
}
