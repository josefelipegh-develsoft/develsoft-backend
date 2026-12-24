CREATE TABLE team_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL CHECK (email=lower(email)),
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','member','viewer')),
  password_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  reset_hash text UNIQUE,
  reset_until timestamptz
);
CREATE TABLE team_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES team_members ON DELETE CASCADE,
  refresh_hash text UNIQUE NOT NULL,
  expires timestamptz NOT NULL
);
CREATE INDEX team_sessions_member ON team_sessions(member_id);
CREATE INDEX team_sessions_expiry ON team_sessions(expires);

-- El proyecto existe desde el registro de la orden, incluso para datos históricos.
ALTER TABLE orders
  ADD COLUMN client_name text,
  ADD COLUMN assignee uuid REFERENCES team_members,
  ADD COLUMN meeting_at timestamptz,
  ADD COLUMN commercial_status text NOT NULL DEFAULT 'new'
    CHECK (commercial_status IN ('new','following','accepted','declined')),
  ADD COLUMN tasks jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN completed_units integer NOT NULL DEFAULT 0 CHECK (completed_units >= 0),
  ADD COLUMN review_pending boolean NOT NULL DEFAULT false,
  ADD COLUMN updated_at timestamptz;
ALTER TABLE events
  ADD COLUMN author_id uuid REFERENCES team_members,
  ADD COLUMN team_phase smallint CHECK (team_phase BETWEEN 1 AND 6);
CREATE INDEX events_order_history ON events(ref,id DESC);
-- Las órdenes con seguimiento previo no deben entrar como recién recibidas.
UPDATE orders o SET commercial_status='following'
WHERE (SELECT count(*) FROM events WHERE ref=o.ref)>1;

CREATE INDEX orders_meeting ON orders(meeting_at) WHERE meeting_at IS NOT NULL;
CREATE INDEX orders_assignee ON orders(assignee);

CREATE VIEW team_projects AS
SELECT o.ref AS reference, o.email, o.client_name AS "clientName", o.created,
  o.terms AS conditions, o.commercial_status AS status, o.meeting_at AS "meetingAt",
  o.assignee AS "assigneeId", m.name AS assignee, o.review_pending AS "reviewPending",
  o.completed_units AS "completedUnits", e.data AS progress,
  COALESCE(e.team_phase, CASE e.data->>'stage'
    WHEN 'Preparación' THEN 2
    WHEN 'Producción y revisión' THEN CASE WHEN e.data->>'cycle' IS NULL THEN 3 ELSE 4 END
    WHEN 'Lanzamiento' THEN 5 WHEN 'Operación mensual' THEN 6 ELSE 1 END) AS phase,
  greatest(o.created, o.updated_at, e.created) AS "updatedAt"
FROM orders o LEFT JOIN team_members m ON m.id=o.assignee
LEFT JOIN LATERAL (
  SELECT data,created,team_phase FROM events WHERE ref=o.ref AND visible ORDER BY id DESC LIMIT 1
) e ON true;
