"use client";
import { createContext, useContext } from "react";

export interface User {
  userId: number; email: string; name: string;
  tenantId: number; companyId: number; companyName: string;
  role: string; roleName: string; permissions: string[];
}
export interface Membership { id: number; name: string; tenant: string; role: string; role_name: string }

export const SessionContext = createContext<{ user: User; companies: Membership[] } | null>(null);
export const useUser = () => useContext(SessionContext)?.user ?? null;
/** True when the signed-in user's role grants the permission. The API enforces the same rule. */
export function useCan(permission: string) {
  return Boolean(useUser()?.permissions.includes(permission));
}
