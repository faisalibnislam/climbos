import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { StorageSigner, type ListedObject, type ObjectStore } from "./storage-core";

// A local stand-in for Supabase Storage: buckets are folders under
// `root`, and signed URLs are HMAC tokens that expire. Covers the calls the
// app makes: upload, list, remove, createSignedUrls, createSignedUploadUrl,
// and reading public or signed objects. (The gateway that serves it is
// gateway.ts; the background window has its own store over the same folder.)

export class LocalStorage implements ObjectStore {
  private readonly signer: StorageSigner;

  constructor(
    private readonly root: string,
    secret: string,
  ) {
    mkdirSync(root, { recursive: true });
    this.signer = new StorageSigner(secret);
  }

  private file(bucket: string, path: string): string {
    const full = normalize(join(this.root, bucket, path));
    const rel = relative(join(this.root, bucket), full);
    if (!bucket || rel.startsWith("..") || rel === "" || /[\\/]\.\.[\\/]/.test(full)) throw new Error("Invalid object path");
    return full;
  }

  async put(bucket: string, path: string, data: Uint8Array, contentType: string, upsert: boolean): Promise<{ Key: string }> {
    const f = this.file(bucket, path);
    try {
      statSync(f);
      if (!upsert) throw Object.assign(new Error("The resource already exists"), { status: 409 });
    } catch (e) {
      if ((e as { status?: number }).status === 409) throw e;
    }
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, data);
    writeFileSync(`${f}.__meta`, JSON.stringify({ contentType }));
    return { Key: `${bucket}/${path}` };
  }

  async get(bucket: string, path: string): Promise<{ data: Uint8Array; contentType: string } | null> {
    return this.getSync(bucket, path);
  }

  private getSync(bucket: string, path: string): { data: Uint8Array; contentType: string } | null {
    const f = this.file(bucket, path);
    try {
      const data = readFileSync(f);
      let contentType = "application/octet-stream";
      try {
        contentType = (JSON.parse(readFileSync(`${f}.__meta`, "utf8")) as { contentType: string }).contentType;
      } catch {
        // No recorded type.
      }
      return { data, contentType };
    } catch {
      return null;
    }
  }

  async list(bucket: string, prefix: string): Promise<ListedObject[]> {
    const dir = join(this.root, bucket, prefix);
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter((d) => !d.name.endsWith(".__meta"))
        .map((d) => {
          const st = statSync(join(dir, d.name));
          return {
            name: d.name,
            id: d.isDirectory() ? "" : `${bucket}/${prefix}/${d.name}`,
            updated_at: st.mtime.toISOString(),
            created_at: st.birthtime.toISOString(),
            metadata: d.isDirectory() ? null : { size: st.size, mimetype: this.getSync(bucket, join(prefix, d.name))?.contentType ?? "application/octet-stream" },
          };
        });
    } catch {
      return [];
    }
  }

  async remove(bucket: string, paths: string[]): Promise<{ name: string }[]> {
    return paths.map((p) => {
      const f = this.file(bucket, p);
      rmSync(f, { force: true });
      rmSync(`${f}.__meta`, { force: true });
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
