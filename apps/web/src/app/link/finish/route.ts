import type { NextRequest } from "next/server";
import { arrive } from "@/server/connect";
import { token } from "@/server/session";

/** The Mac app opens this in its own window, where the session is, with what its system window came back with. */
export const GET = async (request: NextRequest) => arrive("app", request.nextUrl.searchParams, await token());
