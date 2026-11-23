import { Pool, PoolClient } from "pg";
import {
  createHash,
  randomBytes,
  createCipheriv,
  createDecipheriv,
  randomUUID,
} from "node:crypto";
export const db = new Pool();
db.on("error", (error) => console.error("PostgreSQL idle connection:", error.message));
export async function tx<T>(work: (c: PoolClient) => Promise<T>) {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const result = await work(c);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export function env(k: string) {
  const v = process.env[k];
  if (!v) throw Error("Missing " + k);
  return v;
}
const key = () => Buffer.from(env("MAIL_KEY"), "hex");
export function seal(data: unknown) {
  const iv = randomBytes(12),
    c = createCipheriv("aes-256-gcm", key(), iv),
    bytes = Buffer.concat([c.update(JSON.stringify(data)), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), bytes]).toString("base64");
}
export function open(s: string) {
  const b = Buffer.from(s, "base64"),
    c = createDecipheriv("aes-256-gcm", key(), b.subarray(0, 12));
  c.setAuthTag(b.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([c.update(b.subarray(28)), c.final()]).toString(),
  );
}
export async function token(c: PoolClient, refs: string[], purpose: string) {
  const raw = randomBytes(32).toString("base64url");
  await c.query(
    "INSERT INTO access VALUES($1,$2,$3,now()+interval '24 hours')",
    [hash(raw), refs, purpose],
  );
  return raw;
}
export async function mail(
  c: PoolClient,
  ref: string,
  kind: string,
  to: string,
  subject: string,
  body: string,
  link?: string,
) {
  const escape = (s: string) =>
    s.replace(/[&<>"']/g, (x) => "&#" + x.charCodeAt(0) + ";");
  await c.query(
    "INSERT INTO jobs(id,ref,kind,recipient,payload) VALUES($1,$2,$3,$4,$5)",
    [
      randomUUID(),
      ref,
      kind,
      to,
      seal({
        from: env("MAIL_FROM"),
        to,
        subject,
        text: body + (link ? "\nVer mi proyecto: " + link : ""),
        html:
          "<pre>" +
          escape(body) +
          "</pre>" +
          (link
            ? '<a style="background:#123;color:white;padding:12px" href="' +
              escape(link) +
              '">Ver mi proyecto</a>'
            : ""),
      }),
    ],
  );
}
