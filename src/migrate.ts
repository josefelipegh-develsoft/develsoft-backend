import { readdirSync, readFileSync } from "node:fs";
import { db, tx } from "./db";
tx(async (c) => {
  await c.query("SELECT pg_advisory_xact_lock(812417)");
  await c.query("CREATE TABLE IF NOT EXISTS migrations(name text PRIMARY KEY)");
  for (const f of readdirSync("database/migrations")
    .filter((x) => x.endsWith(".sql"))
    .sort()) {
    if ((await c.query("SELECT 1 FROM migrations WHERE name=$1", [f])).rowCount)
      continue;
    await c.query(readFileSync("database/migrations/" + f, "utf8"));
    await c.query("INSERT INTO migrations VALUES($1)", [f]);
  }
}).finally(() => db.end());
