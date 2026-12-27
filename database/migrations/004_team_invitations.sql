CREATE TABLE team_invitations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 email text NOT NULL CHECK (email=lower(email)),
 name text NOT NULL,
 role text NOT NULL CHECK (role IN ('admin','member','viewer')),
 invited_by uuid NOT NULL REFERENCES team_members,
 token_hash text UNIQUE,
 job_id uuid UNIQUE NOT NULL REFERENCES jobs,
 created timestamptz NOT NULL DEFAULT now(),
 expires timestamptz NOT NULL DEFAULT now()+interval '24 hours',
 accepted_at timestamptz,
 revoked_at timestamptz,
 CHECK (num_nonnulls(token_hash,accepted_at,revoked_at)=1)
);
CREATE UNIQUE INDEX team_invitation_open ON team_invitations(email) WHERE token_hash IS NOT NULL;
CREATE INDEX team_invitation_recent ON team_invitations(created DESC,id);
