# EnterpriseFlow

Multi-tenant ERP and business intelligence platform: identity and access control, CRM, inventory and procurement, finance and accounting, HR and payroll, projects, approval workflows and a live executive dashboard.

Every operation that moves money posts a balanced entry to a double-entry general ledger kept per company. Invoices, payments, expenses, goods receipts, payroll and project billing all post there, so the financial statements and dashboards always agree with operations.

## Run it

```bash
npm run dev          # local PostgreSQL on :55435, API on :4200, web on http://localhost:3200
npm test             # API tests (uses the enterpriseflow_test database)
npm run typecheck
npm run build
npm run db:stop      # stop the project-local PostgreSQL
```

You need Node 20+ and PostgreSQL installed. To use your own database, set `DATABASE_URL` in `apps/api/.env` (see `.env.example`).

On first start, an empty database is filled with demo data. The **Northwind Group** organization has two companies: *Northwind Trading*, a wholesaler with a year of sales, purchasing and payroll, and *Northwind Services*, a consultancy with client projects. A second organization, *Contoso Ltd*, shows that tenants can't see each other's data. Set `DEMO_DATA=off` to start empty, or `JOBS=off` to disable the background worker.

| Demo login (password `enterpriseflow-demo`) | Role |
|---|---|
| `admin@enterpriseflow.dev` | Administrator: everything, including members, roles, workflows, jobs and posting payroll |
| `manager@enterpriseflow.dev` | Manager: approvals, CRM, projects, products, employees, payroll drafts |
| `accountant@enterpriseflow.dev` | Accountant, a custom role: finance, journal entries and expense approvals |
| `staff@enterpriseflow.dev` | Staff: invoices, quotations, purchase orders, receiving, time entries, leave requests |
| `viewer@enterpriseflow.dev` | Viewer: read-only, without salaries |

## Modules

**Identity & access**: users, tenants, companies, memberships, roles, permissions, sessions
- A tenant owns one or more companies. Every business record belongs to a company, and composite foreign keys stop records from referencing another company's data.
- Users can belong to several companies with a different role in each, and switch between them.
- Fine-grained permissions with four built-in roles plus custom roles per tenant, edited in a permission matrix.
- Server-side sessions: list and revoke your own devices; admins can sign members out; changing your password ends your other sessions.

**CRM**: customers, leads, opportunities, sales activities, quotations
- Leads convert into a customer and an opportunity. The pipeline runs through stages with default win probabilities.
- Calls, meetings and notes are logged against customers, leads and opportunities.
- Quotations go draft → sent → accepted → invoiced. Accepting a quotation reserves its stock, and converting it to an invoice consumes the reservation. A scheduled job expires stale quotations.

**Inventory & procurement**: products, warehouses, stock levels, movements, reservations, suppliers, purchase orders
- Stock per warehouse, valued at cost. Available stock = on hand − active reservations, and stock never goes negative.
- Every change is recorded as a stock movement. Stock can be transferred between warehouses.
- Purchase orders go through the approval workflow before they can be received. Receiving adds stock and books the payable.

**Finance & accounting**: invoices, invoice items, payments, expenses, accounts, journal entries, tax rates
- Chart of accounts and a double-entry journal. Unbalanced entries are rejected.
- Invoices with per-line tax rates, partial payments and overdue tracking. A daily job sends overdue reminders.
- Expense claims are approved by workflow, then posted to the right expense account.
- Profit & loss, balance sheet and trial balance, computed from the ledger.

**HR & payroll**: employees, departments, attendance, leave requests, payroll records
- Employee directory and departments. Salaries are visible only to roles allowed to see them.
- Daily attendance grid. Approved leave fills attendance automatically, and overlapping requests are rejected.
- Monthly payroll runs with a payslip record per employee: drafted by a manager, posted by an administrator.

**Projects**: projects, tasks, task dependencies, time entries, budgets
- Task boards with dependencies. Cycles are rejected, and a task can't be finished before the tasks it depends on.
- Time entries (at most 24 hours a day per person), budgets per category, and budget vs. actual tracking.
- Billable time can be invoiced to the client.

**System**: audit logs, notifications, approval workflows and their instances and steps, background jobs
- Configurable multi-step approval workflows for purchase orders, expenses and leave, with amount thresholds. Steps are restricted to a role. Requesters can't approve their own requests, and one person can decide at most one step of a request.
- In-app notifications for approval requests and decisions.
- Every change is written to an audit log in the same transaction as the change itself.
- A PostgreSQL-backed job queue with retries and exponential backoff, recurring schedules, and a jobs console to run or retry jobs.

**Business intelligence**
- KPIs: revenue, profit and margin, cash, receivables and overdue amounts, inventory value, low stock, headcount, payroll, sales pipeline and win rate, active projects, overdue tasks, pending approvals and sales tax owed.
- 12-month revenue, expense and profit trend, receivables aging, top customers and products, and payroll by department.

## Accounting rules

| Event | Debit | Credit |
|---|---|---|
| Invoice issued | Accounts Receivable (total); Cost of Goods Sold (cost) | Revenue (net); Sales Tax Payable (tax); Inventory (cost) |
| Payment received | Cash | Accounts Receivable |
| Expense approved | Expense account | Cash |
| Purchase order received | Inventory | Accounts Payable |
| Payroll posted | Salaries Expense (gross) | Cash (net); Payroll Taxes Payable (tax) |

## Layout

```
apps/api   Fastify + PostgreSQL + zod
  src/services/   ledger, finance, inventory, crm, hr, projects, bi: business rules, each run in one transaction
  src/lib/        auth and permissions, approval workflows, job queue, audit, notifications
  src/routes/     HTTP endpoints and permission checks
  src/db/         schema.sql (idempotent, applied at start), demo data
apps/web   Next.js + Tailwind + Recharts
```
