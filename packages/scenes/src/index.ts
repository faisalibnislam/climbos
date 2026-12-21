import type { Device, Subject } from "@climbos/engine";
import { pageScene } from "./page.ts";

export { escape } from "./html.ts";

// The private host the runner serves scenes on.
export const SCENE_HOST = "scene.climbos.invalid";
// The address a typed test is played on.
export const SCENE_URL = `https://${SCENE_HOST}/`;

// `from` is the subject file a rendered PDF page came from (name "page-N.png").
// `late` marks a page or file the time ran out for: it has no bytes, and the scene says so.
export type SceneFile = { name: string; mime: string; bytes: Uint8Array; from?: string; late?: boolean };
// html is the page; files are what it asks for, keyed by path under /f/ (PDF pages) and /f/i/ (uploaded pictures).
export type Scene = { html: string; files: Map<string, SceneFile> };

export function scene(subject: Subject, files: SceneFile[], device: Device): Scene {
  return pageScene(subject, files, device);
}
