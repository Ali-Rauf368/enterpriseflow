# EnterpriseFlow

Enterprise resource planning and business intelligence in one app: finance & accounting, inventory & procurement, HR & payroll, and a live executive dashboard.

Every operation that moves money posts a balanced entry to one double-entry general ledger. Invoices, payments, goods receipts and payroll all post there, so the financial statements and dashboards always agree with operations.

## Run it

```bash
npm run dev          # local PostgreSQL on :55435, API on :4200, web on http://localhost:3200
npm test             # API tests (uses the enterpriseflow_test database)
npm run typecheck
npm run db:stop      # stop the project-local PostgreSQL
```

You need Node 20+ and PostgreSQL installed. To use your own database instead, set `DATABASE_URL` in `apps/api/.env` (see `.env.example`).

On first start, an empty database is filled with a year of demo activity: about 300 invoices, 2 warehouses, 15 employees and monthly payroll. Set `DEMO_DATA=off` to start empty.

| Demo login (password `enterpriseflow-demo`) | Can |
|---|---|
| `viewer@enterpriseflow.dev` | read everything except salaries and payroll |
| `staff@enterpriseflow.dev` | issue invoices, record payments, raise and receive purchase orders, transfer stock, request leave |
| `manager@enterpriseflow.dev` | approve purchase orders and leave, post journal entries, manage products and employees, draft payroll |
| `admin@enterpriseflow.dev` | everything, including posting payroll and managing users |

## Modules

**Finance & accounting**
- Chart of accounts and a double-entry journal. Unbalanced entries are rejected.
- Customers and invoices with product or service lines, partial payments and overdue tracking.
- Profit & loss, balance sheet and trial balance, all computed from the ledger.

**Inventory & procurement**
- Products with stock levels per warehouse, valued at cost. Stock can never go negative.
- Stock movements log and transfers between warehouses.
- Purchase orders go draft → approved → received. **Approval must come from someone other than the creator.** Receiving adds stock and books the payable.

**HR & payroll**
- Employee directory and departments. Salaries are visible to managers and admins only.
- Leave requests with approve/reject.
- Monthly payroll runs: a manager drafts the run, then an admin posts it. Posting books salaries, pays net salaries from cash and records withheld tax as a liability.

**Business intelligence**
- KPIs: revenue (month to date vs. the same days last month), year-to-date profit and margin, cash, receivables and overdue amounts, inventory value, low stock, headcount and payroll.
- 12-month revenue/expense/profit trend, receivables aging, top customers and products by margin, and payroll by department.

## Accounting rules

| Event | Debit | Credit |
|---|---|---|
| Invoice issued | Accounts Receivable (total); Cost of Goods Sold (cost) | Sales Revenue (total); Inventory (cost) |
| Payment received | Cash | Accounts Receivable |
| Purchase order received | Inventory | Accounts Payable |
| Payroll posted | Salaries Expense (gross) | Cash (net); Payroll Taxes Payable (tax) |

## Layout

```
apps/api   Fastify + PostgreSQL + zod
  src/services/   ledger, finance, inventory, hr, bi: the business rules (each runs inside one transaction)
  src/routes/     HTTP endpoints and role checks
  src/db/         schema.sql (idempotent, applied at start), demo data
apps/web   Next.js + Tailwind + Recharts
```
