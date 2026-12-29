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
await api(o, 400, admin, { status: "accepted" }, "PATCH");
await api(o, 400, member, { meetingAt }, "PATCH");
await api(o, 200, member, { clientName: "Casa Luma" }, "PATCH");
const schedule = {
  action: "schedule",
  version: 0,
  at: meetingAt,
  zone: "America/Caracas",
  meet: "https://meet.google.com/abc-defg-hij",
  notify: false,
};
await api(p + "/discovery", 400, member, {
  ...schedule,
  assigneeId: v.member.id,
});
const updated = await api(p + "/discovery", 201, member, {
  ...schedule,
  assigneeId: m.member.id,
});
assert.equal(updated.status, "following");
assert.equal(updated.discovery.host, m.member.name);
assert.equal(updated.assigneeId, m.member.id);
assert(
  (await api("team/dashboard", 200, member)).agenda.some(
    (x) => x.reference === ref,
  ),
);
await api(p, 400, member, { assigneeId: a.member.id }, "PATCH");
await api(p + "/discovery", 201, member, { action: "complete", version: 1 });
await api(p + "/discovery", 201, member, {
  action: "publish",
  version: 2,
  objective: "Objetivo",
  direction: "Diseño",
  products: "Café",
  notify: false,
});
const activate = { version: 4, paymentVerified: true, notify: false };
await api(o + "/activate", 409, admin, activate);
await api("projects/" + ref + "/discovery", 201, client, {
  action: "confirm",
  version: 3,
});
const payments = "team/orders?q=" + ref + "&commercial=payment";
assert.equal(
  (await api(payments, 200, member)).items[0].commercialStatus,
  "payment",
);
assert.equal(
  (await api("team/orders?q=" + ref + "&commercial=following", 200, member))
    .total,
  0,
);
await api(o + "/activate", 403, member, activate);
await api(o + "/activate", 400, admin, { ...activate, paymentVerified: false });
assert.equal((await api(o + "/activate", 201, admin, activate)).phase, 2);
await api(o + "/activate", 409, admin, activate);
assert.equal((await api(payments, 200, member)).total, 0);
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
assert(!d.agenda.some((x) => x.reference === ref));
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
await api(proPath + "/events", 400, member, event);
// Simular un proyecto histórico anterior a Descubrimiento.
sql(`UPDATE orders SET discovery=NULL WHERE ref='${pro.reference}'`);
await api(proPath, 400, member, { completedUnits: 10 }, "PATCH");
await api(proPath + "/events", 400, member, { ...event, cycle: 2 });
assert.equal(
  (await api(proPath + "/events", 201, member, event)).data.cycle,
  1,
);
assert.equal((await api(proPath, 200, member)).phase, 4);

assert.equal(portal.history.length, 7);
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
    "project.published",
    "project.payment_verified",
    "project.client_response",
    "project.published",
    "project.published",
    "project.published",
    "order.updated",
  ],
);
assert.equal(changes[0].details.phase, 4);
assert.equal(changes[0].actorId, m.member.id);
assert.equal(changes[2].details.units, 3);
assert.equal(changes[3].details.status, "activate");
assert.equal(changes[8].details.assigneeId, m.member.id);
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
const invitations = "team/invitations";
const person = { name: "Ana <Prueba>", email: email("invite"), role: "viewer" };
await api(invitations, 401);
for (const unauthorized of [member, viewer]) {
  await api(invitations, 403, unauthorized);
  await api(invitations, 403, unauthorized, person);
}
await api(invitations, 400, admin, { ...person, role: "other" });
await api(invitations, 409, admin, { ...person, email: email("viewer") });
const created = await api(invitations, 201, admin, person);
const base = invitations + "/" + created.id;
assert.equal(
  Date.parse(created.expires) - Date.parse(created.created),
  86400000,
);
assert.equal(created.invitedBy, a.member.id);
await api(invitations, 409, admin, {
  ...person,
  email: person.email.toUpperCase(),
});
const directory = await api(invitations, 200, admin);
assert(directory.some((i) => i.id === created.id && i.status === "pending"));
assert.doesNotMatch(JSON.stringify(directory), /token|payload|hash/i);
async function inviteToken(id) {
  for (let i = 0; i < 50; i++) {
    const job = sql(
      `SELECT j.id FROM jobs j JOIN team_invitations i ON i.job_id=j.id WHERE i.id='${id}' AND j.status='sent'`,
    );
    if (job) {
      const message = JSON.parse(
        compose(["exec", "-T", "worker", "cat", "/tmp/" + job + ".json"]),
      );
      assert(message.html.includes("Ana &#60;Prueba&#62;"));
      assert(!message.html.includes("<Prueba>"));
      assert(
        message.html.includes("Portal del equipo") &&
          message.html.includes("Aceptar invitación"),
      );
      const link = message.text.match(/https:\/\/\S+#token=\S+/)[0];
      assert(message.html.includes(link));
      assert.equal(link.split("#")[0], process.env.TEAM_INVITE_URL);
      return link.split("#token=")[1];
    }
    await sleep(200);
  }
  throw Error("Falta el correo de invitación");
}
const firstToken = await inviteToken(created.id);
const preview = invitations + "/preview",
  accept = invitations + "/accept";
assert.equal(
  (await api(preview, 200, null, { token: firstToken })).role,
  "viewer",
);
await api(base + "/resend", 403, member, {});
await api(base + "/revoke", 403, viewer, {});
await api(base + "/resend", 200, admin, {});
await api(accept, 410, null, { token: firstToken, password });
const activeToken = await inviteToken(created.id);
assert.notEqual(activeToken, firstToken);
await api(accept, 400, null, { token: activeToken, password: "short" });
const results = await Promise.all(
  [1, 2].map(() =>
    fetch("http://127.0.0.1:3000/" + accept, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: activeToken,
        password,
        role: "admin",
        email: email("admin"),
      }),
    }),
  ),
);
assert.deepEqual(results.map((r) => r.status).sort(), [204, 410]);
await api(preview, 410, null, { token: activeToken });
await api(base + "/resend", 410, admin, {});
const invited = await login("invite");
assert.equal(invited.member.role, "viewer");
assert.equal(invited.member.email, person.email);
await api(invitations, 403, invited.accessToken);
assert(
  (await api("team/members", 200, admin)).some((m) => m.email === person.email),
);
assert((await api("team/members", 200, member)).every((m) => !m.email));
const expiring = await api(invitations, 201, admin, {
  ...person,
  email: email("expired"),
  role: "member",
});
const stale = await inviteToken(expiring.id);
sql(
  `UPDATE team_invitations SET expires=now()-interval '1 second' WHERE id='${expiring.id}'`,
);
await api(accept, 410, null, { token: stale, password });
assert(
  (await api(invitations, 200, admin)).some(
    (i) => i.id === expiring.id && i.status === "expired",
  ),
);
await api(invitations + "/" + expiring.id + "/resend", 200, admin, {});
const revoked = await inviteToken(expiring.id);
await api(invitations + "/" + expiring.id + "/revoke", 204, admin, {});
await api(accept, 410, null, { token: revoked, password });
for (const action of ["created", "resent", "accepted", "revoked"]) {
  const items = await activity("action=invitation." + action);
  assert(
    items.some((e) =>
      [created.id, expiring.id].includes(e.details.invitationId),
    ),
  );
}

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
  firstToken,
  activeToken,
  revoked,
  stale,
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
