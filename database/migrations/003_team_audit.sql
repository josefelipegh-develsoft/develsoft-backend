ALTER TABLE jobs ADD COLUMN request_id uuid;

-- Independiente del historial que se comparte con los clientes.
CREATE TABLE team_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created timestamptz NOT NULL DEFAULT clock_timestamp(),
  request_id uuid NOT NULL,
  actor_id uuid REFERENCES team_members,
  source text NOT NULL CHECK (source IN ('team','anonymous','cli','internal')),
  action text NOT NULL,
  ref uuid REFERENCES orders,
  target_id uuid REFERENCES team_members,
  details jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX team_audit_actor ON team_audit(actor_id,id DESC);
CREATE INDEX team_audit_order ON team_audit(ref,id DESC);
CREATE INDEX team_audit_request ON team_audit(request_id);
CREATE INDEX team_audit_action ON team_audit(action,id DESC);
