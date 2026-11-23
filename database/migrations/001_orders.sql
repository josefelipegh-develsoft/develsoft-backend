CREATE TABLE contexts(id uuid PRIMARY KEY, session text NOT NULL, summary jsonb NOT NULL);
CREATE TABLE orders(ref uuid PRIMARY KEY, key text UNIQUE NOT NULL, fingerprint text NOT NULL, email text NOT NULL, terms jsonb NOT NULL, summary jsonb, created timestamptz NOT NULL DEFAULT now());
CREATE TABLE events(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, ref uuid REFERENCES orders NOT NULL, visible boolean NOT NULL, data jsonb NOT NULL, created timestamptz DEFAULT now());
CREATE TABLE jobs(id uuid PRIMARY KEY, ref uuid REFERENCES orders, kind text NOT NULL, recipient text NOT NULL, payload text NOT NULL, status text DEFAULT 'pending', attempts int DEFAULT 0, due timestamptz DEFAULT now(), first_attempt timestamptz, provider text);
CREATE UNIQUE INDEX confirmation_job ON jobs(ref,kind) WHERE kind IN ('client','team');
CREATE TABLE access(hash text PRIMARY KEY, refs uuid[] NOT NULL, purpose text NOT NULL, expires timestamptz NOT NULL);
CREATE TABLE limits(key text PRIMARY KEY, count int NOT NULL, until_at timestamptz NOT NULL);
