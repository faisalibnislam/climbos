// @vitest-environment happy-dom
// What a picture that isn't one is told, by what each place takes.
import { expect, test, vi } from "vitest";
import { addPictures, type Pic } from "./review-pictures";

vi.mock("./uploads", async (original) => ({ ...(await original<object>()), uploadAsset: async () => "id" }));
const refused = async (kinds?: string) => { let all: Pic[] = []; addPictures("t1" as never, [new File(["<svg/>"], "a.png", { type: "image/png" })], all, (to) => { all = to(all); }, 10, kinds); await vi.waitFor(() => expect(all[0]!.refused).toBe(true)); return all[0]!.error; };
test("the council names what it takes, and elsewhere the words stay", async () => { expect(await refused("PNG, JPEG or WebP")).toBe("a.png isn’t a picture climbOS can show. Use a PNG, JPEG or WebP of up to 8,000 pixels a side."); expect(await refused()).toBe("a.png isn’t a picture climbOS can show. Use a PNG, JPEG, WebP or GIF of up to 8,000 pixels a side."); });
