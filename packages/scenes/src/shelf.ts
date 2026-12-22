// An app store's results and a video app's suggestions, with the tested item among others. An empty page until Task 4.
import type { Device, OtherItem, Subject } from "@climbos/engine";
import type { Scene, SceneFile } from "./index.ts";
import { shell } from "./shell.ts";

export const shelfScene: (subject: Subject, files: SceneFile[], device: Device, place: number, others?: OtherItem[]) => Scene = (subject) => ({ html: shell(subject.title, ""), files: new Map() });
