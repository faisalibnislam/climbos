import { describe, expect, it } from "vitest";
import { validatePost } from "@climbos/social";
import { altLimit, altNotSent, fromRow, parseMedia, pathWorkspace, toRow, toSocialMedia, uploadPath } from "./content-media";

const WS = "0b7c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3";
const OTHER = "11111111-2222-4333-8444-555555555555";

describe("content media", () => {
  it("puts uploads in the workspace's folder and reads it back", () => {
    const path = uploadPath(WS.toUpperCase(), "video/quicktime", "abc");
    expect(path).toBe(`ws/${WS}/abc.mov`);
    expect(pathWorkspace(path)).toBe(WS);
    expect(pathWorkspace(`ws/${WS}/../x.jpg`)).toBeNull();
    expect(pathWorkspace(`ws/${WS}/sub/x.jpg`)).toBeNull();
  });

  it("parses the editor's list, keeping uploads inside the workspace", () => {
    const ok = parseMedia(JSON.stringify([{ ref: `storage:ws/${WS}/a.jpg`, alt: " Shop ", mime: "image/jpeg", width: 1080, height: 1350 }, { ref: "https://cdn.test/v.mp4" }]), WS);
    expect(ok).toEqual([
      { ref: `storage:ws/${WS}/a.jpg`, alt: "Shop", kind: "image", mime: "image/jpeg", bytes: undefined, durationSeconds: undefined, width: 1080, height: 1350 },
      { ref: "https://cdn.test/v.mp4", alt: "", kind: "video", mime: undefined, bytes: undefined, durationSeconds: undefined, width: undefined, height: undefined },
    ]);
    expect(parseMedia(JSON.stringify([{ ref: `storage:ws/${OTHER}/a.jpg` }]), WS)).toEqual({ error: "Media files must be uploaded to this workspace." });
    expect(parseMedia(JSON.stringify([{ ref: "http://cdn.test/a.jpg" }]), WS)).toEqual({ error: "Media links must start with https://." });
    expect(parseMedia(JSON.stringify(Array.from({ length: 11 }, () => ({ ref: "https://c.test/a.jpg" }))), WS)).toMatchObject({ error: expect.stringMatching(/at most 10/) });
    expect(parseMedia("{", WS)).toMatchObject({ error: expect.any(String) });
    expect(parseMedia("", WS)).toEqual([]);
  });

  it("round-trips the database columns", () => {
    const items = fromRow([`storage:ws/${WS}/a.mp4`, "https://c.test/b.jpg"], ["Tour"], [{ kind: "video", mime: "video/mp4", bytes: 9, duration_seconds: 12.34 }]);
    expect(items[0]).toMatchObject({ kind: "video", bytes: 9, durationSeconds: 12.34, alt: "Tour" });
    expect(items[1]).toMatchObject({ kind: "image", alt: "" });
    expect(toRow(items)).toEqual({
      media_urls: [`storage:ws/${WS}/a.mp4`, "https://c.test/b.jpg"],
      media_alt: ["Tour"],
      media_meta: [{ kind: "video", mime: "video/mp4", bytes: 9, duration_seconds: 12.3 }, { kind: "image" }],
    });
  });

  it("feeds the network checks with file details", () => {
    const media = toSocialMedia(fromRow([`storage:ws/${WS}/a.mp4`], [], [{ kind: "video", mime: "video/mp4", duration_seconds: 700 }]));
    expect(media[0]!.url).toMatch(/^https:\/\//);
    expect(validatePost("Hi", "bluesky", media).map((p) => p.code)).toContain("video_too_long");
    expect(validatePost("Hi", "x", media).map((p) => p.code)).not.toContain("video_too_long");
  });

  it("knows which alt text limits apply", () => {
    expect(altLimit(["linkedin", "x"], "image")).toEqual({ limit: 1000, network: "x" });
    expect(altLimit(["linkedin", "x"], "video")).toBeNull();
    expect(altNotSent(["bluesky", "instagram"], "video")).toEqual(["instagram"]);
    expect(altNotSent(["instagram"], "image")).toEqual([]);
  });
});
