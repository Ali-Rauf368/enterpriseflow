-- EnterpriseFlow schema. Idempotent: applied on every start.
-- Money is NUMERIC(14,2); quantities and hours are NUMERIC(14,3).
--
-- Multi-tenancy: a tenant (customer account) owns companies; each company keeps its own books.
-- Every business row carries company_id, and child rows reference parents through
-- (company_id, id) composite keys, so the database itself refuses cross-company links.

-- ═════════════════════════ IDENTITY ═════════════════════════
CREATE TABLE IF NOT EXISTS tenants (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  slug       TEXT NOT NULL UNIQUE,
  plan       TEXT NOT NULL DEFAULT 'standard',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS companies (
  id         SERIAL PRIMARY KEY,
  tenant_id  INT NOT NULL REFERENCES tenants(id),
  name       TEXT NOT NULL,
  currency   TEXT NOT NULL DEFAULT 'USD',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  disabled_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS permissions (
  code        TEXT PRIMARY KEY,           -- e.g. finance.write
  module      TEXT NOT NULL,
  description TEXT NOT NULL
);

-- tenant_id NULL = built-in role available to every tenant
CREATE TABLE IF NOT EXISTS roles (
  id          SERIAL PRIMARY KEY,
  tenant_id   INT REFERENCES tenants(id),
  key         TEXT NOT NULL,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS roles_key ON roles (COALESCE(tenant_id, 0), key);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id         INT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_code TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_code)
);

CREATE TABLE IF NOT EXISTS memberships (
  id         SERIAL PRIMARY KEY,
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role_id    INT NOT NULL REFERENCES roles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, company_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id   INT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  ip           TEXT,
  user_agent   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id) WHERE revoked_at IS NULL;

-- ═════════════════════════ FINANCE: ledger ═════════════════════════
CREATE TABLE IF NOT EXISTS accounts (
  id         SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id),
  code       TEXT NOT NULL,
  name       TEXT NOT NULL,
  type       TEXT NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense')),
  UNIQUE (company_id, code),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL REFERENCES companies(id),
  entry_date  DATE NOT NULL DEFAULT CURRENT_DATE,
  memo        TEXT NOT NULL,
  source      TEXT NOT NULL DEFAULT 'manual',   -- manual | invoice | payment | receipt | expense | payroll
  source_id   INT,
  created_by  TEXT NOT NULL DEFAULT 'system',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);
CREATE INDEX IF NOT EXISTS journal_entries_date ON journal_entries(company_id, entry_date);

CREATE TABLE IF NOT EXISTS journal_lines (
  id         SERIAL PRIMARY KEY,
  company_id INT NOT NULL,
  entry_id   INT NOT NULL,
  account_id INT NOT NULL,
  debit      NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit     NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  CHECK ((debit = 0) <> (credit = 0)),
  FOREIGN KEY (company_id, entry_id) REFERENCES journal_entries(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, account_id) REFERENCES accounts(company_id, id)
);
CREATE INDEX IF NOT EXISTS journal_lines_account ON journal_lines(account_id);
CREATE INDEX IF NOT EXISTS journal_lines_entry ON journal_lines(entry_id);

CREATE TABLE IF NOT EXISTS tax_rates (
  id         SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id),
  name       TEXT NOT NULL,
  rate       NUMERIC(6,4) NOT NULL CHECK (rate >= 0 AND rate < 1),   -- 0.0800 = 8%
  is_default BOOLEAN NOT NULL DEFAULT false,
  active     BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (company_id, name),
  UNIQUE (company_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS tax_rates_one_default ON tax_rates(company_id) WHERE is_default;

-- ═════════════════════════ CRM ═════════════════════════
CREATE TABLE IF NOT EXISTS customers (
  id         SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id),
  name       TEXT NOT NULL,
  email      TEXT,
  phone      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS leads (
  id           SERIAL PRIMARY KEY,
  company_id   INT NOT NULL REFERENCES companies(id),
  name         TEXT NOT NULL,                  -- contact person
  organization TEXT NOT NULL DEFAULT '',
  email        TEXT,
  source       TEXT NOT NULL DEFAULT 'other' CHECK (source IN ('website','referral','event','outbound','partner','other')),
  status       TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','qualified','disqualified','converted')),
  estimated_value NUMERIC(14,2) NOT NULL DEFAULT 0,
  owner_id     INT REFERENCES users(id),
  customer_id  INT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id)
);

CREATE TABLE IF NOT EXISTS opportunities (
  id             SERIAL PRIMARY KEY,
  company_id     INT NOT NULL REFERENCES companies(id),
  customer_id    INT NOT NULL,
  lead_id        INT,
  name           TEXT NOT NULL,
  stage          TEXT NOT NULL DEFAULT 'prospecting' CHECK (stage IN ('prospecting','qualification','proposal','negotiation','won','lost')),
  amount         NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  probability    NUMERIC(4,3) NOT NULL DEFAULT 0.1 CHECK (probability BETWEEN 0 AND 1),
  expected_close DATE,
  owner_id       INT REFERENCES users(id),
  closed_at      TIMESTAMPTZ,
  lost_reason    TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id),
  FOREIGN KEY (company_id, lead_id) REFERENCES leads(company_id, id)
);

CREATE TABLE IF NOT EXISTS sales_activities (
  id             SERIAL PRIMARY KEY,
  company_id     INT NOT NULL REFERENCES companies(id),
  kind           TEXT NOT NULL CHECK (kind IN ('call','email','meeting','note','task')),
  subject        TEXT NOT NULL,
  notes          TEXT NOT NULL DEFAULT '',
  due_at         TIMESTAMPTZ,
  done_at        TIMESTAMPTZ,
  lead_id        INT,
  opportunity_id INT,
  customer_id    INT,
  owner_id       INT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, lead_id) REFERENCES leads(company_id, id),
  FOREIGN KEY (company_id, opportunity_id) REFERENCES opportunities(company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id)
);

-- ═════════════════════════ INVENTORY ═════════════════════════
CREATE TABLE IF NOT EXISTS suppliers (
  id         SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id),
  name       TEXT NOT NULL,
  email      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS warehouses (
  id         SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id),
  code       TEXT NOT NULL,
  name       TEXT NOT NULL,
  UNIQUE (company_id, code),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS products (
  id            SERIAL PRIMARY KEY,
  company_id    INT NOT NULL REFERENCES companies(id),
  sku           TEXT NOT NULL,
  name          TEXT NOT NULL,
  unit_cost     NUMERIC(14,2) NOT NULL DEFAULT 0,
  unit_price    NUMERIC(14,2) NOT NULL DEFAULT 0,
  reorder_level NUMERIC(14,3) NOT NULL DEFAULT 0,
  UNIQUE (company_id, sku),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS stock_levels (
  company_id   INT NOT NULL,
  product_id   INT NOT NULL,
  warehouse_id INT NOT NULL,
  quantity     NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  PRIMARY KEY (product_id, warehouse_id),
  FOREIGN KEY (company_id, product_id) REFERENCES products(company_id, id),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES warehouses(company_id, id)
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id           BIGSERIAL PRIMARY KEY,
  company_id   INT NOT NULL,
  product_id   INT NOT NULL,
  warehouse_id INT NOT NULL,
  quantity     NUMERIC(14,3) NOT NULL,          -- positive in, negative out
  reason       TEXT NOT NULL,                   -- receipt | sale | adjustment | transfer
  reference    TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, product_id) REFERENCES products(company_id, id),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES warehouses(company_id, id)
);
CREATE INDEX IF NOT EXISTS stock_movements_company ON stock_movements(company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id           SERIAL PRIMARY KEY,
  company_id   INT NOT NULL REFERENCES companies(id),
  number       TEXT NOT NULL,
  supplier_id  INT NOT NULL,
  warehouse_id INT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval','approved','received','rejected','cancelled')),
  total        NUMERIC(14,2) NOT NULL DEFAULT 0,
  received_at  TIMESTAMPTZ,
  created_by   TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, supplier_id) REFERENCES suppliers(company_id, id),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES warehouses(company_id, id)
);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id         SERIAL PRIMARY KEY,
  company_id INT NOT NULL,
  po_id      INT NOT NULL,
  product_id INT NOT NULL,
  quantity   NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  unit_cost  NUMERIC(14,2) NOT NULL CHECK (unit_cost >= 0),
  FOREIGN KEY (company_id, po_id) REFERENCES purchase_orders(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, product_id) REFERENCES products(company_id, id)
);

-- ═════════════════════════ HR ═════════════════════════
CREATE TABLE IF NOT EXISTS departments (
  id         SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id),
  name       TEXT NOT NULL,
  UNIQUE (company_id, name),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS employees (
  id            SERIAL PRIMARY KEY,
  company_id    INT NOT NULL REFERENCES companies(id),
  user_id       INT REFERENCES users(id),        -- set when the employee can sign in
  name          TEXT NOT NULL,
  email         TEXT NOT NULL,
  title         TEXT NOT NULL,
  department_id INT,
  annual_salary NUMERIC(14,2) NOT NULL CHECK (annual_salary >= 0),
  hired_on      DATE NOT NULL DEFAULT CURRENT_DATE,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','on_leave','terminated')),
  UNIQUE (company_id, email),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, department_id) REFERENCES departments(company_id, id)
);

CREATE TABLE IF NOT EXISTS attendance (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL,
  employee_id INT NOT NULL,
  work_date   DATE NOT NULL,
  status      TEXT NOT NULL DEFAULT 'present' CHECK (status IN ('present','remote','absent','half_day','leave')),
  check_in    TIME,
  check_out   TIME,
  hours       NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (hours BETWEEN 0 AND 24),
  UNIQUE (employee_id, work_date),
  FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id),
  CHECK (check_out IS NULL OR check_in IS NULL OR check_out > check_in)
);

CREATE TABLE IF NOT EXISTS leave_requests (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL,
  employee_id INT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('vacation','sick','unpaid','other')),
  start_date  DATE NOT NULL,
  end_date    DATE NOT NULL,
  reason      TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  requested_by TEXT NOT NULL DEFAULT 'system',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id),
  CHECK (end_date >= start_date)
);

CREATE TABLE IF NOT EXISTS payroll_runs (
  id         SERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id),
  period     TEXT NOT NULL,                     -- YYYY-MM
  status     TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted')),
  gross      NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax        NUMERIC(14,2) NOT NULL DEFAULT 0,
  net        NUMERIC(14,2) NOT NULL DEFAULT 0,
  posted_at  TIMESTAMPTZ,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, period),
  UNIQUE (company_id, id)
);

CREATE TABLE IF NOT EXISTS payroll_records (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL,
  run_id      INT NOT NULL,
  employee_id INT NOT NULL,
  gross       NUMERIC(14,2) NOT NULL,
  tax         NUMERIC(14,2) NOT NULL,
  net         NUMERIC(14,2) NOT NULL,
  UNIQUE (run_id, employee_id),
  FOREIGN KEY (company_id, run_id) REFERENCES payroll_runs(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id)
);

-- ═════════════════════════ PROJECTS ═════════════════════════
CREATE TABLE IF NOT EXISTS projects (
  id            SERIAL PRIMARY KEY,
  company_id    INT NOT NULL REFERENCES companies(id),
  code          TEXT NOT NULL,
  name          TEXT NOT NULL,
  customer_id   INT,
  manager_id    INT REFERENCES users(id),
  status        TEXT NOT NULL DEFAULT 'planning' CHECK (status IN ('planning','active','on_hold','completed','cancelled')),
  start_date    DATE,
  end_date      DATE,
  billable_rate NUMERIC(10,2) NOT NULL DEFAULT 0,   -- per hour, charged to the customer
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, code),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id)
);

CREATE TABLE IF NOT EXISTS project_budgets (
  id         SERIAL PRIMARY KEY,
  company_id INT NOT NULL,
  project_id INT NOT NULL,
  category   TEXT NOT NULL CHECK (category IN ('labor','materials','expenses','other')),
  amount     NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
  UNIQUE (project_id, category),
  FOREIGN KEY (company_id, project_id) REFERENCES projects(company_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS tasks (
  id              SERIAL PRIMARY KEY,
  company_id      INT NOT NULL,
  project_id      INT NOT NULL,
  title           TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','in_progress','blocked','done')),
  priority        TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent')),
  assignee_id     INT,                            -- employee
  estimate_hours  NUMERIC(8,2),
  due_date        DATE,
  completed_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES projects(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, assignee_id) REFERENCES employees(company_id, id)
);

CREATE TABLE IF NOT EXISTS task_dependencies (
  company_id INT NOT NULL,
  task_id    INT NOT NULL,
  depends_on INT NOT NULL,
  PRIMARY KEY (task_id, depends_on),
  CHECK (task_id <> depends_on),
  FOREIGN KEY (company_id, task_id) REFERENCES tasks(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, depends_on) REFERENCES tasks(company_id, id) ON DELETE CASCADE
);

-- ═════════════════════════ FINANCE: documents ═════════════════════════
CREATE TABLE IF NOT EXISTS invoices (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL REFERENCES companies(id),
  number      TEXT NOT NULL,
  customer_id INT NOT NULL,
  project_id  INT,
  issue_date  DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date    DATE NOT NULL,
  status      TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','partial','paid','void')),
  subtotal    NUMERIC(14,2) NOT NULL,
  tax         NUMERIC(14,2) NOT NULL DEFAULT 0,
  total       NUMERIC(14,2) NOT NULL,
  paid        NUMERIC(14,2) NOT NULL DEFAULT 0,
  reminded_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES projects(company_id, id)
);
CREATE INDEX IF NOT EXISTS invoices_open ON invoices(company_id, due_date) WHERE status IN ('issued','partial');

CREATE TABLE IF NOT EXISTS invoice_items (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL,
  invoice_id  INT NOT NULL,
  product_id  INT,
  description TEXT NOT NULL,
  quantity    NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  unit_price  NUMERIC(14,2) NOT NULL CHECK (unit_price >= 0),
  tax_rate_id INT,
  tax_rate    NUMERIC(6,4) NOT NULL DEFAULT 0,     -- copied at issue time
  FOREIGN KEY (company_id, invoice_id) REFERENCES invoices(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, product_id) REFERENCES products(company_id, id),
  FOREIGN KEY (company_id, tax_rate_id) REFERENCES tax_rates(company_id, id)
);

CREATE TABLE IF NOT EXISTS payments (
  id         SERIAL PRIMARY KEY,
  company_id INT NOT NULL,
  invoice_id INT NOT NULL,
  amount     NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  paid_on    DATE NOT NULL DEFAULT CURRENT_DATE,
  method     TEXT NOT NULL DEFAULT 'bank_transfer',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, invoice_id) REFERENCES invoices(company_id, id)
);

CREATE TABLE IF NOT EXISTS expenses (
  id            SERIAL PRIMARY KEY,
  company_id    INT NOT NULL REFERENCES companies(id),
  account_code  TEXT NOT NULL,                -- expense account it is booked to
  supplier_id   INT,
  project_id    INT,
  description   TEXT NOT NULL,
  amount        NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  incurred_on   DATE NOT NULL DEFAULT CURRENT_DATE,
  status        TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval','approved','rejected')),
  submitted_by  TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, account_code) REFERENCES accounts(company_id, code),
  FOREIGN KEY (company_id, supplier_id) REFERENCES suppliers(company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES projects(company_id, id)
);

CREATE TABLE IF NOT EXISTS time_entries (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL,
  project_id  INT NOT NULL,
  task_id     INT,
  employee_id INT NOT NULL,
  work_date   DATE NOT NULL,
  hours       NUMERIC(5,2) NOT NULL CHECK (hours > 0 AND hours <= 24),
  billable    BOOLEAN NOT NULL DEFAULT true,
  note        TEXT NOT NULL DEFAULT '',
  invoice_id  INT,                               -- set once billed
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, project_id) REFERENCES projects(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, task_id) REFERENCES tasks(company_id, id) ON DELETE SET NULL (task_id),
  FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id),
  FOREIGN KEY (company_id, invoice_id) REFERENCES invoices(company_id, id)
);
CREATE INDEX IF NOT EXISTS time_entries_project ON time_entries(project_id, work_date);

-- ═════════════════════════ CRM: quotations ═════════════════════════
CREATE TABLE IF NOT EXISTS quotations (
  id             SERIAL PRIMARY KEY,
  company_id     INT NOT NULL REFERENCES companies(id),
  number         TEXT NOT NULL,
  customer_id    INT NOT NULL,
  opportunity_id INT,
  warehouse_id   INT,
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','accepted','rejected','expired','converted')),
  issue_date     DATE NOT NULL DEFAULT CURRENT_DATE,
  valid_until    DATE NOT NULL,
  subtotal       NUMERIC(14,2) NOT NULL,
  tax            NUMERIC(14,2) NOT NULL DEFAULT 0,
  total          NUMERIC(14,2) NOT NULL,
  invoice_id     INT,
  created_by     TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, number),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers(company_id, id),
  FOREIGN KEY (company_id, opportunity_id) REFERENCES opportunities(company_id, id),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES warehouses(company_id, id),
  FOREIGN KEY (company_id, invoice_id) REFERENCES invoices(company_id, id)
);

CREATE TABLE IF NOT EXISTS quotation_items (
  id           SERIAL PRIMARY KEY,
  company_id   INT NOT NULL,
  quotation_id INT NOT NULL,
  product_id   INT,
  description  TEXT NOT NULL,
  quantity     NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  unit_price   NUMERIC(14,2) NOT NULL CHECK (unit_price >= 0),
  tax_rate_id  INT,
  tax_rate     NUMERIC(6,4) NOT NULL DEFAULT 0,
  FOREIGN KEY (company_id, quotation_id) REFERENCES quotations(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (company_id, product_id) REFERENCES products(company_id, id),
  FOREIGN KEY (company_id, tax_rate_id) REFERENCES tax_rates(company_id, id)
);

-- Stock promised to an accepted quotation. Available = on hand − active reservations.
CREATE TABLE IF NOT EXISTS stock_reservations (
  id           SERIAL PRIMARY KEY,
  company_id   INT NOT NULL,
  product_id   INT NOT NULL,
  warehouse_id INT NOT NULL,
  quotation_id INT NOT NULL,
  quantity     NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','consumed','released')),
  expires_at   TIMESTAMPTZ NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, product_id) REFERENCES products(company_id, id),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES warehouses(company_id, id),
  FOREIGN KEY (company_id, quotation_id) REFERENCES quotations(company_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS stock_reservations_active ON stock_reservations(product_id, warehouse_id) WHERE status = 'active';

-- ═════════════════════════ SYSTEM ═════════════════════════
CREATE TABLE IF NOT EXISTS audit_logs (
  id         BIGSERIAL PRIMARY KEY,
  company_id INT REFERENCES companies(id),
  actor      TEXT NOT NULL,
  action     TEXT NOT NULL,
  target     TEXT NOT NULL DEFAULT '',
  data       JSONB NOT NULL DEFAULT '{}',
  ip         TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_company ON audit_logs(company_id, id DESC);

CREATE TABLE IF NOT EXISTS notifications (
  id         BIGSERIAL PRIMARY KEY,
  company_id INT NOT NULL REFERENCES companies(id),
  user_id    INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,                    -- approval.requested | approval.decided | invoice.overdue | ...
  title      TEXT NOT NULL,
  body       TEXT NOT NULL DEFAULT '',
  link       TEXT,
  read_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_unread ON notifications(user_id, company_id, id DESC) WHERE read_at IS NULL;

-- A workflow applies to one kind of document above a minimum amount; the highest matching threshold wins.
CREATE TABLE IF NOT EXISTS approval_workflows (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL REFERENCES companies(id),
  entity_type TEXT NOT NULL CHECK (entity_type IN ('purchase_order','expense','leave_request')),
  name        TEXT NOT NULL,
  min_amount  NUMERIC(14,2) NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

-- Ordered approval steps of a workflow; each names the role that may decide it.
CREATE TABLE IF NOT EXISTS workflow_steps (
  id          SERIAL PRIMARY KEY,
  company_id  INT NOT NULL,
  workflow_id INT NOT NULL,
  step_order  INT NOT NULL CHECK (step_order > 0),
  name        TEXT NOT NULL,
  role_key    TEXT NOT NULL,
  UNIQUE (workflow_id, step_order),
  FOREIGN KEY (company_id, workflow_id) REFERENCES approval_workflows(company_id, id) ON DELETE CASCADE
);

-- One approval in progress for one document.
CREATE TABLE IF NOT EXISTS workflow_instances (
  id           SERIAL PRIMARY KEY,
  company_id   INT NOT NULL REFERENCES companies(id),
  workflow_id  INT,
  entity_type  TEXT NOT NULL,
  entity_id    INT NOT NULL,
  title        TEXT NOT NULL,
  amount       NUMERIC(14,2) NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  current_step INT NOT NULL DEFAULT 1,
  requested_by INT NOT NULL REFERENCES users(id),
  history      JSONB NOT NULL DEFAULT '[]',     -- [{step, name, by, decision, comment, at}]
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  FOREIGN KEY (company_id, workflow_id) REFERENCES approval_workflows(company_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS workflow_instances_one_open ON workflow_instances(entity_type, entity_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS background_jobs (
  id           BIGSERIAL PRIMARY KEY,
  company_id   INT REFERENCES companies(id),    -- NULL = runs across all companies
  kind         TEXT NOT NULL,
  payload      JSONB NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  attempts     INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 3,
  run_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_at    TIMESTAMPTZ,
  result       JSONB,
  last_error   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS background_jobs_due ON background_jobs(run_at) WHERE status = 'queued';
