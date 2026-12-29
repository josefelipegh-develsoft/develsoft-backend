import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { context } from "./logging";

export const actions = [
  "auth.login",
  "auth.login_failed",
  "auth.logout",
  "auth.refresh",
  "auth.reset_requested",
  "auth.reset",
  "access.denied",
  "invitation.created",
  "invitation.resent",
  "invitation.revoked",
  "invitation.accepted",
  "member.created",
  "member.disabled",
  "order.created",
  "order.updated",
  "project.note_added",
  "project.published",
  "project.client_response",
  "project.payment_verified",
  "project.internal_event",
] as const;
type Action = (typeof actions)[number];
type AuditOptions = {
  actorId?: string;
  source?: "cli" | "internal";
  ref?: string;
  targetId?: string;
  details?: {
    invitationId?: string;
    fields?: string[];
    phase?: number;
    status?: string;
    role?: string;
    visible?: boolean;
    route?: string;
    method?: string;
    units?: number;
    review?: boolean;
    assigneeId?: string | null;
  };
};
// Usar la conexión de la operación para que cambio y registro sean atómicos.
export async function audit(
  c: PoolClient | Pool,
  action: Action,
  options: AuditOptions = {},
) {
  const state = context();
  const actor = options.actorId ?? state?.memberId;
  await c.query(
    `INSERT INTO team_audit(request_id,actor_id,source,action,ref,target_id,details)
 VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [
      state?.requestId ?? randomUUID(),
      actor,
      options.source ?? (actor ? "team" : "anonymous"),
      action,
      options.ref,
      options.targetId,
      options.details ?? {},
    ],
  );
}
