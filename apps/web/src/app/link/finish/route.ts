import type { NextRequest } from "next/server";
import { finish, sendOn } from "@/server/connect";
import { token } from "@/server/session";

/** The Mac app opens this in its own window, where the session is, with what its system window came back with. */
export const GET = async (request: NextRequest) => sendOn(await finish("app", request.nextUrl.searchParams, await token()));
