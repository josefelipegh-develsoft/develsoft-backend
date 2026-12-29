import { discovery } from "./discovery";
import "reflect-metadata";
import { audit } from "./audit";
import { requestLog } from "./logging";
import { HttpErrors } from "./http-errors";
import { stages } from "./stages";
import { TeamAuth, TeamGuard, EditorGuard, TeamRequest } from "./team-auth";
import { Invitations } from "./invitations";
import { Team } from "./team";
import {
  Module,
  Req,
  UseGuards,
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
import { orderTerms } from "./catalog";
import { accessEmail, clientEmail, teamEmail } from "./order-emails";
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
    return this.register(k, h, session, b);
  }
  @Post(["team/orders", "team/projects"])
  @UseGuards(TeamGuard, EditorGuard)
  createManual(
    @Headers("idempotency-key") key: string,
    @Body() b: any,
    @Req() req: TeamRequest,
  ) {
    if (!key || !isUUID(key) || b?.contextRef) throw new BadRequestException();
    return this.register(
      "team:" + req.member.id + ":" + key,
      "",
      "",
      b,
      req.member.id,
    );
  }
  private async register(
    k: string,
    h: string,
    session: string,
    b: any,
    author?: string,
  ) {
    const email = String(b?.email || "")
      .trim()
      .toLowerCase();
    const terms = orderTerms(b?.planId, b?.vitrinas);
    // Los planes retirados solo admiten reintentos de órdenes ya registradas.
    const legacy =
      (b?.planId === "max" || b?.planId === "ultra") &&
      b.vitrinas === undefined;
    if (!k || k.length > 200 || !isEmail(email) || (!terms && !legacy))
      throw new BadRequestException();
    if (b.contextRef) {
      auth(h, "AGENT_SECRET");
      if (!isUUID(String(b.contextRef)) || !session) bad();
    }
    const fingerprint = hash(
      JSON.stringify([
        email,
        b.planId,
        b.contextRef || null,
        b.contextRef ? session : null,
        // Conservar las huellas anteriores de Pro y de los planes retirados.
        ...(terms?.id === "ecommerce" ? [terms.vitrinas] : []),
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
        if (!terms) throw new BadRequestException();
        const ref = randomUUID();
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
            "INSERT INTO orders(ref,key,fingerprint,email,terms,summary,discovery) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *",
            [
              ref,
              k,
              fingerprint,
              email,
              terms,
              snapshot,
              { state: "pending", version: 0 },
            ],
          )
        ).rows[0];
        await c.query(
          "INSERT INTO events(ref,visible,data,author_id) VALUES($1,true,$2,$3)",
          [ref, initial, author],
        );
        if (author) await audit(c, "order.created", { actorId: author, ref });
        const order = { ref, terms, shared: snapshot?.shared };
        const projectLink = link(await token(c, [ref], "link"));
        await mail(c, ref, "client", email, clientEmail(order, projectLink));
        await mail(
          c,
          ref,
          "team",
          env("TEAM_EMAIL"),
          teamEmail(order, email, snapshot?.internal),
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
          accessEmail(
            link(
              await token(
                c,
                rows.map((x) => x.ref),
                "link",
              ),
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
  @Post("projects/:ref/discovery")
  async decide(
    @Headers("authorization") h: string,
    @Param("ref") ref: string,
    @Body() b: any,
  ) {
    if (!(await this.refs(h)).includes(ref)) throw new NotFoundException();
    return discovery(ref, b);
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
        "SELECT ref AS reference,terms AS conditions,discovery-'draft' AS discovery,summary->'shared' AS summary FROM orders WHERE ref=$1",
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
    const cycles: Record<string, number> = { pro: 1, max: 2, ultra: 4 };
    if (
      cycle !== undefined &&
      (!Number.isInteger(cycle) ||
        cycle < 1 ||
        cycle > (cycles[order.terms.id] ?? 0))
    )
      bad();
    if (
      approval !== undefined &&
      !["pendiente", "aprobado", "cambios solicitados"].includes(approval)
    )
      bad();
    await tx(async (c) => {
      if (b.visible) {
        const {
          rows: [locked],
        } = await c.query(
          "SELECT discovery FROM orders WHERE ref=$1 FOR UPDATE",
          [ref],
        );
        if (
          locked.discovery &&
          (locked.discovery.state !== "started" || stage === stages[0])
        )
          bad();
      }
      await c.query("INSERT INTO events(ref,visible,data) VALUES($1,$2,$3)", [
        ref,
        b.visible,
        { title, stage, detail, nextStep, actor, product, cycle, approval },
      ]);
      await audit(
        c,
        b.visible ? "project.published" : "project.internal_event",
        { ref, source: "internal", details: { visible: b.visible } },
      );
    });
    return { ok: true };
  }
}
@Module({
  controllers: [Api, TeamAuth, Team, Invitations],
  providers: [TeamGuard, EditorGuard],
})
class App {}
NestFactory.create(App).then(async (a) => {
  a.use(requestLog);
  a.useGlobalFilters(new HttpErrors(a.getHttpAdapter()));
  a.getHttpAdapter().getInstance().set("trust proxy", 1);
  a.use(
    "/team",
    (
      _req: unknown,
      res: { setHeader: (key: string, value: string) => void },
      next: () => void,
    ) => {
      res.setHeader("Cache-Control", "private, no-store");
      next();
    },
  );
  a.enableCors({ origin: env("WEB_ORIGIN"), exposedHeaders: ["X-Request-Id"] });
  await a.listen(3000, "0.0.0.0");
});
