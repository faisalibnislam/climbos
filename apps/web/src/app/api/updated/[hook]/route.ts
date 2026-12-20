// A website's host calls this after an update (a deploy hook or webhook). The address itself is the secret, and nothing sent to it is read.
import { cloud, CloudError } from "@/server/cloud";

const said = { soon: "A test starts in two minutes.", later: "There was a test in the last 20 hours. The next one starts when that time is over.", off: "This schedule is off." };
export async function POST(_: Request, { params }: { params: Promise<{ hook: string }> }) {
  const { hook } = await params;
  if (!/^[\w-]{20,64}$/.test(hook)) return Response.json({ message: "That address isn’t in use." }, { status: 404 });
  try { return Response.json({ message: said[await cloud("schedules.updated", { hook })] }); } catch (e) {
    const known = e instanceof CloudError ? e : null;
    return Response.json({ message: known?.message ?? "climbOS had a problem." }, { status: known?.code === "not_found" ? 404 : known?.code === "slow_down" ? 429 : 503 });
  }
}
