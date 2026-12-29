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
assert.equal(batch[0][1].conditions.implementationCents, 390000);
assert.equal(batch[0][1].conditions.monthlyCents, 18000);
const jobs = (reference = ref) =>
  JSON.parse(
    sql(
      "SELECT json_agg(j) FROM (SELECT id,kind,status,attempts FROM jobs WHERE ref='" +
        reference +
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
// Los importes y el alcance se calculan en el servidor, incluso si llegan alterados.
const shop = {
  ...body,
  planId: "ecommerce",
  vitrinas: 5,
  implementationCents: 1,
  mensualidad: 0,
  productos: 999,
};
const shopHeaders = { ...agent, "idempotency-key": randomUUID() };
for (const vitrinas of [
  undefined,
  null,
  0,
  2,
  -1,
  3.5,
  "5",
  true,
  {},
  [5],
  Number.MAX_SAFE_INTEGER,
]) {
  assert.equal(
    (await req("orders", { ...shop, vitrinas }, shopHeaders))[0],
    400,
  );
}
for (const planId of ["max", "ultra", "pro"]) {
  const input =
    planId === "pro" ? { ...body, vitrinas: 5 } : { ...body, planId };
  assert.equal((await req("orders", input, shopHeaders))[0], 400);
}
const [baseStatus, base] = await req(
  "orders",
  { email: randomUUID() + "@example.com", planId: "ecommerce", vitrinas: 3 },
  { "idempotency-key": randomUUID() },
);
assert.equal(baseStatus, 201);
assert.equal(base.conditions.vitrinasAdicionales, 0);
assert.equal(base.conditions.costoAdicional, 0);
assert.equal(base.conditions.productos, 45);
assert.equal(base.conditions.implementationCents, 490000);
assert.equal(base.conditions.monthlyCents, 25000);

const orders = await Promise.all(
  Array.from({ length: 4 }, () => req("orders", shop, shopHeaders)),
);
const other = orders[0][1];
assert(
  orders.every(
    ([status, order]) => status === 201 && order.reference === other.reference,
  ),
);
assert.equal(
  (await req("orders", { ...shop, vitrinas: 6 }, shopHeaders))[0],
  409,
);
const expected = {
  id: "ecommerce",
  nombre: "Ecommerce Inmersiva",
  currency: "USD",
  vitrinas: 5,
  vitrinasIncluidas: 3,
  vitrinasAdicionales: 2,
  precioVitrinaAdicional: 450,
  costoAdicional: 900,
  implementacionBase: 4900,
  productosPorVitrina: 15,
  productos: 75,
  implementacion: 5800,
  mensualidad: 250,
  implementationCents: 580000,
  monthlyCents: 25000,
};
for (const [key, value] of Object.entries(expected)) {
  assert.equal(other.conditions[key], value, key);
}
const sent = await wait(() => {
  const list = jobs(other.reference);
  return list.every((job) => job.status === "sent") && list;
});
assert.deepEqual(sent.map((job) => job.kind).sort(), ["client", "team"]);
for (const job of sent) {
  const { text, html, subject } = read(job.id);
  assert.match(subject, /Ecommerce Inmersiva/);
  assert(html.includes(other.reference));
  assert.match(html, /\$5\.800/);
  assert.match(html, /\$250/);
  assert.match(html, /Café/);
  assert.equal(html.includes("solo-equipo"), job.kind === "team");
  assert.equal(html.includes("mailto:"), job.kind === "team");
  assert.equal(html.includes("#token="), job.kind === "client");
  assert.equal(text.includes("#token="), job.kind === "client");
  assert.match(text, /5 vitrinas · hasta 75 productos/);
  assert.match(text, /2 × USD 450 = USD 900/);
  assert.match(text, /Implementación: USD 5800 · Mensualidad: USD 250/);
  assert(text.includes("Café"));
  assert.equal(text.includes("solo-equipo"), job.kind === "team");
}
const addEvent = (data) =>
  req(
    "internal/orders/" + other.reference + "/events",
    {
      visible: true,
      title: "Revisión",
      stage: "Preparación",
      detail: "Catálogo",
      nextStep: "Revisar",
      actor: "Equipo",
      ...data,
    },
    { authorization: "Bearer " + process.env.TEAM_SECRET },
  );
assert.equal((await addEvent({ product: 75 }))[0], 400);
// La integración manual permanece disponible para proyectos históricos.
sql(`UPDATE orders SET discovery=NULL WHERE ref='${other.reference}'`);
assert.equal((await addEvent({ product: 76 }))[0], 400);
assert.equal((await addEvent({ cycle: 1 }))[0], 400);
assert.equal((await addEvent({ product: 75 }))[0], 201);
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
const [projectStatus, project] = await req(
  "projects/" + other.reference,
  undefined,
  {
    authorization: "Bearer " + all.token,
  },
);
assert.equal(projectStatus, 200);
assert.deepEqual(project.conditions, other.conditions);
assert.deepEqual(project.summary, { oferta: "Café" });
assert.equal(project.history.length, 2);
assert.equal(project.history[0].data.stage, "Descubrimiento");
assert.equal(project.history[1].data.product, 75);
const [, retry] = await req("orders", shop, shopHeaders);
assert.equal(retry.reference, other.reference);
assert.deepEqual(retry.conditions, other.conditions);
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
