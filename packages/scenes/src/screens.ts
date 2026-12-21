import type { Device, Subject } from "@climbos/engine";
import type { Scene, SceneFile } from "./index.ts";
import { shell } from "./shell.ts";

// A prototype's uploaded screens, clicked through one by one. Only the empty frame so far.
export function screensScene(subject: Subject, _files: SceneFile[], _device: Device): Scene {
  return { html: shell(subject.title, ""), files: new Map() };
}
