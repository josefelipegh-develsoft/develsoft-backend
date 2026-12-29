import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ForbiddenException,
} from "@nestjs/common";
import { tx, mail, env, token } from "./db";
import { audit } from "./audit";
import { discoveryEmail } from "./order-emails";
import { stages } from "./stages";

function invalid(): never {
  throw new BadRequestException();
}
function value(s: unknown, max = 3000) {
  if (typeof s !== "string" || !s.trim() || s.length > max || s.includes("\0"))
    invalid();
  return s.trim();
}
function link(raw: unknown, meet = false) {
  const s = value(raw, 2048);
  if (!URL.canParse(s)) invalid();
  const u = new URL(s);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    (meet && u.hostname !== "meet.google.com")
  )
    invalid();
  return u.href;
}
export async function discovery(ref: string, b: any, author?: string) {
  const op = value(b?.action, 30);
  if (!author && !["approve", "changes", "request"].includes(op))
    throw new ForbiddenException();
  if (author && ["approve", "changes", "request"].includes(op))
    throw new ForbiddenException();
  return tx(async (c) => {
    const {
      rows: [o],
    } = await c.query("SELECT * FROM orders WHERE ref=$1 FOR UPDATE", [ref]);
    if (!o) throw new NotFoundException();
    const {
      rows: [p],
    } = await c.query(
      "SELECT phase,assignee FROM team_projects WHERE reference=$1",
      [ref],
    );
    const d = o.discovery ?? { state: "pending", version: 0 };
    if (
      p.phase !== 1 ||
      o.commercial_status === "declined" ||
      d.version !== b.version
    )
      throw new ConflictException();
    function requireState(...states: string[]) {
      if (!states.includes(d.state)) throw new ConflictException();
    }
    let title: string,
      nextStep: string,
      detail = "",
      at = o.meeting_at;
    switch (op) {
      case "schedule": {
        requireState("pending", "scheduled");
        const date = new Date(value(b.at, 40));
        if (!(date.getTime() > Date.now()) || !p.assignee) invalid();
        const zone = value(b.zone, 80);
        try {
          detail =
            date.toLocaleString("es-VE", {
              timeZone: zone,
              dateStyle: "full",
              timeStyle: "short",
            }) +
            " · " +
            zone;
        } catch {
          invalid();
        }
        title =
          d.state === "pending" ? "Reunión programada" : "Reunión reprogramada";
        at = date;
        Object.assign(d, {
          state: "scheduled",
          at,
          zone,
          meet: link(b.meet, true),
          host: p.assignee,
          request: null,
        });
        nextStep = "Asistir a la reunión";
        break;
      }
      case "cancel":
        requireState("scheduled");
        title = "Reunión cancelada";
        nextStep = "Coordinar otra fecha";
        detail =
          new Date(d.at).toLocaleString("es-VE", { timeZone: d.zone }) +
          " · " +
          d.zone;
        at = null;
        Object.assign(d, {
          state: "pending",
          meet: null,
          at: null,
          request: null,
        });
        break;
      case "request":
        requireState("scheduled");
        if (d.request) throw new ConflictException();
        d.request = value(b.message, 500);
        title = "Reprogramación solicitada";
        nextStep = "Esperar confirmación del equipo";
        break;
      case "complete":
        requireState("scheduled");
        d.state = "completed";
        d.request = null;
        d.meet = null;
        title = "Reunión realizada";
        nextStep = "Preparar la propuesta";
        break;
      case "draft":
        requireState("completed", "changes");
        d.draft = {
          proposal: value(b.proposal, 5000),
          url: b.url ? link(b.url) : null,
        };
        d.version++;
        await c.query(
          "UPDATE orders SET discovery=$2,updated_at=now() WHERE ref=$1",
          [ref, d],
        );
        await audit(c, "order.updated", {
          ref,
          details: { fields: ["proposalDraft"] },
        });
        return { version: d.version };
      case "summary":
        requireState("completed");
        d.summary = value(b.summary);
        title = "Resumen disponible";
        nextStep = "Preparar la propuesta";
        break;
      case "send":
        requireState("completed", "changes");
        if (!d.summary) invalid();
        delete d.draft;
        d.proposal = value(b.proposal, 5000);
        d.url = b.url ? link(b.url) : null;
        d.state = "proposal_sent";
        d.feedback = null;
        title = "Propuesta disponible";
        nextStep = "Revisar la propuesta";
        break;
      case "changes":
        requireState("proposal_sent");
        d.feedback = value(b.message, 1000);
        d.state = "changes";
        title = "Ajustes solicitados";
        nextStep = "Preparar una nueva versión";
        break;
      case "approve":
        requireState("proposal_sent");
        d.state = "approved";
        d.approvedAt = new Date();
        title = "Propuesta aprobada";
        nextStep = "Iniciar Cimientos";
        break;
      case "start":
        requireState("approved");
        d.state = "started";
        title = "Comenzamos Cimientos";
        nextStep = "Definir el alcance del proyecto";
        break;
      default:
        invalid();
    }
    d.version++;
    const phase = op === "start" ? 2 : 1;
    const status =
      op === "schedule" && o.commercial_status === "new"
        ? "following"
        : o.commercial_status;
    await c.query(
      "UPDATE orders SET discovery=$2,meeting_at=$3,commercial_status=$4,updated_at=now() WHERE ref=$1",
      [ref, d, at, status],
    );
    const event = {
      stage: stages[phase - 1],
      title,
      detail: detail || title,
      nextStep,
      actor: author ? "Develsoft" : "Cliente",
      version: d.version,
      ...(op === "send" ? { proposal: d.proposal, url: d.url } : {}),
      ...(op === "changes" ? { feedback: d.feedback } : {}),
    };
    await c.query(
      "INSERT INTO events(ref,visible,author_id,data,team_phase) VALUES($1,true,$2,$3,$4)",
      [ref, author ?? null, event, phase],
    );
    if (!author)
      await audit(c, "project.client_response", {
        ref,
        details: { status: op, visible: true },
      });
    if (author)
      await audit(c, "project.published", {
        ref,
        details: { phase, status: op, visible: true },
      });
    if (author && op !== "complete" && b.notify !== false) {
      const href =
        env("PANEL_URL") + "#token=" + (await token(c, [ref], "link"));
      await mail(
        c,
        ref,
        "discovery",
        o.email,
        discoveryEmail(title, detail || nextStep, href, d.meet),
      );
    }
    return { version: d.version };
  });
}
