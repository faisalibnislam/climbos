// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaItem } from "@/lib/content-media";

// Storage uploads wait until the test lets them finish.
const uploads = vi.hoisted(() => ({ pending: [] as ((v: { error: null }) => void)[] }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    storage: { from: () => ({ upload: () => new Promise((resolve) => uploads.pending.push(resolve)) }) },
  }),
}));

import { MediaField } from "./media-field";

const created: string[] = [];
const revoked: string[] = [];

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
  // jsdom never loads images, so the size probe would wait forever: report a size straight away.
  globalThis.Image = class {
    naturalWidth = 1200;
    naturalHeight = 800;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_: string) {
      queueMicrotask(() => this.onload?.());
    }
  } as unknown as typeof Image;
  URL.createObjectURL = () => {
    const url = `blob:local-${created.length + 1}`;
    created.push(url);
    return url;
  };
  URL.revokeObjectURL = (url: string) => void revoked.push(url);
  globalThis.crypto.randomUUID ??= () => "00000000-0000-4000-8000-000000000000";
});
beforeEach(() => {
  uploads.pending.length = 0;
  created.length = 0;
  revoked.length = 0;
});
afterEach(cleanup);

/** The editor's side: the list lives in state and MediaField changes it with updaters. */
function Harness({ initial, onList }: { initial: MediaItem[]; onList?: (items: MediaItem[]) => void }) {
  const [media, setMedia] = useState<MediaItem[]>(initial);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  onList?.(media);
  return (
    <MediaField
      workspaceId="11111111-1111-4111-8111-111111111111"
      items={media}
      onChange={setMedia}
      previews={previews}
      onPreview={(ref, url) => setPreviews((p) => ({ ...p, [ref]: url }))}
      channels={["bluesky"]}
    />
  );
}

const photo = () => new File([new Uint8Array(10)], "photo.png", { type: "image/png" });

describe("MediaField", () => {
  it("keeps alt text typed while a file is uploading", async () => {
    const user = userEvent.setup();
    let latest: MediaItem[] = [];
    const { container } = render(<Harness initial={[{ ref: "https://example.com/a.jpg", alt: "", kind: "image" }]} onList={(l) => (latest = l)} />);
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;

    await user.upload(input, photo());
    await waitFor(() => expect(uploads.pending).toHaveLength(1));

    // While the upload is still going, describe the first image.
    const [first] = screen.getAllByRole("textbox", { name: /description/i });
    await user.type(first!, "A red door");

    await act(async () => uploads.pending[0]!({ error: null }));
    await waitFor(() => expect(screen.getAllByRole("textbox", { name: /description/i })).toHaveLength(2));

    expect(screen.getAllByRole("textbox", { name: /description/i })[0]).toHaveProperty("value", "A red door");
    expect(latest.map((m) => m.alt)).toEqual(["A red door", ""]);
    expect(latest[1]!.ref).toMatch(/^storage:/);
  });

  it("keeps a removal made during an upload, and frees the local preview of a removed file", async () => {
    const user = userEvent.setup();
    let latest: MediaItem[] = [];
    const { container } = render(
      <Harness
        initial={[
          { ref: "https://example.com/a.jpg", alt: "", kind: "image" },
          { ref: "https://example.com/b.jpg", alt: "", kind: "image" },
        ]}
        onList={(l) => (latest = l)}
      />,
    );
    await user.upload(container.querySelector<HTMLInputElement>('input[type="file"]')!, photo());
    await waitFor(() => expect(uploads.pending).toHaveLength(1));

    await user.click(screen.getAllByRole("button", { name: "Remove" })[0]!);
    await act(async () => uploads.pending[0]!({ error: null }));
    await waitFor(() => expect(latest).toHaveLength(2));
    expect(latest[0]!.ref).toBe("https://example.com/b.jpg");

    // Removing the uploaded file revokes its blob: URL.
    await user.click(screen.getAllByRole("button", { name: "Remove" })[1]!);
    await waitFor(() => expect(latest).toHaveLength(1));
    expect(revoked).toEqual([created[0]]);
  });
});
