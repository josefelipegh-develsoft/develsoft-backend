import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID, randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

assert.equal(process.env.MAIL_TRANSPORT, "test");
const compose = (args, input) =>
  execFileSync("docker", ["compose", ...args], {
    encoding: "utf8",
    input,
  }).trim();
const sql = (query) =>
  compose([
    "exec",
    "-T",
    "postgres",
    "psql",
    "-U",
    process.env.PGUSER,
    "-d",
    process.env.PGDATABASE,
    "-Atc",
    query,
  ]);
const run = (args, input) =>
  compose(["exec", "-T", "api", "node", "dist/team-member.js", ...args], input);
const key = randomUUID();
const email = (role) => role + key + "@example.com";
const password = randomBytes(25).toString("hex");
let requestId;
async function api(
  path,
  status,
  token,
  data,
  method = data ? "POST" : "GET",
  headers = {},
) {
  const response = await fetch("http://127.0.0.1:3000/" + path, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: "Bearer " + token } : {}),
      ...headers,
    },
    body: data ? JSON.stringify(data) : undefined,
  });
  requestId = response.headers.get("x-request-id");
  assert.match(requestId, /^[a-f0-9-]{36}$/);
  assert.equal(response.status, status, path);
  if (status !== 204) return response.json();
}
async function mailToken(kind, recipient) {
  for (let i = 0; i < 50; i++) {
    const id = sql(
      `SELECT id FROM jobs WHERE recipient='${recipient}' AND kind='${kind}' AND status='sent' ORDER BY due DESC LIMIT 1`,
    );
    if (id)
      return JSON.parse(
        compose(["exec", "-T", "worker", "cat", "/tmp/" + id + ".json"]),
      ).text.split("#token=")[1];
    await sleep(300);
  }
  throw Error("No se recibió correo de prueba");
}
const login = (role, status = 200, pwd = password) =>
  api("team/auth/login", status, null, { email: email(role), password: pwd });
for (const role of ["admin", "member", "viewer"])
  run(["create", email(role), role, role], password);
await login("admin", 401, "clave inválida");
await login("unknown", 401);
const a = await login("admin"),
  m = await login("member"),
  v = await login("viewer");
const admin = a.accessToken,
  member = m.accessToken,
  viewer = v.accessToken;
await api("team/dashboard", 401);
await api("team/orders", 401, process.env.TEAM_SECRET);
await api("team/orders", 401, admin.slice(0, -10) + "invalid");
assert.deepEqual(await api("team/auth/me", 200, member), m.member);
assert(
  !JSON.stringify(await api("team/members", 200, viewer)).includes("password"),
);
const { contextRef } = await api(
  "internal/agent/sessions/" + key + "/context",
  200,
  process.env.AGENT_SECRET,
  { shared: { oferta: "Catálogo" }, internal: "diagnóstico privado" },
  "PUT",
);
const order = await api(
  "orders",
  201,
  process.env.AGENT_SECRET,
  { email: email("client"), planId: "ecommerce", vitrinas: 5, contextRef },
  "POST",
  { "idempotency-key": key, "x-agent-session": key },
);
const orderRequest = requestId;
const ref = order.reference,
  o = "team/orders/" + ref,
  p = "team/projects/" + ref;
const client = (
  await api("access-sessions", 201, null, {
    token: await mailToken("client", email("client")),
  })
).token;
await api(o, 401, client);
await api("projects/" + ref, 401, admin);
assert.equal(
  (await api(o, 200, viewer)).summary.internal,
  "diagnóstico privado",
);
await api(o, 403, viewer, { status: "following" }, "PATCH");
await api(o, 403, member, { status: "accepted" }, "PATCH");
await api(o, 400, admin, { conditions: {} }, "PATCH");
await api(o, 400, admin, { assigneeId: v.member.id }, "PATCH");
await api(p, 400, member, { completedUnits: 6 }, "PATCH");
const meetingAt = new Date(Date.now() + 3600000).toISOString();
const updated = await api(
  o,
  200,
  member,
  { clientName: "Casa Luma", meetingAt, assigneeId: m.member.id },
  "PATCH",
);
assert.equal(updated.status, "following");
await api(o, 200, admin, { status: "accepted" }, "PATCH");
await api(
  p,
  200,
  member,
  {
    completedUnits: 3,
    reviewPending: true,
    tasks: [{ title: "Catálogo", done: true }],
  },
  "PATCH",
);
await api(p + "/notes", 201, member, { detail: "nota privada" });
await api(p + "/notes", 400, member, { detail: "oculto", visible: true });
await api(p + "/events", 403, viewer, {});
const event = {
  phase: 4,
  title: "Revisión",
  detail: "Tres vitrinas listas",
  nextStep: "Aprobar",
};
await api(p + "/events", 400, member, { ...event, product: 76 });
await api(p + "/events", 400, member, { ...event, visible: false });
await api(p + "/events", 201, member, event);
const list = await api(
  "team/projects?phase=4&review=true&assignee=me&plan=ecommerce&status=accepted&q=luma&limit=1",
  200,
  member,
);
assert.equal(list.items[0].reference, ref);
assert.equal(list.items[0].completedUnits, 3);
assert.equal(list.items[0].conditions.implementationCents, 580000);
assert.equal((await api("team/orders?q=" + ref, 200, member)).total, 1);
assert.equal(
  (await api("team/orders?q=" + ref + "&page=2&limit=1", 200, member)).items
    .length,
  0,
);
const d = await api("team/dashboard", 200, member);
assert(d.agenda.some((x) => x.reference === ref));
assert(d.activeProjects > 0 && d.pendingReviews > 0);
const detail = await api(p, 200, member);
assert(
  detail.history.some((x) => x.data.detail === "nota privada" && !x.visible),
);
assert.equal(detail.tasks[0].done, true);
const portal = await api("projects/" + ref, 200, client);
assert.equal(portal.stage, "Producción y revisión");
assert.equal(portal.cycle, undefined);
assert.equal(detail.phase, 4);
const manual = { email: email("pro"), planId: "pro" };
const headers = { "idempotency-key": randomUUID() };
await api("team/orders", 403, viewer, manual, "POST", headers);
const pro = await api("team/orders", 201, member, manual, "POST", headers);
assert.equal(
  (await api("team/projects", 201, member, manual, "POST", headers)).reference,
  pro.reference,
);
const proPath = "team/projects/" + pro.reference;
await api(proPath, 400, member, { completedUnits: 10 }, "PATCH");
await api(proPath + "/events", 400, member, { ...event, cycle: 2 });
assert.equal(
  (await api(proPath + "/events", 201, member, event)).data.cycle,
  1,
);
assert.equal((await api(proPath, 200, member)).phase, 4);

assert.equal(portal.history.length, 2);
assert.doesNotMatch(
  JSON.stringify(portal),
  /privad|Casa Luma|password|assignee/,
);
await api("team/audit", 401, client);
await api("team/audit", 403, viewer);
await api("team/audit", 403, member);
await api("team/audit?limit=101", 400, admin);
await api("team/audit?action=invalid", 400, admin);
const activity = async (query) =>
  (await api("team/audit?" + query, 200, admin)).items;
const changes = await activity("ref=" + ref);
assert.deepEqual(
  changes.map((e) => e.action),
  [
    "project.published",
    "project.note_added",
    "order.updated",
    "order.updated",
    "order.updated",
  ],
);
assert.equal(changes[0].details.phase, 4);
assert.equal(changes[0].actorId, m.member.id);
assert.equal(changes[2].details.units, 3);
assert.equal(changes[3].details.status, "accepted");
assert.equal(changes[4].details.assigneeId, m.member.id);
assert.equal(
  (await activity("ref=" + pro.reference + "&action=order.created")).length,
  1,
);
const first = await api("team/audit?limit=1&ref=" + ref, 200, admin);
assert.equal(first.nextBefore, changes[0].id);
assert.equal(
  (await activity("ref=" + ref + "&before=" + first.nextBefore))[0].id,
  changes[1].id,
);
assert.equal(
  (await activity("requestId=" + changes[0].requestId))[0].id,
  changes[0].id,
);
assert(
  (await activity("actorId=" + v.member.id + "&action=access.denied")).length >
    0,
);
assert((await activity("action=auth.login_failed")).some((e) => !e.actorId));
const marker = "private-" + randomUUID();
await api("team/orders?q=" + marker, 200, admin, undefined, "GET", {
  "x-request-id": marker,
});
await api("unknown/" + marker, 404);
const missingRequest = requestId;
await api("health/ready", 200);
const healthRequest = requestId;
const refresh = { refreshToken: a.refreshToken };
const renewed = await api("team/auth/refresh", 200, null, refresh);
await api("team/auth/refresh", 401, null, refresh);
await api("team/auth/logout", 204, renewed.accessToken, {});
await api(o, 401, admin);
await api("team/auth/refresh", 401, null, {
  refreshToken: renewed.refreshToken,
});
await api("team/auth/forgot-password", 202, null, { email: email("member") });
const reset = {
  token: await mailToken("team-reset", email("member")),
  password: password + "new",
};
await api("team/auth/reset-password", 204, null, reset);
await api("team/auth/reset-password", 400, null, reset);
await api(o, 401, member);
await login("member", 401);
await login("member", 200, reset.password);
run(["disable", email("viewer")]);
await api(o, 401, viewer);
await login("viewer", 401);
const history = sql("SELECT json_agg(a) FROM team_audit a");
for (const action of [
  "auth.login",
  "auth.logout",
  "auth.reset",
  "auth.reset_requested",
  "auth.refresh",
  "member.disabled",
  "member.created",
])
  assert(JSON.parse(history).some((e) => e.action === action));
const logs = compose([
  "logs",
  "--no-color",
  "--no-log-prefix",
  "api",
  "worker",
]);
for (const value of [
  key,
  password,
  admin,
  m.refreshToken,
  reset.token,
  client,
  marker,
  "Casa Luma",
  "nota privada",
  "diagnóstico privado",
  "Tres vitrinas listas",
]) {
  assert(!logs.includes(value), "Dato privado en log");
  assert(!history.includes(value), "Dato privado en auditoría");
}
const entries = logs
  .split("\n")
  .filter((line) => line.startsWith("{"))
  .map((line) => JSON.parse(line));
assert(!entries.some((e) => e.requestId === healthRequest));
assert(
  entries.some(
    (e) =>
      e.requestId === missingRequest &&
      e.status === 404 &&
      e.route === "unmatched",
  ),
);
assert(
  entries.some(
    (e) =>
      e.requestId === changes[0].requestId &&
      e.memberId === m.member.id &&
      e.route === "/team/projects/:ref/events" &&
      e.status === 201 &&
      e.durationMs >= 0,
  ),
);
assert(
  entries.some(
    (e) =>
      e.requestId === orderRequest &&
      e.event === "mail.sent" &&
      e.kind === "client",
  ),
);
console.log("Portal del equipo y auditoría OK");
