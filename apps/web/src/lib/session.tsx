"use client";
import { createContext, useContext } from "react";

export type Role = "viewer" | "staff" | "manager" | "admin";
export interface User { id: number; email: string; name: string; role: Role }
const RANK: Record<Role, number> = { viewer: 0, staff: 1, manager: 2, admin: 3 };

export const SessionContext = createContext<User | null>(null);
export const useUser = () => useContext(SessionContext);
/** True when the signed-in user has at least this role. The API enforces the same rule. */
export function useCan(role: Role) {
  const u = useUser();
  return Boolean(u && RANK[u.role] >= RANK[role]);
}
