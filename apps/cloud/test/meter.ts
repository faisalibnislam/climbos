// How many bytes a function reads from the database, for those that must stay below what Convex allows one of them. Counted as text, which is close to how Convex counts.
type Syscalls = { asyncSyscall: (op: string, args: string) => Promise<string> };
/** Counts from now on, until it is called again. */
export function bytesRead(): () => number {
  const convex = (globalThis as unknown as { Convex: Syscalls & { real?: Syscalls["asyncSyscall"] } }).Convex, real = (convex.real ??= convex.asyncSyscall);
  let read = 0;
  convex.asyncSyscall = async (op, args) => { const said = await real(op, args); if (/^1\.0\/(get|queryStreamNext|queryPage)$/.test(op)) read += new TextEncoder().encode(said).length; return said; };
  return () => read;
}
