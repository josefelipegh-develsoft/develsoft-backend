import { discovery } from "./discovery";
import {
  Controller,
  Get,
  Post,
  Patch,
  Query,
  Param,
  Body,
  Req,
  UseGuards,
  BadRequestException,
  NotFoundException,
  ParseUUIDPipe,
  ForbiddenException,
} from "@nestjs/common";
import { audit, actions } from "./audit";
import { db, tx } from "./db";
import { TeamGuard, EditorGuard, TeamRequest } from "./team-auth";
import isUUID from "validator/lib/isUUID";
import isISO8601 from "validator/lib/isISO8601";
import { stages } from "./stages";

const statuses = ["new", "following", "accepted", "declined"];
// Solo proyecciones de estado. El borrador y el enlace de reunión quedan en el detalle.
const overview = `(SELECT p.*, o.discovery->>'state' AS "discoveryState",
 (o.discovery->>'request' IS NOT NULL) AS "rescheduleRequested",
 CASE WHEN p.status!='declined' AND o.discovery->>'state'='confirmed'
 THEN 'payment' ELSE p.status END AS "commercialStatus"
 FROM team_projects p JOIN orders o ON o.ref=p.reference)`;
function invalid(): never {
  throw new BadRequestException();
}
function text(value: unknown, max = 200) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    value.includes("\0")
  )
    invalid();
  return value.trim();
}
function only(body: any, keys: string[]) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    !Object.keys(body).length ||
    Object.keys(body).some((k) => !keys.includes(k))
  )
    invalid();
}
function date(value: unknown) {
  const s = text(value, 40);
  if (
    !isISO8601(s, { strict: true, strictSeparator: true }) ||
    !/(Z|[+-]\d\d:\d\d)$/.test(s) ||
    !Number.isFinite(Date.parse(s))
  )
    invalid();
  return s;
}
function pageNumber(v: unknown, defaultValue: number, max: number) {
  if (v === undefined) return defaultValue;
  if (typeof v !== "string" || !/^\d+$/.test(v) || +v < 1 || +v > max)
    invalid();
  return +v;
}
const phaseNames = [
  "Descubrimiento",
  "Cimientos",
  "El núcleo",
  "Ciclo de lanzamiento",
  "Entrega",
  "Operación",
];
@Controller("team")
@UseGuards(TeamGuard)
export class Team {
  @Get("audit")
  async activity(@Query() q: Record<string, string>, @Req() req: TeamRequest) {
    if (req.member.role !== "admin") throw new ForbiddenException();
    const limit = pageNumber(q.limit, 30, 100);
    const where: string[] = [];
    const args: unknown[] = [];
    for (const [key, col] of Object.entries({
      actorId: "actor_id",
      ref: "ref",
      requestId: "request_id",
    })) {
      const val = q[key];
      if (val === undefined) continue;
      if (typeof val !== "string" || !isUUID(val)) invalid();
      where.push("a." + col + "=$" + args.push(val));
    }
    if (q.action !== undefined) {
      if (!actions.some((a) => a === q.action)) invalid();
      where.push("a.action=$" + args.push(q.action));
    }
    if (q.before !== undefined) {
      if (typeof q.before !== "string" || !/^\d{1,18}$/.test(q.before))
        invalid();
      where.push("a.id<$" + args.push(q.before));
    }
    const { rows } = await db.query(
      `SELECT a.id,a.created,a.request_id AS "requestId",a.actor_id AS "actorId",
 m.name AS actor,a.source,a.action,a.ref,a.target_id AS "targetId",a.details FROM team_audit a
 LEFT JOIN team_members m ON m.id=a.actor_id
 ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY a.id DESC LIMIT $${args.push(limit + 1)}`,
      args,
    );
    return {
      items: rows.slice(0, limit),
      nextBefore: rows.length > limit ? rows[limit - 1].id : null,
    };
  }
  @Get("members")
  async members(@Req() req: TeamRequest) {
    return (
      await db.query(
        `SELECT id,name,role${req.member.role === "admin" ? ",email" : ""} FROM team_members WHERE active ORDER BY name,id`,
      )
    ).rows;
  }
  @Get("dashboard")
  async dashboard(@Query("from") start?: string, @Query("to") end?: string) {
    const from = start === undefined ? new Date().toISOString() : date(start);
    const to =
      end === undefined
        ? new Date(Date.parse(from) + 86400000).toISOString()
        : date(end);
    const range = Date.parse(to) - Date.parse(from);
    if (range <= 0 || range > 31 * 86400000) invalid();
    const [counts, tasks, agenda] = await Promise.all([
      db.query(`SELECT count(*) FILTER (WHERE status='new')::int AS "newOrders",
 count(*) FILTER (WHERE status='accepted')::int AS "activeProjects",
 count(*) FILTER (WHERE "reviewPending" AND status!='declined')::int AS "pendingReviews" FROM team_projects`),
      db.query(`SELECT * FROM ${overview} AS overview WHERE status!='declined' AND
 ("reviewPending" OR status='new' OR "discoveryState" IN ('completed','confirmed','corrections')
 OR "rescheduleRequested" OR (phase=1 AND "meetingAt" IS NULL AND status='following'
 AND ("discoveryState" IS NULL OR "discoveryState"='pending')))
 ORDER BY "reviewPending" DESC,created,reference LIMIT 20`),
      db.query(
        `SELECT reference,"clientName",email,assignee,"meetingAt" FROM team_projects WHERE
 "meetingAt">=$1 AND "meetingAt"<$2 AND status!='declined' ORDER BY "meetingAt",reference`,
        [from, to],
      ),
    ]);
    return {
      ...counts.rows[0],
      attention: tasks.rows,
      agenda: agenda.rows,
      phases: phaseNames,
    };
  }

  @Get(["orders", "projects"])
  async list(@Query() q: Record<string, string>, @Req() req: TeamRequest) {
    const page = pageNumber(q.page, 1, 1000000),
      limit = pageNumber(q.limit, 20, 100);
    const where: string[] = [],
      args: unknown[] = [];
    function add(condition: string, value: unknown) {
      args.push(value);
      where.push(condition.replaceAll("?", "$" + args.length));
    }
    if (q.q !== undefined)
      add(
        `strpos(lower(concat_ws(' ',reference::text,email,"clientName",conditions->>'nombre')),lower(?))>0`,
        text(q.q),
      );
    if (q.status !== undefined) {
      if (!statuses.includes(q.status)) invalid();
      add("status=?", q.status);
    }
    if (q.commercial !== undefined) {
      if (![...statuses, "payment"].includes(q.commercial)) invalid();
      add('"commercialStatus"=?', q.commercial);
    }
    if (q.plan !== undefined) add("conditions->>'id'=?", text(q.plan, 40));
    if (q.phase !== undefined) add("phase=?", pageNumber(q.phase, 1, 6));
    if (q.assignee !== undefined) {
      if (q.assignee === "unassigned") where.push('"assigneeId" IS NULL');
      else {
        const id = q.assignee === "me" ? req.member.id : q.assignee;
        if (typeof id !== "string" || !isUUID(id)) invalid();
        add('"assigneeId"=?', id);
      }
    }
    if (q.review !== undefined) {
      if (!["true", "false"].includes(q.review)) invalid();
      add('"reviewPending"=?', q.review === "true");
    }
    const filter = where.length ? "WHERE " + where.join(" AND ") : "";
    const result = await db.query(
      `WITH filtered AS (SELECT p.* FROM ${overview} p ${filter}),
 selected AS (SELECT * FROM filtered ORDER BY "updatedAt" DESC,reference LIMIT $${args.length + 1} OFFSET $${args.length + 2})
 SELECT (SELECT count(*)::int FROM filtered) AS total,
 COALESCE(json_agg(selected ORDER BY "updatedAt" DESC,reference),'[]') AS items FROM selected`,
      [...args, limit, (page - 1) * limit],
    );
    return { page, limit, ...result.rows[0] };
  }

  @Get(["orders/:ref", "projects/:ref"])
  async detail(@Param("ref", ParseUUIDPipe) ref: string) {
    const result = await db.query(
      `SELECT p.*,o.discovery,o.summary,o.tasks,
 (SELECT json_agg(json_build_object('kind',kind,'status',j.status) ORDER BY kind) FROM jobs j WHERE j.ref=o.ref AND kind IN ('client','team')) AS emails,
 (SELECT json_agg(json_build_object('id',e.id,'visible',e.visible,'data',e.data,'created',e.created,'author',m.name,'phase',e.team_phase) ORDER BY e.id)
 FROM events e LEFT JOIN team_members m ON m.id=e.author_id WHERE e.ref=o.ref) AS history
 FROM team_projects p JOIN orders o ON o.ref=p.reference WHERE p.reference=$1`,
      [ref],
    );
    if (!result.rowCount) throw new NotFoundException();
    return result.rows[0];
  }

  @Post("orders/:ref/activate")
  @UseGuards(EditorGuard)
  async activate(
    @Param("ref", ParseUUIDPipe) ref: string,
    @Body() b: any,
    @Req() req: TeamRequest,
  ) {
    only(b, ["version", "paymentVerified", "notify"]);
    await discovery(ref, { ...b, action: "activate" }, req.member);
    return this.detail(ref);
  }

  @Post("projects/:ref/discovery")
  @UseGuards(EditorGuard)
  async manage(
    @Param("ref", ParseUUIDPipe) ref: string,
    @Body() b: any,
    @Req() req: TeamRequest,
  ) {
    await discovery(ref, b, req.member);
    return this.detail(ref);
  }
  @Patch(["orders/:ref", "projects/:ref"])
  @UseGuards(EditorGuard)
  async update(
    @Param("ref", ParseUUIDPipe) ref: string,
    @Body() b: any,
    @Req() req: TeamRequest,
  ) {
    only(b, [
      "clientName",
      "assigneeId",
      "meetingAt",
      "status",
      "tasks",
      "completedUnits",
      "reviewPending",
    ]);
    await tx(async (c) => {
      const {
        rows: [order],
      } = await c.query(
        "SELECT terms,discovery,commercial_status,assignee FROM orders WHERE ref=$1 FOR UPDATE",
        [ref],
      );
      if (!order) throw new NotFoundException();
      const changes: Record<string, unknown> = {};
      if ("clientName" in b) changes.client_name = text(b.clientName, 120);
      if ("assigneeId" in b) {
        if (
          b.assigneeId !== null &&
          (typeof b.assigneeId !== "string" ||
            !isUUID(b.assigneeId) ||
            !(
              await c.query(
                "SELECT id FROM team_members WHERE id=$1 AND active AND role!='viewer'",
                [b.assigneeId],
              )
            ).rowCount)
        )
          invalid();
        // El anfitrión anunciado al cliente solo cambia al reprogramar.
        if (
          order.discovery?.state === "scheduled" &&
          b.assigneeId !== order.assignee
        )
          invalid();
        changes.assignee = b.assigneeId;
      }
      if ("meetingAt" in b) {
        if (order.discovery) invalid();
        changes.meeting_at = b.meetingAt === null ? null : date(b.meetingAt);
        if (b.meetingAt && order.commercial_status === "new")
          changes.commercial_status = "following";
      }
      if ("status" in b) {
        if (!statuses.includes(b.status)) invalid();
        if (
          req.member.role !== "admin" &&
          [order.commercial_status, b.status].some((s) =>
            ["accepted", "declined"].includes(s),
          )
        )
          throw new ForbiddenException();
        if (
          order.discovery &&
          b.status !== order.commercial_status &&
          (b.status === "accepted" || order.discovery.state === "started")
        )
          invalid();
        changes.commercial_status = b.status;
      }
      if ("reviewPending" in b) {
        if (typeof b.reviewPending !== "boolean") invalid();
        changes.review_pending = b.reviewPending;
      }
      if ("completedUnits" in b) {
        const total = order.terms.vitrinas ?? order.terms.escenas?.total;
        if (
          !Number.isInteger(total) ||
          !Number.isInteger(b.completedUnits) ||
          b.completedUnits < 0 ||
          b.completedUnits > total
        )
          invalid();
        changes.completed_units = b.completedUnits;
      }
      if ("tasks" in b) {
        if (!Array.isArray(b.tasks) || b.tasks.length > 100) invalid();
        changes.tasks = JSON.stringify(
          b.tasks.map((task: any) => {
            only(task, ["title", "done"]);
            if (typeof task.done !== "boolean") invalid();
            return { title: text(task.title), done: task.done };
          }),
        );
      }
      await audit(c, "order.updated", {
        ref,
        details: {
          fields: Object.keys(changes),
          status: changes.commercial_status as string | undefined,
          assigneeId: b.assigneeId,
          units: b.completedUnits,
          review: b.reviewPending,
        },
      });
      const assignments = Object.keys(changes).map(
        (key, i) => key + "=$" + (i + 2),
      );
      await c.query(
        `UPDATE orders SET updated_at=now(),${assignments.join(",")} WHERE ref=$1`,
        [ref, ...Object.values(changes)],
      );
      await c.query(
        "INSERT INTO events(ref,visible,author_id,data) VALUES($1,false,$2,$3)",
        [ref, req.member.id, { kind: "changes", fields: Object.keys(changes) }],
      );
    });
    return this.detail(ref);
  }

  @Post("projects/:ref/notes")
  @UseGuards(EditorGuard)
  async note(
    @Param("ref", ParseUUIDPipe) ref: string,
    @Body() b: any,
    @Req() req: TeamRequest,
  ) {
    only(b, ["detail"]);
    return this.append(ref, req, false, {
      kind: "note",
      detail: text(b.detail, 5000),
    });
  }
  @Post("projects/:ref/events")
  @UseGuards(EditorGuard)
  async publish(
    @Param("ref", ParseUUIDPipe) ref: string,
    @Body() b: any,
    @Req() req: TeamRequest,
  ) {
    only(b, [
      "phase",
      "title",
      "detail",
      "nextStep",
      "approval",
      "cycle",
      "product",
    ]);
    if (!Number.isInteger(b.phase) || b.phase < 1 || b.phase > 6) invalid();
    const stage = stages[[0, 1, 2, 2, 3, 4][b.phase - 1]];
    if (
      b.approval !== undefined &&
      !["pendiente", "aprobado", "cambios solicitados"].includes(b.approval)
    )
      invalid();
    if (b.cycle !== undefined && (b.phase !== 4 || !Number.isInteger(b.cycle)))
      invalid();
    const data = {
      stage,
      title: text(b.title),
      detail: text(b.detail, 5000),
      nextStep: text(b.nextStep, 500),
      actor: "Develsoft",
      approval: b.approval,
      product: b.product,
      cycle: b.phase === 4 ? (b.cycle ?? 1) : undefined,
    };
    return this.append(ref, req, true, data, b.phase);
  }
  private async append(
    ref: string,
    req: TeamRequest,
    visible: boolean,
    data: { product?: number; cycle?: number; [key: string]: unknown },
    phase?: number,
  ) {
    return tx(async (c) => {
      const {
        rows: [order],
      } = await c.query(
        "SELECT terms,discovery FROM orders WHERE ref=$1 FOR UPDATE",
        [ref],
      );
      if (!order) throw new NotFoundException();
      if (
        visible &&
        order.discovery &&
        (order.discovery.state !== "started" || phase === 1)
      )
        invalid();
      // Ecommerce comparte una sola etapa pública para las fases internas 3 y 4.
      if (order.terms.id === "ecommerce" && phase === 4) {
        if (data.cycle !== 1) invalid();
        delete data.cycle;
      }
      const { product, cycle } = data;
      if (
        product !== undefined &&
        (!Number.isInteger(product) ||
          product < 1 ||
          product > order.terms.productos)
      )
        invalid();
      const maxCycles =
        order.terms.id === "ultra" ? 4 : order.terms.id === "max" ? 2 : 1;
      if (
        cycle !== undefined &&
        (!Number.isInteger(cycle) || cycle < 1 || cycle > maxCycles)
      )
        invalid();
      await audit(c, visible ? "project.published" : "project.note_added", {
        ref,
        details: { phase, visible },
      });
      await c.query("UPDATE orders SET updated_at=now() WHERE ref=$1", [ref]);
      return (
        await c.query(
          "INSERT INTO events(ref,visible,author_id,data,team_phase) VALUES($1,$2,$3,$4,$5) RETURNING id,visible,data,created,team_phase AS phase",
          [ref, visible, req.member.id, data, phase],
        )
      ).rows[0];
    });
  }
}
