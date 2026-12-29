import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ForbiddenException,
} from "@nestjs/common";
import { tx, mail, env, token } from "./db";
import { audit } from "./audit";
import { discoveryEmail } from "./order-emails";
import isUUID from "validator/lib/isUUID";
import { stages } from "./stages";

function invalid(): never {
  throw new BadRequestException();
}
function value(s: unknown, max = 3000) {
  if (typeof s !== "string" || !s.trim() || s.length > max || s.includes("\0"))
    invalid();
  return s.trim();
}
function meetingLink(raw: unknown) {
  const s = value(raw, 2048);
  if (!URL.canParse(s)) invalid();
  const u = new URL(s);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.hostname !== "meet.google.com"
  )
    invalid();
  return u.href;
}
type Editor = { id: string; role: string };
const clientActions = ["confirm", "correct", "request"];
function agreements(b: any, partial: boolean) {
  const field = (input: unknown, limit: number, optional = false) => {
    if ((partial || optional) && (input === undefined || input === ""))
      return "";
    return value(input, limit);
  };
  const result = {
    objective: field(b.objective, 1200),
    products: field(b.products, 1200),
    direction: field(b.direction, 2000),
    materials: field(b.materials, 1200, true),
  };
  if (!Object.values(result).some(Boolean)) invalid();
  return result;
}
export async function discovery(ref: string, b: any, editor?: Editor) {
  const author = editor?.id;
  const op = value(b?.action, 30);
  if (!author && !clientActions.includes(op)) throw new ForbiddenException();
  if (author && clientActions.includes(op)) throw new ForbiddenException();
  if (op === "activate" && editor?.role !== "admin")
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
      at = o.meeting_at,
      assignee = o.assignee;
    switch (op) {
      case "schedule": {
        requireState("pending", "scheduled");
        const date = new Date(value(b.at, 40));
        if (!(date.getTime() > Date.now())) invalid();
        if (b.assigneeId !== undefined) assignee = b.assigneeId;
        if (typeof assignee !== "string" || !isUUID(assignee)) invalid();
        const {
          rows: [host],
        } = await c.query(
          "SELECT name FROM team_members WHERE id=$1 AND active AND role!='viewer' FOR SHARE",
          [assignee],
        );
        if (!host) invalid();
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
          meet: meetingLink(b.meet),
          host: host.name,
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
          host: null,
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
        at = null;
        title = "Reunión realizada";
        nextStep = "Preparar los acuerdos de implementación";
        break;
      case "draft":
        requireState("completed", "corrections");
        d.draft = agreements(b, true);
        d.version++;
        await c.query(
          "UPDATE orders SET discovery=$2,updated_at=now() WHERE ref=$1",
          [ref, d],
        );
        await audit(c, "order.updated", {
          ref,
          details: { fields: ["agreementsDraft"] },
        });
        return { version: d.version };
      case "publish":
        requireState("completed", "corrections");
        d.agreements = agreements(b, false);
        delete d.draft;
        d.revision = (d.revision ?? 0) + 1;
        d.state = "review";
        delete d.feedback;
        title =
          d.revision === 1 ? "Acuerdos disponibles" : "Acuerdos actualizados";
        detail =
          "Revisa el resumen de Descubrimiento en tu portal. Las condiciones de tu orden se mantienen.";
        nextStep = "Confirmar los acuerdos o solicitar correcciones";
        break;
      case "correct":
        requireState("review");
        d.feedback = value(b.message, 1000);
        d.state = "corrections";
        title = "Correcciones solicitadas";
        detail = d.feedback;
        nextStep = "Actualizar los acuerdos";
        break;
      case "confirm":
        requireState("review");
        d.state = "confirmed";
        d.confirmedAt = new Date();
        title = "Acuerdos confirmados";
        detail =
          "Pendiente de activación por Develsoft. Esta confirmación no genera ningún cobro.";
        nextStep = "Verificar el pago y activar el servicio";
        break;
      case "activate":
        requireState("confirmed");
        if (b.paymentVerified !== true || !p.assignee) invalid();
        d.state = "started";
        d.activatedAt = new Date();
        d.host = p.assignee;
        title = "Servicio activado";
        detail =
          "Comenzamos la etapa de Cimientos con los acuerdos confirmados.";
        nextStep = "Definir la narrativa y los lineamientos visuales";
        await audit(c, "project.payment_verified", {
          ref,
          details: { status: "verified", visible: false },
        });
        break;
      default:
        invalid();
    }
    d.version++;
    const phase = op === "activate" ? 2 : 1;
    const status =
      op === "activate"
        ? "accepted"
        : op === "schedule" && o.commercial_status === "new"
          ? "following"
          : o.commercial_status;
    await c.query(
      "UPDATE orders SET discovery=$2,meeting_at=$3,commercial_status=$4,assignee=$5,updated_at=now() WHERE ref=$1",
      [ref, d, at, status, assignee],
    );
    const event = {
      stage: stages[phase - 1],
      title,
      detail: detail || title,
      nextStep,
      actor: author ? "Develsoft" : "Cliente",
      version: d.version,
      revision: d.revision,
      ...(op === "publish" ? { agreements: d.agreements } : {}),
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
        details: {
          phase,
          status: op,
          visible: true,
          assigneeId: op === "schedule" ? assignee : undefined,
        },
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
