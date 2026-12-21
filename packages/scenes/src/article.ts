import type { Device, Subject } from "@climbos/engine";
import type { Scene, SceneFile } from "./index.ts";
import { shell } from "./shell.ts";

// Banners under test, in the ad places of a made-up article. Only the empty frame so far.
export function articleScene(subject: Subject, _files: SceneFile[], _device: Device): Scene {
  return { html: shell(subject.title, ""), files: new Map() };
}
