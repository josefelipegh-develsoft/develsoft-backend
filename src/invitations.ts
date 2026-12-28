import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  GoneException,
  HttpCode,
  Ip,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from "@nestjs/common";
import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { audit } from "./audit";
import { db, hash, mail, tx } from "./db";
import { invitationEmail } from "./order-emails";
import {
  normalizeEmail,
  passwordHash,
  TeamGuard,
  TeamRequest,
  throttle,
} from "./team-auth";

type Invite = {
  id: string;
  name: string;
  email: string;
  role: TeamRequest["member"]["role"];
  job_id: string;
};
function admin(req: TeamRequest) {
  if (req.member.role !== "admin") throw new ForbiddenException();
  return req.member;
}
function invalid() {
  return new GoneException("Invitación vencida o no disponible");
}
function digest(raw: unknown) {
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(raw))
    throw invalid();
  return hash(raw);
}
async function queue(
  c: PoolClient,
  person: Omit<Invite, "id" | "job_id">,
  sender: string,
) {
  const base = process.env.TEAM_INVITE_URL;
  if (!base || !URL.canParse(base))
    throw new ServiceUnavailableException("Configura TEAM_INVITE_URL");
  const url = new URL(base);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new ServiceUnavailableException("Revisa TEAM_INVITE_URL");
  const token = randomBytes(32).toString("base64url");
  url.hash = "token=" + token;
  const job = await mail(
    c,
    null,
    "team-invite",
    person.email,
    invitationEmail(person, sender, url.href),
  );
  return [hash(token), job];
}
async function pending(c: PoolClient, id: string) {
  const {
    rows: [invite],
  } = await c.query<Invite>(
    "SELECT id,name,email,role,job_id FROM team_invitations WHERE id=$1 AND token_hash IS NOT NULL FOR UPDATE",
    [id],
  );
  if (!invite) throw invalid();
  return invite;
}
async function cancel(c: PoolClient, job: string) {
  await c.query(
    "UPDATE jobs SET status='cancelled',payload='' WHERE id=$1 AND status IN ('pending','review')",
    [job],
  );
}
async function available(c: PoolClient, email: string) {
  if (
    (await c.query("SELECT 1 FROM team_members WHERE email=$1", [email]))
      .rowCount
  )
    throw new ConflictException("Ya existe una cuenta para ese correo");
}
const fields = `id,name,email,role,invited_by AS "invitedBy",created,expires,'pending' AS status`;

@Controller("team/invitations")
export class Invitations {
  @Get()
  @UseGuards(TeamGuard)
  async list(@Req() req: TeamRequest) {
    admin(req);
    return (
      await db.query(`SELECT i.id,i.name,i.email,i.role,i.created,i.expires,i.invited_by AS "invitedBy",
 CASE WHEN i.expires<=now() THEN 'expired' ELSE 'pending' END AS status,j.status AS "emailStatus"
 FROM team_invitations i JOIN jobs j ON j.id=i.job_id WHERE i.token_hash IS NOT NULL ORDER BY i.created DESC,i.id`)
    ).rows;
  }

  @Post()
  @UseGuards(TeamGuard)
  async create(@Req() req: TeamRequest, @Body() body: any) {
    const sender = admin(req);
    const email = normalizeEmail(body?.email);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const role = body.role;
    if (
      !name ||
      name.length > 120 ||
      /[\x00-\x1f]/.test(name) ||
      !["admin", "member", "viewer"].includes(role)
    )
      throw new BadRequestException();
    return tx(async (c) => {
      await available(c, email);
      const [token, job] = await queue(c, { email, name, role }, sender.name);
      const {
        rows: [invite],
      } = await c.query(
        `INSERT INTO team_invitations(email,name,role,invited_by,token_hash,job_id)
 VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING ${fields}`,
        [email, name, role, sender.id, token, job],
      );
      if (!invite)
        throw new ConflictException(
          "Ya hay una invitación. Puedes reenviarla o revocarla.",
        );
      await audit(c, "invitation.created", {
        details: { invitationId: invite.id, role },
      });
      return invite;
    });
  }

  @Post(":id/resend")
  @HttpCode(200)
  @UseGuards(TeamGuard)
  async resend(
    @Req() req: TeamRequest,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const sender = admin(req);
    return tx(async (c) => {
      const person = await pending(c, id);
      await available(c, person.email);
      await cancel(c, person.job_id);
      const [token, job] = await queue(c, person, sender.name);
      const {
        rows: [updated],
      } = await c.query(
        `UPDATE team_invitations SET invited_by=$2,token_hash=$3,job_id=$4,expires=now()+interval '24 hours' WHERE id=$1 RETURNING ${fields}`,
        [id, sender.id, token, job],
      );
      await audit(c, "invitation.resent", {
        details: { invitationId: id, role: person.role },
      });
      return updated;
    });
  }

  @Post(":id/revoke")
  @HttpCode(204)
  @UseGuards(TeamGuard)
  async revoke(
    @Req() req: TeamRequest,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    admin(req);
    await tx(async (c) => {
      const invite = await pending(c, id);
      await cancel(c, invite.job_id);
      await c.query(
        "UPDATE team_invitations SET token_hash=NULL,revoked_at=now() WHERE id=$1",
        [id],
      );
      await audit(c, "invitation.revoked", {
        details: { invitationId: id, role: invite.role },
      });
    });
  }

  @Post("preview")
  @HttpCode(200)
  async preview(@Body() body: any, @Ip() ip: string) {
    const token = digest(body?.token);
    await throttle(ip, token, "invitation-preview");
    const {
      rows: [info],
    } = await db.query(
      "SELECT name,email,role,expires FROM team_invitations WHERE token_hash=$1 AND expires>now()",
      [token],
    );
    if (!info) throw invalid();
    return info;
  }

  @Post("accept")
  @HttpCode(204)
  async accept(@Body() body: any, @Ip() ip: string) {
    const token = digest(body?.token);
    await throttle(ip, token, "invitation-accept");
    if (
      !(
        await db.query(
          "SELECT 1 FROM team_invitations WHERE token_hash=$1 AND expires>now()",
          [token],
        )
      ).rowCount
    )
      throw invalid();
    const password = await passwordHash(body.password);
    await tx(async (c) => {
      // La actualización condicional consume el enlace una sola vez incluso con solicitudes concurrentes.
      const {
        rows: [invite],
      } = await c.query<Invite>(
        `UPDATE team_invitations SET token_hash=NULL,accepted_at=now()
 WHERE token_hash=$1 AND expires>now() RETURNING id,email,name,role,job_id`,
        [token],
      );
      if (!invite) throw invalid();
      const {
        rows: [member],
      } = await c.query(
        "INSERT INTO team_members(email,name,role,password_hash) VALUES($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING RETURNING id",
        [invite.email, invite.name, invite.role, password],
      );
      if (!member)
        throw new ConflictException("Ya existe una cuenta para ese correo");
      await cancel(c, invite.job_id);
      await audit(c, "invitation.accepted", {
        actorId: member.id,
        targetId: member.id,
        details: { invitationId: invite.id, role: invite.role },
      });
    });
  }
}
