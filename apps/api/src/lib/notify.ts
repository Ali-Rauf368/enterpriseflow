import { q, type Db } from "../db/pool.js";

export interface Note { kind: string; title: string; body?: string; link?: string }

export async function notifyUsers(db: Db, companyId: number, userIds: number[], n: Note) {
  for (const id of new Set(userIds)) await q("INSERT INTO notifications (company_id, user_id, kind, title, body, link) VALUES ($1,$2,$3,$4,$5,$6)", [companyId, id, n.kind, n.title, n.body ?? "", n.link ?? null], db);
}

/** Notifies every member of the company holding the given role key (admins always included). */
export async function notifyRole(db: Db, companyId: number, roleKey: string, n: Note, exceptUserId?: number) {
  const users = await q<{ user_id: number }>("SELECT m.user_id FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.company_id = $1 AND (r.key = $2 OR r.key = 'admin')", [companyId, roleKey], db);
  await notifyUsers(db, companyId, users.map((u) => u.user_id).filter((u) => u !== exceptUserId), n);
}
