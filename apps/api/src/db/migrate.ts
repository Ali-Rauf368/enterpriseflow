import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool, tx, q, one } from "./pool.js";
import { PERMISSIONS, SYSTEM_ROLES } from "../lib/permissions.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Applies the idempotent schema and syncs the permission catalog and built-in roles. */
export async function migrate() {
  await pool.query(fs.readFileSync(path.join(here, "schema.sql"), "utf8"));
  await tx(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(724000)");
    for (const [code, [module, description]] of Object.entries(PERMISSIONS))
      await q("INSERT INTO permissions (code, module, description) VALUES ($1,$2,$3) ON CONFLICT (code) DO UPDATE SET module = EXCLUDED.module, description = EXCLUDED.description", [code, module, description], c);
    await q("DELETE FROM permissions WHERE NOT (code = ANY($1))", [Object.keys(PERMISSIONS)], c);
    for (const r of SYSTEM_ROLES) {
      const role = await one("SELECT id FROM roles WHERE tenant_id IS NULL AND key = $1", [r.key], c)
        ?? await one("INSERT INTO roles (tenant_id, key, name, description) VALUES (NULL,$1,$2,$3) RETURNING id", [r.key, r.name, r.description], c);
      await q("UPDATE roles SET name = $2, description = $3 WHERE id = $1", [role.id, r.name, r.description], c);
      // built-in roles always match the catalog exactly
      await q("DELETE FROM role_permissions WHERE role_id = $1", [role.id], c);
      for (const p of r.permissions) await q("INSERT INTO role_permissions (role_id, permission_code) VALUES ($1,$2)", [role.id, p], c);
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await migrate();
  console.log("schema applied");
  await pool.end();
}
