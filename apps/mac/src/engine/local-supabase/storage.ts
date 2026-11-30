import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

// A local stand-in for Supabase Storage: buckets are folders under
// `root`, and signed URLs are HMAC tokens that expire. Covers the calls the
// app makes: upload, list, remove, createSignedUrls, createSignedUploadUrl,
// and reading public or signed objects.

export class LocalStorage {
  constructor(
    private readonly root: string,
    private readonly secret: string,
  ) {
    mkdirSync(root, { recursive: true });
  }

  private file(bucket: string, path: string): string {
    const full = normalize(join(this.root, bucket, path));
    const rel = relative(join(this.root, bucket), full);
    if (!bucket || rel.startsWith("..") || rel === "" || /[\\/]\.\.[\\/]/.test(full)) throw new Error("Invalid object path");
    return full;
  }

  put(bucket: string, path: string, data: Buffer, contentType: string, upsert: boolean): { Key: string } {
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

  get(bucket: string, path: string): { data: Buffer; contentType: string } | null {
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

  list(bucket: string, prefix: string): { name: string; id: string; updated_at: string; created_at: string; metadata: { size: number; mimetype: string } | null }[] {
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
            metadata: d.isDirectory() ? null : { size: st.size, mimetype: this.get(bucket, join(prefix, d.name))?.contentType ?? "application/octet-stream" },
          };
        });
    } catch {
      return [];
    }
  }

  remove(bucket: string, paths: string[]): { name: string }[] {
    return paths.map((p) => {
      const f = this.file(bucket, p);
      rmSync(f, { force: true });
      rmSync(`${f}.__meta`, { force: true });
      return { name: p };
    });
  }

  sign(bucket: string, path: string, expiresInS: number, kind: "read" | "upload"): string {
    const exp = Math.floor(Date.now() / 1000) + expiresInS;
    const mac = createHmac("sha256", this.secret).update(`${kind}:${bucket}/${path}:${exp}`).digest("base64url");
    return `${exp}.${mac}`;
  }

  checkSigned(bucket: string, path: string, token: string, kind: "read" | "upload"): boolean {
    const [expS, mac] = token.split(".");
    const exp = Number(expS);
    if (!mac || !Number.isFinite(exp) || exp < Date.now() / 1000) return false;
    const want = createHmac("sha256", this.secret).update(`${kind}:${bucket}/${path}:${exp}`).digest();
    const got = Buffer.from(mac, "base64url");
    return got.length === want.length && timingSafeEqual(got, want);
  }
}
