import type { NextRequest } from "next/server";
import { finishHeld } from "@/server/connect";

/** /link/wait asks this once it is on the screen. */
export const POST = (request: NextRequest) => finishHeld(request);
