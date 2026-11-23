import "reflect-metadata";
import {
  Module,
  Controller,
  Get,
  Post,
  Put,
  Body,
  Headers,
  Param,
  Ip,
  HttpCode,
  BadRequestException,
  ConflictException,
  UnauthorizedException,
  NotFoundException,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { randomUUID, timingSafeEqual } from "node:crypto";
import isEmail from "validator/lib/isEmail";
import isUUID from "validator/lib/isUUID";
import { db, tx, env, hash, token, mail } from "./db";
import { plans } from "./catalog";
const bad = () => {
  throw new BadRequestException();
};
function auth(header: string, key: string) {
  if (
    !timingSafeEqual(
      Buffer.from(hash(header || "")),
      Buffer.from(hash("Bearer " + env(key))),
    )
  )
    throw new UnauthorizedException();
}
const stages = [
  "Descubrimiento",
  "Preparación",
  "Producción y revisión",
  "Lanzamiento",
  "Operación mensual",
];
const initial = {
  title: "Orden registrada",
  stage: stages[0],
  detail: "Pendiente de reunión",
  nextStep: "Coordinar reunión de descubrimiento",
  actor: "Develsoft",
};
const link = (t: string) => env("PANEL_URL") + "#token=" + t;
const fields = [
  "oferta",
  "audiencia",
  "ventaActual",
  "mejoras",
  "productos",
  "acuerdos",
  "preguntas",
];
function summary(b: any) {
  if (!b?.shared || typeof b.shared !== "object" || Array.isArray(b.shared))
    bad();
  for (const [k, v] of Object.entries(b.shared)) {
    if (!fields.includes(k) || typeof v !== "string") bad();
  }
  if (b.internal !== undefined && typeof b.internal !== "string") bad();
  return { shared: b.shared, internal: b.internal || "" };
}
@Controller()
class Api {
  @Get("health/live") live() {
    return { ok: true };
  }
  @Get("health/ready") async ready() {
    await db.query("SELECT 1 FROM orders LIMIT 0");
    return this.live();
  }
  @Put("internal/agent/sessions/:session/context") async context(
    @Headers("authorization") h: string,
    @Param("session") s: string,
    @Body() b: any,
  ) {
    auth(h, "AGENT_SECRET");
    const id = randomUUID();
    await db.query("INSERT INTO contexts VALUES($1,$2,$3)", [
      id,
      s,
      summary(b),
    ]);
    return { contextRef: id };
  }
  @Post("orders") async order(
    @Headers("idempotency-key") k: string,
    @Headers("authorization") h: string,
    @Headers("x-agent-session") session: string,
    @Body() b: any,
  ) {
    const email = String(b?.email || "")
        .trim()
        .toLowerCase(),
      plan = plans.find((p) => p.id === b?.planId);
    if (!k || k.length > 200 || !isEmail(email) || !plan)
      throw new BadRequestException();
    if (b.contextRef) {
      auth(h, "AGENT_SECRET");
      if (!isUUID(String(b.contextRef)) || !session) bad();
    }
    const fingerprint = hash(
      JSON.stringify([
        email,
        plan.id,
        b.contextRef || null,
        b.contextRef ? session : null,
      ]),
    );
    return tx(async (c) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        k,
      ]);
      let row = (await c.query("SELECT * FROM orders WHERE key=$1", [k]))
        .rows[0];
      if (row && row.fingerprint !== fingerprint) throw new ConflictException();
      if (!row) {
        const ref = randomUUID(),
          terms = {
            ...plan,
            currency: "USD",
            implementationCents: plan.implementacion * 100,
            monthlyCents: plan.mensualidad * 100,
          };
        let snapshot = null;
        if (b.contextRef) {
          snapshot = (
            await c.query(
              "SELECT summary FROM contexts WHERE id=$1 AND session=$2",
              [b.contextRef, session],
            )
          ).rows[0]?.summary;
          if (!snapshot) bad();
        }
        row = (
          await c.query(
            "INSERT INTO orders(ref,key,fingerprint,email,terms,summary) VALUES($1,$2,$3,$4,$5,$6) RETURNING *",
            [ref, k, fingerprint, email, terms, snapshot],
          )
        ).rows[0];
        await c.query(
          "INSERT INTO events(ref,visible,data) VALUES($1,true,$2)",
          [ref, initial],
        );
        const details =
          "Orden " +
          ref +
          " · Plan " +
          plan.nombre +
          "\nImplementación: USD " +
          plan.implementacion +
          " · Mensualidad: USD " +
          plan.mensualidad +
          "\n" +
          plan.escenas.total +
          " escenas, hasta " +
          plan.productos +
          " productos. " +
          plan.ciclos +
          ".\n";
        const shared = Object.entries(snapshot?.shared || {})
          .map(([k, v]) => k + ": " + v)
          .join("\n");
        await mail(
          c,
          ref,
          "client",
          email,
          "Tu orden de Develsoft",
          details +
            shared +
            "\nDevelsoft coordinará la reunión de descubrimiento. El cobro se realiza en esa reunión si decides avanzar.",
          link(await token(c, [ref], "link")),
        );
        await mail(
          c,
          ref,
          "team",
          env("TEAM_EMAIL"),
          "Preparar reunión de descubrimiento",
          details +
            email +
            "\n" +
            JSON.stringify(terms, null, 2) +
            "\n" +
            shared +
            "\nObservaciones internas: " +
            (snapshot?.internal || "Sin diagnóstico"),
        );
      }
      const status = (
        await c.query(
          "SELECT status FROM jobs WHERE ref=$1 AND kind='client'",
          [row.ref],
        )
      ).rows[0].status;
      return {
        reference: row.ref,
        createdAt: row.created,
        conditions: row.terms,
        status: "Pendiente de reunión de descubrimiento",
        clientEmailStatus: status,
      };
    });
  }
  @Post("access-links") @HttpCode(202) async links(
    @Ip() ip: string,
    @Body() b: any,
  ) {
    const id = String(b?.identifier || "")
      .trim()
      .toLowerCase();
    await tx(async (c) => {
      for (const k of ["ip:" + ip, "id:" + id]) {
        const r = await c.query(
          "INSERT INTO limits VALUES($1,1,now()+interval '15 minutes') ON CONFLICT(key) DO UPDATE SET count=CASE WHEN limits.until_at<now() THEN 1 ELSE limits.count+1 END,until_at=CASE WHEN limits.until_at<now() THEN excluded.until_at ELSE limits.until_at END RETURNING count",
          [hash(k)],
        );
        if (r.rows[0].count > 5) return;
      }
      const rows = (
        await c.query(
          "SELECT ref,email FROM orders WHERE email=$1 OR ref::text=$1",
          [id],
        )
      ).rows;
      if (rows.length)
        await mail(
          c,
          rows[0].ref,
          "access",
          rows[0].email,
          "Acceso a tus proyectos",
          "Consulta el seguimiento de tu proyecto.",
          link(
            await token(
              c,
              rows.map((x) => x.ref),
              "link",
            ),
          ),
        );
    });
    return { message: "Si encontramos tu orden, recibirás un enlace." };
  }
  @Post("access-sessions") async exchange(@Body() b: any) {
    return tx(async (c) => {
      const r = await c.query(
        "DELETE FROM access WHERE hash=$1 AND purpose='link' AND expires>now() RETURNING refs",
        [hash(String(b?.token))],
      );
      if (!r.rowCount) throw new UnauthorizedException();
      return { token: await token(c, r.rows[0].refs, "session") };
    });
  }
  private async refs(h: string) {
    const r = await db.query(
      "SELECT refs FROM access WHERE hash=$1 AND purpose='session' AND expires>now()",
      [hash(h?.startsWith("Bearer ") ? h.slice(7) : "")],
    );
    if (!r.rowCount) throw new UnauthorizedException();
    return r.rows[0].refs as string[];
  }
  @Get("projects") async projects(@Headers("authorization") h: string) {
    return (
      await db.query(
        "SELECT ref AS reference,terms->>'nombre' AS plan,created FROM orders WHERE ref=ANY($1::uuid[])",
        [await this.refs(h)],
      )
    ).rows;
  }
  @Get("projects/:ref") async project(
    @Headers("authorization") h: string,
    @Param("ref") ref: string,
  ) {
    if (!(await this.refs(h)).includes(ref)) throw new NotFoundException();
    const row = (
      await db.query(
        "SELECT ref AS reference,terms AS conditions,summary->'shared' AS summary FROM orders WHERE ref=$1",
        [ref],
      )
    ).rows[0];
    const history = (
      await db.query(
        "SELECT data,created FROM events WHERE ref=$1 AND visible ORDER BY id",
        [ref],
      )
    ).rows;
    return {
      ...row,
      plan: row.conditions.nombre,
      stages,
      ...history.at(-1).data,
      updatedAt: history.at(-1).created,
      history,
    };
  }
  @Post("internal/orders/:ref/events") async event(
    @Headers("authorization") h: string,
    @Param("ref") ref: string,
    @Body() b: any,
  ) {
    auth(h, "TEAM_SECRET");
    if (
      !isUUID(ref) ||
      typeof b?.visible !== "boolean" ||
      !stages.includes(b.stage) ||
      !["title", "detail", "nextStep", "actor"].every(
        (k) => typeof b[k] === "string" && b[k].trim(),
      )
    )
      bad();
    const order = (
      await db.query("SELECT terms FROM orders WHERE ref=$1", [ref])
    ).rows[0];
    if (!order) throw new NotFoundException();
    const { title, stage, detail, nextStep, actor, product, cycle, approval } =
      b;
    if (
      product !== undefined &&
      (!Number.isInteger(product) ||
        product < 1 ||
        product > order.terms.productos)
    )
      bad();
    if (
      cycle !== undefined &&
      (!Number.isInteger(cycle) ||
        cycle < 1 ||
        cycle > { pro: 1, max: 2, ultra: 4 }[order.terms.id as "pro"])
    )
      bad();
    if (
      approval !== undefined &&
      !["pendiente", "aprobado", "cambios solicitados"].includes(approval)
    )
      bad();
    await db.query("INSERT INTO events(ref,visible,data) VALUES($1,$2,$3)", [
      ref,
      b.visible,
      { title, stage, detail, nextStep, actor, product, cycle, approval },
    ]);
    return { ok: true };
  }
}
@Module({ controllers: [Api] })
class App {}
NestFactory.create(App).then(async (a) => {
  a.getHttpAdapter().getInstance().set("trust proxy", 1);
  a.enableCors({ origin: env("WEB_ORIGIN") });
  await a.listen(3000, "0.0.0.0");
});
