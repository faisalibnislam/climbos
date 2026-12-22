import type { Device, Subject } from "@climbos/engine";
import type { Scene } from "./index.ts";
import { shell } from "./shell.ts";

/** The scene for a job post among others on a job site. `place` is its row in the list, from 1. Only its frame so far. */
export const boardScene = (subject: Subject, _device: Device, _place: number): Scene => ({ html: shell(subject.title, ""), files: new Map() });
