import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { withoutRealtime } from "./client";

describe("the window's Supabase client", () => {
  it("never opens a realtime socket: channels report CLOSED at once, so callers poll", async () => {
    const realChannel = vi.fn();
    const c = withoutRealtime({ channel: realChannel, removeChannel: vi.fn() } as unknown as SupabaseClient);
    const status = vi.fn();
    const ch = c.channel("job_request:1").on("postgres_changes" as never, {} as never, () => {}).subscribe(status);
    expect(status).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(status).toHaveBeenCalledWith("CLOSED");
    expect(realChannel).not.toHaveBeenCalled();
    expect(await c.removeChannel(ch)).toBe("ok");
  });
});
