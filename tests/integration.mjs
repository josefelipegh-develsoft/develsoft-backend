import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
const compose = (...args) =>
  execFileSync("docker", ["compose", ...args], { encoding: "utf8" }).trim();
const sql = (q) =>
  compose(
    "exec",
    "-T",
    "postgres",
    "psql",
    "-U",
    process.env.PGUSER,
    "-d",
    process.env.PGDATABASE,
    "-Atc",
    q,
  );
const wait = async (fn) => {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fn();
      if (r) return r;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw Error("Tiempo de espera agotado");
};
const req = async (
  path,
  body,
  headers = {},
  method = body ? "POST" : "GET",
) => {
  const r = await fetch("http://127.0.0.1:3000/" + path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body && JSON.stringify(body),
  });
  return [r.status, await r.json()];
};
assert.equal(process.env.MAIL_TRANSPORT, "test");
await wait(async () => (await req("health/ready"))[0] === 200);
const id = randomUUID(),
  agent = {
    authorization: "Bearer " + process.env.AGENT_SECRET,
    "x-agent-session": id,
  },
  headers = { ...agent, "idempotency-key": id };
const [, ctx] = await req(
  "internal/agent/sessions/" + id + "/context",
  { shared: { oferta: "Café" }, internal: "solo-equipo" },
  agent,
  "PUT",
);
const body = {
  email: id + "@example.com",
  planId: "pro",
  contextRef: ctx.contextRef,
};
assert.equal((await req("orders", { ...body, email: "bad" }, headers))[0], 400);
assert.equal(
  (await req("orders", { ...body, planId: "bad" }, headers))[0],
  400,
);
assert.equal(
  (await req("orders", body, { ...headers, "x-agent-session": "otra" }))[0],
  400,
);
const batch = await Promise.all(
  Array.from({ length: 8 }, () => req("orders", body, headers)),
);
assert(
  batch.every(([s, r]) => s === 201 && r.reference === batch[0][1].reference),
);
const ref = batch[0][1].reference;
assert.equal(
  (await req("orders", { ...body, planId: "max" }, headers))[0],
  409,
);
const [s, other] = await req(
  "orders",
  { email: body.email, planId: "max" },
  { "idempotency-key": randomUUID() },
);
assert.equal(s, 201);
const jobs = () =>
  JSON.parse(
    sql(
      "SELECT json_agg(j) FROM (SELECT id,kind,status,attempts FROM jobs WHERE ref='" +
        ref +
        "') j",
    ),
  );
const read = (id) =>
  JSON.parse(compose("exec", "-T", "worker", "cat", "/tmp/" + id + ".json"));
await wait(() =>
  jobs().find((x) => x.kind === "client" && x.status === "sent"),
);
const client = jobs().find((x) => x.kind === "client"),
  message = read(client.id);
assert(message.text.includes("Café") && !message.text.includes("solo-equipo"));
if (process.env.TEST_FAIL_KIND === "team") {
  await wait(() =>
    jobs().find(
      (x) => x.kind === "team" && x.attempts > 0 && x.status === "pending",
    ),
  );
  process.env.TEST_FAIL_KIND = "";
  compose("up", "-d", "--force-recreate", "worker");
}
await wait(() => jobs().find((x) => x.kind === "team" && x.status === "sent"));
assert(
  read(jobs().find((x) => x.kind === "team").id).text.includes("solo-equipo"),
);
assert.equal(client.attempts, jobs().find((x) => x.kind === "client").attempts);
const token = message.text.split("#token=")[1],
  [, session] = await req("access-sessions", { token }),
  access = { authorization: "Bearer " + session.token };
assert.equal((await req("access-sessions", { token }))[0], 401);
assert.equal(
  (await req("projects/" + other.reference, undefined, access))[0],
  404,
);
await req(
  "internal/orders/" + ref + "/events",
  {
    visible: false,
    title: "Privado",
    stage: "Preparación",
    detail: "interno",
    nextStep: "revisar",
    actor: "Equipo",
  },
  { authorization: "Bearer " + process.env.TEAM_SECRET },
);
compose("restart", "postgres", "api", "worker");
await wait(async () => (await req("health/ready"))[0] === 200);
const [, panel] = await req("projects/" + ref, undefined, access);
assert.equal(panel.history.length, 1);
assert.deepEqual(panel.summary, { oferta: "Café" });
assert.equal((await req("access-links", { identifier: body.email }))[0], 202);
const accessJob = await wait(() =>
  sql(
    "SELECT id FROM jobs WHERE kind='access' AND recipient='" +
      body.email +
      "' AND status='sent'",
  ),
);
const multi = read(accessJob).text.split("#token=")[1];
const [, all] = await req("access-sessions", { token: multi });
assert.equal(
  (
    await req("projects", undefined, { authorization: "Bearer " + all.token })
  )[1].length,
  2,
);
await req("access-links", { identifier: other.reference });
const expired = await wait(() =>
  sql(
    "SELECT id FROM jobs WHERE kind='access' AND ref='" +
      other.reference +
      "' AND id<>'" +
      accessJob +
      "' AND status='sent'",
  ),
);
sql(
  "UPDATE access SET expires=now() WHERE purpose='link' AND refs=ARRAY['" +
    other.reference +
    "']::uuid[]",
);
assert.equal(
  (
    await req("access-sessions", {
      token: read(expired).text.split("#token=")[1],
    })
  )[0],
  401,
);
console.log("Integración OK", ref);
