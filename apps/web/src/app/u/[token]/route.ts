// The unsubscribe link in an email. GET only shows the question; the button's POST does it.
import { act, show } from "@/server/stopping";

type Params = { params: Promise<{ token: string }> };
export const GET = (_: Request, p: Params) => show(p, "stop");
export const POST = (request: Request, p: Params) => act(request, p);
