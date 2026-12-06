import { one, pool, q, tx, type Db } from "../db/pool.js";

/**
 * Background jobs stored in PostgreSQL. Workers claim due jobs with FOR UPDATE SKIP LOCKED,
 * so several API processes can run side by side. Failures retry with exponential backoff.
 */
export interface Job { id: number; company_id: number | null; kind: string; payload: Record<string, unknown>; attempts: number; max_attempts: number }
type JobFn = (job: Job) => Promise<Record<string, unknown> | void>;

const handlers = new Map<string, JobFn>();
const recurring: { kind: string; everyMinutes: number }[] = [];
export const registerJob = (kind: string, fn: JobFn, opts: { everyMinutes?: number } = {}) => {
  handlers.set(kind, fn);
  if (opts.everyMinutes) recurring.push({ kind, everyMinutes: opts.everyMinutes });
};
export const jobKinds = () => [...handlers.keys()];
export const recurringJobs = () => [...recurring];

export async function enqueue(kind: string, payload: Record<string, unknown> = {}, opts: { companyId?: number | null; runAt?: Date; maxAttempts?: number } = {}, db: Db = pool) {
  if (!handlers.has(kind)) throw new Error(`Unknown job kind: ${kind}`);
  return one<{ id: number }>("INSERT INTO background_jobs (company_id, kind, payload, run_at, max_attempts) VALUES ($1,$2,$3,COALESCE($4, now()),$5) RETURNING id",
    [opts.companyId ?? null, kind, payload, opts.runAt ?? null, opts.maxAttempts ?? 3], db);
}

/** Queues the next run of each recurring job that has none waiting. One process does it at a time. */
export async function scheduleRecurring() {
  await tx(async (c) => {
    if (!(await one("SELECT pg_try_advisory_xact_lock(724001) AS ok", [], c))!.ok) return;
    for (const r of recurring)
      await q(`INSERT INTO background_jobs (kind, run_at)
               SELECT $1::text, COALESCE((SELECT max(finished_at) FROM background_jobs WHERE kind = $1::text) + make_interval(mins => $2), now())
                WHERE NOT EXISTS (SELECT 1 FROM background_jobs WHERE kind = $1::text AND status IN ('queued','running'))`, [r.kind, r.everyMinutes], c);
  });
}

/** Runs up to `limit` due jobs, one at a time. Returns how many ran. */
export async function runDueJobs(limit = 20) {
  // jobs abandoned by a crashed worker go back to the queue
  await q("UPDATE background_jobs SET status = 'queued', locked_at = NULL WHERE status = 'running' AND locked_at < now() - interval '10 minutes'");
  let ran = 0;
  for (; ran < limit; ran++) {
    const job = await one<Job>(`UPDATE background_jobs SET status = 'running', attempts = attempts + 1, locked_at = now()
                                 WHERE id = (SELECT id FROM background_jobs WHERE status = 'queued' AND run_at <= now() ORDER BY run_at, id FOR UPDATE SKIP LOCKED LIMIT 1)
                                 RETURNING id, company_id, kind, payload, attempts, max_attempts`);
    if (!job) break;
    try {
      const fn = handlers.get(job.kind);
      if (!fn) throw new Error(`No handler for ${job.kind}`);
      const result = await fn(job);
      await q("UPDATE background_jobs SET status = 'done', result = $2, last_error = NULL, finished_at = now(), locked_at = NULL WHERE id = $1", [job.id, result ?? {}]);
    } catch (e) {
      const msg = (e as Error).message.slice(0, 2000);
      const retry = job.attempts < job.max_attempts;
      await q(`UPDATE background_jobs SET status = $2, last_error = $3, locked_at = NULL,
                 run_at = CASE WHEN $2 = 'queued' THEN now() + make_interval(secs => 30 * power(2, attempts - 1)) ELSE run_at END,
                 finished_at = CASE WHEN $2 = 'failed' THEN now() END WHERE id = $1`, [job.id, retry ? "queued" : "failed", msg]);
    }
  }
  return ran;
}

let timer: NodeJS.Timeout | null = null;
let busy = false;
export function startJobWorker(intervalMs = 15_000) {
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { await scheduleRecurring(); await runDueJobs(); } catch (e) { console.error("job worker:", (e as Error).message); } finally { busy = false; }
  };
  timer = setInterval(tick, intervalMs);
  tick();
}
export function stopJobWorker() { if (timer) clearInterval(timer); timer = null; }
