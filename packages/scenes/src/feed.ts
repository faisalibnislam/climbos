import type { Device, Subject } from "@climbos/engine";
import type { Scene, SceneFile } from "./index.ts";
import { shell } from "./shell.ts";

// A social ad or a post under test, met in a made-up feed. Only the empty frame so far.
export function feedScene(subject: Subject, _files: SceneFile[], _device: Device): Scene {
  return { html: shell(subject.title, ""), files: new Map() };
}
