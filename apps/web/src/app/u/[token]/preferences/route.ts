// Choosing what to get, from the link in an email. GET only shows it; the Save button’s POST does it.
import { act, show } from "@/server/stopping";

type Params = { params: Promise<{ token: string }> };
export const GET = (_: Request, p: Params) => show(p, "choose");
export const POST = (request: Request, p: Params) => act(request, p);
