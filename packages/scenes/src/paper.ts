import type { Device, Subject } from "@climbos/engine";
import type { Scene, SceneFile } from "./index.ts";
import { shell } from "./shell.ts";

/** The scene for a document, page by page. Only its frame so far. */
export const paperScene = (subject: Subject, _files: SceneFile[], _device: Device): Scene => ({ html: shell(subject.title, ""), files: new Map() });
