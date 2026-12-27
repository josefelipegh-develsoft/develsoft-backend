import { log, failureCode } from "./logging";
import { db, open, env } from "./db";
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
async function run() {
  for (;;) {
    try {
      const review = await db.query(
        "UPDATE jobs SET status='review' WHERE status='pending' AND first_attempt<now()-interval '23 hours' RETURNING id,request_id,kind,attempts",
      );
      for (const j of review.rows)
        log("warn", "mail.review", {
          jobId: j.id,
          kind: j.kind,
          requestId: j.request_id,
          attempt: j.attempts,
        });
      const job = (
        await db.query(
          "UPDATE jobs SET due=now()+interval '2 minutes', attempts=attempts+1,first_attempt=coalesce(first_attempt,now()) WHERE id=(SELECT id FROM jobs WHERE status='pending' AND due<=now() ORDER BY due FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *",
        )
      ).rows[0];
      if (job) {
        const fields = {
          jobId: job.id,
          kind: job.kind,
          requestId: job.request_id,
          attempt: job.attempts,
        };
        const start = performance.now();
        let step = "decrypt",
          httpStatus: number | undefined;
        log("info", "mail.attempt", fields);
        try {
          if (job.kind === "team-invite") {
            step = "invitation";
            const current = await db.query(
              "SELECT 1 FROM team_invitations WHERE job_id=$1 AND token_hash IS NOT NULL AND expires>now()",
              [job.id],
            );
            if (!current.rowCount) {
              await db.query(
                "UPDATE jobs SET status='cancelled',payload='' WHERE id=$1",
                [job.id],
              );
              log("info", "mail.cancelled", fields);
              continue;
            }
          }
          const message = open(job.payload);
          let provider = "test";
          step = "test";
          if (process.env.MAIL_TRANSPORT === "test") {
            if (process.env.TEST_FAIL_KIND === job.kind) throw Error();
            writeFileSync("/tmp/" + job.id + ".json", JSON.stringify(message));
          } else {
            step = "resend";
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
            httpStatus = r.status;
            if (!r.ok) throw Error();
            provider = ((await r.json()) as { id: string }).id;
          }
          step = "save";
          await db.query(
            "UPDATE jobs SET status='sent',provider=$2,payload='' WHERE id=$1 AND status='pending'",
            [job.id, provider],
          );
          log("info", "mail.sent", {
            ...fields,
            httpStatus,
            durationMs: Math.round(performance.now() - start),
          });
        } catch (error) {
          const retrySeconds = Math.min(3600, 2 ** Math.min(12, job.attempts));
          log("warn", "mail.retry", {
            ...fields,
            step,
            httpStatus,
            retrySeconds,
            failure: failureCode(error),
          });
          await db.query(
            "UPDATE jobs SET due=now()+make_interval(secs=>$2) WHERE id=$1",
            [job.id, retrySeconds],
          );
        }
      }
      writeFileSync("/tmp/heartbeat", String(Date.now()));
      if (!job) await sleep(1000);
    } catch (error) {
      log("error", "worker.failed", { failure: failureCode(error) });
      await sleep(5000);
    }
  }
}
void run();
