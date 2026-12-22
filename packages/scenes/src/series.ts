// The emails of a sequence, one inbox a day. An empty page until Task 5.
import type { Device, Subject } from "@climbos/engine";
import type { Email } from "@climbos/email";
import type { Scene, SceneFile } from "./index.ts";
import { shell } from "./shell.ts";

export const seriesScene: (subject: Subject, files: SceneFile[], device: Device, emails: Email[]) => Scene = (subject) => ({ html: shell(subject.title, ""), files: new Map() });
