import { db, open, env } from "./db";
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
async function run() {
  for (;;) {
    try {
      await db.query(
        "UPDATE jobs SET status='review' WHERE status='pending' AND first_attempt<now()-interval '23 hours'",
      );
      const job = (
        await db.query(
          "UPDATE jobs SET due=now()+interval '2 minutes', attempts=attempts+1,first_attempt=coalesce(first_attempt,now()) WHERE id=(SELECT id FROM jobs WHERE status='pending' AND due<=now() ORDER BY due FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *",
        )
      ).rows[0];
      if (job) {
        try {
          const message = open(job.payload);
          let provider = "test";
          if (process.env.MAIL_TRANSPORT === "test") {
            if (process.env.TEST_FAIL_KIND === job.kind) throw Error();
            writeFileSync("/tmp/" + job.id + ".json", JSON.stringify(message));
          } else {
            const r = await fetch("https://api.resend.com/emails", {
              method: "POST",
              headers: {
                authorization: "Bearer " + env("RESEND_API_KEY"),
                "content-type": "application/json",
                "Idempotency-Key": job.id,
              },
              body: JSON.stringify(message),
              signal: AbortSignal.timeout(15000),
            });
            if (!r.ok) throw Error();
            provider = ((await r.json()) as { id: string }).id;
          }
          await db.query(
            "UPDATE jobs SET status='sent',provider=$2,payload='' WHERE id=$1",
            [job.id, provider],
          );
        } catch {
          await db.query(
            "UPDATE jobs SET due=now()+make_interval(secs=>$2) WHERE id=$1",
            [job.id, Math.min(3600, 2 ** Math.min(12, job.attempts))],
          );
        }
      }
      writeFileSync("/tmp/heartbeat", String(Date.now()));
      if (!job) await sleep(1000);
    } catch {
      await sleep(5000);
    }
  }
}
void run();
