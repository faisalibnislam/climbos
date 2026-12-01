import { checkObjectPath, StorageSigner, type ListedObject, type ObjectStore, type StoredObject } from "../engine/local-supabase/storage-core";
import { shell } from "./shell";

// Local Supabase Storage for the background window: the same `<data>/storage`
// folder and `.__meta` files as the Node engine (storage.ts), written by the
// shell (background.rs storage_*), and the same signed links.

export class WindowObjectStore implements ObjectStore {
  private readonly signer: StorageSigner;

  constructor(secret: string) {
    this.signer = new StorageSigner(secret);
  }

  async put(bucket: string, path: string, data: Uint8Array, contentType: string, upsert: boolean): Promise<{ Key: string }> {
    checkObjectPath(bucket, path);
    try {
      await shell.storagePut(`${bucket}/${path}`, contentType, upsert, data);
    } catch (e) {
      const message = String(e);
      if (message.startsWith("409")) throw Object.assign(new Error("The resource already exists"), { status: 409 });
      throw new Error(message);
    }
    return { Key: `${bucket}/${path}` };
  }

  async get(bucket: string, path: string): Promise<StoredObject | null> {
    checkObjectPath(bucket, path);
    const raw = await shell.storageGet(`${bucket}/${path}`);
    if (!raw.length) return null;
    const nl = raw.indexOf(10);
    return { contentType: new TextDecoder().decode(raw.subarray(0, nl)), data: raw.subarray(nl + 1) };
  }

  async list(bucket: string, prefix: string): Promise<ListedObject[]> {
    const items = await shell.storageList(bucket, prefix);
    const iso = (ms: number) => new Date(ms).toISOString();
    return Promise.all(
      items.map(async (i) => ({
        name: i.name,
        id: i.dir ? "" : `${bucket}/${prefix}/${i.name}`,
        updated_at: iso(i.mtime),
        created_at: iso(i.ctime || i.mtime),
        metadata: i.dir ? null : { size: i.size, mimetype: (await this.get(bucket, prefix ? `${prefix}/${i.name}` : i.name))?.contentType ?? "application/octet-stream" },
      })),
    );
  }

  async remove(bucket: string, paths: string[]): Promise<{ name: string }[]> {
    for (const p of paths) checkObjectPath(bucket, p);
    await shell.storageRemove(paths.map((p) => `${bucket}/${p}`));
    return paths.map((name) => ({ name }));
  }

  sign(bucket: string, path: string, expiresInS: number, kind: "read" | "upload"): Promise<string> {
    return this.signer.sign(bucket, path, expiresInS, kind);
  }

  checkSigned(bucket: string, path: string, token: string, kind: "read" | "upload"): Promise<boolean> {
    return this.signer.checkSigned(bucket, path, token, kind);
  }
}
