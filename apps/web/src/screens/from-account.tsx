"use client";
import type { SubjectType } from "@climbos/engine";

/** "From Gmail", "From Google Ads" or "From Meta" in New test. Nothing shows until it is built. */
export function FromAccount(_: { type: Exclude<SubjectType, "website"> }): React.ReactNode { return null; }
