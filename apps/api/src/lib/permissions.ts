/**
 * Permission catalog and the built-in roles. Synced into the database on start;
 * tenants can add their own roles from any combination of these permissions.
 */
export const PERMISSIONS = {
  "bi.read": ["insights", "View dashboards and KPIs"],
  "crm.read": ["crm", "View customers, leads, opportunities and quotations"],
  "crm.write": ["crm", "Create and update leads, opportunities, activities and quotations"],
  "finance.read": ["finance", "View invoices, expenses, ledger and reports"],
  "finance.write": ["finance", "Issue invoices, record payments, submit expenses"],
  "finance.post": ["finance", "Post manual journal entries"],
  "finance.settings": ["finance", "Manage tax rates"],
  "inventory.read": ["inventory", "View products, stock and purchase orders"],
  "inventory.write": ["inventory", "Raise and receive purchase orders, transfer stock"],
  "inventory.manage": ["inventory", "Manage products, warehouses and suppliers"],
  "hr.read": ["hr", "View the employee directory, attendance and leave"],
  "hr.write": ["hr", "Record attendance and request leave"],
  "hr.manage": ["hr", "Add and edit employees and departments"],
  "hr.salary": ["hr", "See salaries"],
  "payroll.manage": ["hr", "Draft payroll runs"],
  "payroll.post": ["hr", "Post payroll runs (pays salaries)"],
  "projects.read": ["projects", "View projects, tasks and time"],
  "projects.write": ["projects", "Update tasks and log time"],
  "projects.manage": ["projects", "Create projects, set budgets and bill time"],
  "approvals.decide": ["system", "Approve or reject requests at steps assigned to their role"],
  "audit.read": ["system", "Read the audit log"],
  "admin.users": ["system", "Invite users and change their roles"],
  "admin.roles": ["system", "Create and edit roles"],
  "admin.workflows": ["system", "Configure approval workflows"],
  "admin.jobs": ["system", "View and run background jobs"],
} as const satisfies Record<string, readonly [string, string]>;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

const READ = ALL_PERMISSIONS.filter((p) => p.endsWith(".read") && p !== "audit.read");
const STAFF: Permission[] = [...READ, "crm.write", "finance.write", "inventory.write", "hr.write", "projects.write"];
const MANAGER: Permission[] = [...STAFF, "finance.post", "inventory.manage", "hr.manage", "hr.salary", "payroll.manage", "projects.manage", "approvals.decide", "audit.read"];

export const SYSTEM_ROLES: { key: string; name: string; description: string; permissions: Permission[] }[] = [
  { key: "viewer", name: "Viewer", description: "Read-only access to every module except salaries", permissions: READ },
  { key: "staff", name: "Staff", description: "Day-to-day work: sales, invoicing, purchasing, time and leave", permissions: STAFF },
  { key: "manager", name: "Manager", description: "Staff plus approvals, payroll drafts, employees and projects", permissions: MANAGER },
  { key: "admin", name: "Administrator", description: "Everything, including users, roles, workflows and posting payroll", permissions: ALL_PERMISSIONS },
];
