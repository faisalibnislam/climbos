import type { Device, Subject } from "@climbos/engine";
import type { Scene, SceneFile } from "./index.ts";
import { shell } from "./shell.ts";

// A profile under test, as a visitor sees it. Only the empty frame so far.
export function profileScene(subject: Subject, _files: SceneFile[], _device: Device): Scene {
  return { html: shell(subject.title, ""), files: new Map() };
}
