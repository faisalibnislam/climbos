// Reading a video's length in the browser. The video element is a stand-in; the file's bytes are never read here.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { videoLength } from "./video-length";

type Video = { duration: number; preload?: string; src?: string; onloadedmetadata: (() => void) | null; onerror: (() => void) | null; removeAttribute(): void; load(): void };
let video: Video;
const file = new File(["x"], "a.mp4", { type: "video/mp4" }), gone = vi.fn();
beforeEach(() => {
  vi.useFakeTimers(); gone.mockReset();
  video = { duration: NaN, onloadedmetadata: null, onerror: null, removeAttribute() {}, load() {} };
  vi.stubGlobal("document", { createElement: () => video });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(gone);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

test("the length, from the header alone", async () => {
  const got = videoLength(file);
  expect(video).toMatchObject({ preload: "metadata", src: "blob:x" });
  video.duration = 12.5; video.onloadedmetadata!();
  expect(await got).toBe(12.5);
  expect(gone).toHaveBeenCalledWith("blob:x");
});
test("null on an error, without a length, and after 5 seconds of silence", async () => {
  const wrong = videoLength(file); video.onerror!(); expect(await wrong).toBeNull();
  const endless = videoLength(file); video.duration = Infinity; video.onloadedmetadata!(); expect(await endless).toBeNull();
  const silent = videoLength(file); await vi.advanceTimersByTimeAsync(5000); expect(await silent).toBeNull();
  expect(gone).toHaveBeenCalledTimes(3);
});
