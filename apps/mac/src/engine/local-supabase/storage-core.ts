import { equalBytes, fromBase64, hmacSha256, toBase64Url } from "../sync/team-core";

// The local stand-in for Supabase Storage, without the disk: what the gateway
// (gateway.ts) needs from an object store, and signed links. The Node engine
// keeps objects in `<data>/storage` with node:fs (storage.ts); the background
// window keeps the same folder through the shell (src/window/storage.ts).

export type StoredObject = { data: Uint8Array; contentType: string };

export type ListedObject = { name: string; id: string; updated_at: string; created_at: string; metadata: { size: number; mimetype: string } | null };

export interface ObjectStore {
  /** Saves an object; throws an error with status 409 when it exists and `upsert` is false. */
  put(bucket: string, path: string, data: Uint8Array, contentType: string, upsert: boolean): Promise<{ Key: string }>;
  get(bucket: string, path: string): Promise<StoredObject | null>;
  list(bucket: string, prefix: string): Promise<ListedObject[]>;
  remove(bucket: string, paths: string[]): Promise<{ name: string }[]>;
  /** A signed link token: `<expiry>.<HMAC>`. */
  sign(bucket: string, path: string, expiresInS: number, kind: "read" | "upload"): Promise<string>;
  checkSigned(bucket: string, path: string, token: string, kind: "read" | "upload"): Promise<boolean>;
}

/** Bucket and path checks every store applies: no way out of the bucket's folder. */
export function checkObjectPath(bucket: string, path: string): void {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  if (!bucket || /[\\/]|^\.\.?$/.test(bucket) || !parts.length || parts.some((p) => p === ".." || p === ".") || path.includes("\0")) throw new Error("Invalid object path");
}

/** Signed links (HMAC-SHA-256 over kind, object and expiry), the same tokens the Node engine has always made. */
export class StorageSigner {
  constructor(private readonly secret: string) {}

  async sign(bucket: string, path: string, expiresInS: number, kind: "read" | "upload"): Promise<string> {
    const exp = Math.floor(Date.now() / 1000) + expiresInS;
    return `${exp}.${toBase64Url(await hmacSha256(this.secret, `${kind}:${bucket}/${path}:${exp}`))}`;
  }

  async checkSigned(bucket: string, path: string, token: string, kind: "read" | "upload"): Promise<boolean> {
    const [expS, mac] = token.split(".");
    const exp = Number(expS);
    if (!mac || !Number.isFinite(exp) || exp < Date.now() / 1000) return false;
    try {
      return equalBytes(fromBase64(mac), await hmacSha256(this.secret, `${kind}:${bucket}/${path}:${exp}`));
    } catch {
      return false;
    }
  }
}

/** Objects kept in memory (tests, and a window without a data folder). */
export class MemoryObjectStore implements ObjectStore {
  private readonly objects = new Map<string, StoredObject & { at: string }>();
  private readonly signer: StorageSigner;

  constructor(secret: string) {
    this.signer = new StorageSigner(secret);
  }

  async put(bucket: string, path: string, data: Uint8Array, contentType: string, upsert: boolean): Promise<{ Key: string }> {
    checkObjectPath(bucket, path);
    const key = `${bucket}/${path}`;
    if (!upsert && this.objects.has(key)) throw Object.assign(new Error("The resource already exists"), { status: 409 });
    this.objects.set(key, { data: data.slice(), contentType, at: new Date().toISOString() });
    return { Key: key };
  }

  async get(bucket: string, path: string): Promise<StoredObject | null> {
    checkObjectPath(bucket, path);
    const o = this.objects.get(`${bucket}/${path}`);
    return o ? { data: o.data, contentType: o.contentType } : null;
  }

  async list(bucket: string, prefix: string): Promise<ListedObject[]> {
    const base = `${bucket}/${prefix ? `${prefix.replace(/\/$/, "")}/` : ""}`;
    const out = new Map<string, ListedObject>();
    for (const [key, o] of this.objects) {
      if (!key.startsWith(base)) continue;
      const [name, ...more] = key.slice(base.length).split("/");
      if (!name) continue;
      out.set(name, more.length ? { name, id: "", updated_at: o.at, created_at: o.at, metadata: null } : { name, id: key, updated_at: o.at, created_at: o.at, metadata: { size: o.data.length, mimetype: o.contentType } });
    }
    return [...out.values()];
  }

  async remove(bucket: string, paths: string[]): Promise<{ name: string }[]> {
    return paths.map((p) => {
      checkObjectPath(bucket, p);
      this.objects.delete(`${bucket}/${p}`);
      return { name: p };
    });
  }

  sign(bucket: string, path: string, expiresInS: number, kind: "read" | "upload"): Promise<string> {
    return this.signer.sign(bucket, path, expiresInS, kind);
  }

  checkSigned(bucket: string, path: string, token: string, kind: "read" | "upload"): Promise<boolean> {
    return this.signer.checkSigned(bucket, path, token, kind);
  }
}
