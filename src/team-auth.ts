import {
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Header,
  HttpCode,
  HttpException,
  Injectable,
  Ip,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
  BadRequestException,
  ServiceUnavailableException,
  ForbiddenException,
} from "@nestjs/common";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import jwt from "jsonwebtoken";
import isEmail from "validator/lib/isEmail";
import { audit } from "./audit";
import { identify } from "./logging";
import { db, hash, mail, tx } from "./db";

type Member = {
  id: string;
  email: string;
  name: string;
  role: "admin" | "member" | "viewer";
};
export type TeamRequest = {
  headers: { authorization?: string };
  member: Member;
  sessionId: string;
};
const issuer = "develsoft-api",
  audience = "develsoft-team";
const opaque = () => randomBytes(32).toString("base64url");
function secret() {
  const key = process.env.TEAM_JWT_SECRET;
  if (
    !key ||
    Buffer.byteLength(key) < 32 ||
    [
      process.env.AGENT_SECRET,
      process.env.TEAM_SECRET,
      process.env.MAIL_KEY,
    ].includes(key)
  )
    throw new ServiceUnavailableException("Acceso de equipo sin configurar");
  return key;
}
export function normalizeEmail(value: unknown) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!isEmail(email)) throw new BadRequestException("Correo inválido");
  return email;
}
function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, value) => (error ? reject(error) : resolve(value)),
    ),
  );
}
export async function passwordHash(password: unknown) {
  if (
    typeof password !== "string" ||
    password.trim().length < 12 ||
    password.length > 256
  )
    throw new BadRequestException("Usa de 12 a 256 caracteres");
  const salt = opaque();
  return salt + ":" + (await derive(password, salt)).toString("hex");
}
export async function throttle(ip: string, email: string, action: string) {
  for (const [k, max] of [
    ["ip:" + ip, 60],
    ["email:" + email, 8],
  ] as const) {
    const { rows } = await db.query(
      `INSERT INTO limits VALUES($1,1,now()+interval '15 minutes')
 ON CONFLICT(key) DO UPDATE SET count=CASE WHEN limits.until_at<=now() THEN 1 ELSE limits.count+1 END,
 until_at=CASE WHEN limits.until_at<=now() THEN excluded.until_at ELSE limits.until_at END RETURNING count`,
      [hash("team:" + action + ":" + k)],
    );
    if (rows[0].count > max)
      throw new HttpException("Inténtalo más tarde", 429);
  }
}
function issue(member: Member, sessionId: string, refreshToken: string) {
  return {
    member,
    accessToken: jwt.sign({ sid: sessionId }, secret(), {
      algorithm: "HS256",
      issuer,
      audience,
      subject: member.id,
      expiresIn: 900,
    }),
    expiresIn: 900,
    refreshToken,
  };
}
@Injectable()
export class TeamGuard implements CanActivate {
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<TeamRequest>();
    const key = secret();
    let claims;
    try {
      const h = req.headers.authorization;
      if (!h?.startsWith("Bearer ")) throw new UnauthorizedException();
      claims = jwt.verify(h.slice(7), key, {
        algorithms: ["HS256"],
        issuer,
        audience,
        maxAge: 900,
      });
      if (
        typeof claims === "string" ||
        !claims.exp ||
        !claims.sid ||
        !claims.sub
      )
        throw new UnauthorizedException();
    } catch {
      throw new UnauthorizedException();
    }
    const { rows } = await db.query(
      `SELECT m.id,m.email,m.name,m.role FROM team_sessions s JOIN team_members m ON m.id=s.member_id
 WHERE s.id=$1 AND m.id=$2 AND m.active AND s.expires>now()`,
      [claims.sid, claims.sub],
    );
    if (!rows[0]) throw new UnauthorizedException();
    req.member = rows[0];
    identify(req.member.id);
    req.sessionId = claims.sid;
    return true;
  }
}
@Injectable()
export class EditorGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    if (ctx.switchToHttp().getRequest<TeamRequest>().member.role === "viewer")
      throw new ForbiddenException();
    return true;
  }
}
@Controller("team/auth")
export class TeamAuth {
  @Post("login")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async login(@Body() body: any, @Ip() ip: string) {
    secret();
    const email = normalizeEmail(body?.email);
    await throttle(ip, email, "login");
    if (typeof body.password !== "string" || body.password.length > 256)
      throw new UnauthorizedException();
    const {
      rows: [user],
    } = await db.query(
      "SELECT id,password_hash FROM team_members WHERE active AND email=$1",
      [email],
    );
    const [salt, stored] = user?.password_hash.split(":") ?? [
      opaque(),
      "00".repeat(64),
    ];
    const candidate = await derive(body.password, salt);
    if (!timingSafeEqual(candidate, Buffer.from(stored, "hex")) || !user)
      throw new UnauthorizedException();
    return tx(async (c) => {
      const {
        rows: [member],
      } = await c.query(
        "SELECT id,name,email,role FROM team_members WHERE id=$1 AND active AND password_hash=$2 FOR UPDATE",
        [user.id, user.password_hash],
      );
      if (!member) throw new UnauthorizedException();
      await c.query("DELETE FROM team_sessions WHERE expires<=now()");
      const token = opaque();
      const {
        rows: [session],
      } = await c.query(
        "INSERT INTO team_sessions(member_id,refresh_hash,expires) VALUES($1,$2,now()+interval '12 hours') RETURNING id",
        [member.id, hash(token)],
      );
      await audit(c, "auth.login", { actorId: member.id });
      identify(member.id);
      return issue(member, session.id, token);
    });
  }
  @Post("refresh")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async refresh(@Body() body: any) {
    secret();
    if (typeof body?.refreshToken !== "string")
      throw new UnauthorizedException();
    const token = opaque();
    return tx(async (c) => {
      const {
        rows: [row],
      } = await c.query(
        `UPDATE team_sessions s SET refresh_hash=$1 FROM team_members m
 WHERE s.member_id=m.id AND m.active AND s.refresh_hash=$2 AND s.expires>now()
 RETURNING s.id AS sid,m.id,m.email,m.name,m.role`,
        [hash(token), hash(body.refreshToken)],
      );
      if (!row) throw new UnauthorizedException();
      const { sid, ...member } = row;
      await audit(c, "auth.refresh", { actorId: member.id });
      identify(member.id);
      return issue(member, sid, token);
    });
  }
  @Get("me") @UseGuards(TeamGuard) me(@Req() req: TeamRequest) {
    return req.member;
  }
  @Post("logout")
  @UseGuards(TeamGuard)
  @HttpCode(204)
  async logout(@Req() req: TeamRequest) {
    await tx(async (c) => {
      const result = await c.query("DELETE FROM team_sessions WHERE id=$1", [
        req.sessionId,
      ]);
      if (result.rowCount) await audit(c, "auth.logout");
    });
  }

  @Post("forgot-password")
  @HttpCode(202)
  async forgot(@Body() body: any, @Ip() ip: string) {
    secret();
    const email = normalizeEmail(body?.email);
    await throttle(ip, email, "forgot");
    const origin = process.env.TEAM_RESET_URL;
    if (!origin || !/^https:\/\//.test(origin))
      throw new ServiceUnavailableException();
    const token = opaque();
    await tx(async (c) => {
      const r = await c.query(
        "UPDATE team_members SET reset_hash=$1,reset_until=now()+interval '20 minutes' WHERE active AND email=$2 RETURNING id",
        [hash(token), email],
      );
      if (!r.rowCount) return;
      await audit(c, "auth.reset_requested", { targetId: r.rows[0].id });
      const url = new URL(origin);
      url.hash = "token=" + token;
      const text =
        "Restablece tu contraseña de Develsoft en los próximos 20 minutos. Si no lo solicitaste, ignora este mensaje.";
      await mail(c, null, "team-reset", email, {
        subject: "Develsoft · Recuperar acceso",
        text: text + "\n" + url.href,
        html:
          "<p>" +
          text +
          '</p><a href="' +
          url.href.replaceAll("&", "&amp;") +
          '">Restablecer contraseña</a>',
      });
    });
    return { ok: true };
  }
  @Post("reset-password")
  @HttpCode(204)
  async reset(@Body() body: any, @Ip() ip: string) {
    secret();
    if (typeof body?.token !== "string" || body.token.length !== 43)
      throw new BadRequestException();
    const digest = hash(body.token);
    await throttle(ip, digest, "reset");
    const found = await db.query(
      "SELECT 1 FROM team_members WHERE active AND reset_hash=$1 AND reset_until>now()",
      [digest],
    );
    if (!found.rowCount) throw new BadRequestException();
    const password = await passwordHash(body.password);
    await tx(async (c) => {
      const r = await c.query(
        "UPDATE team_members SET password_hash=$1,reset_hash=NULL,reset_until=NULL WHERE active AND reset_hash=$2 AND reset_until>now() RETURNING id",
        [password, digest],
      );
      if (!r.rowCount) throw new BadRequestException();
      await audit(c, "auth.reset", { targetId: r.rows[0].id });
      await c.query("DELETE FROM team_sessions WHERE member_id=$1", [
        r.rows[0].id,
      ]);
    });
  }
}
