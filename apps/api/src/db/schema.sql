-- EnterpriseFlow schema. Idempotent: applied on every start.
-- Money is NUMERIC(14,2); quantities are NUMERIC(14,3).

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('viewer','staff','manager','admin')),
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_log (
  id         BIGSERIAL PRIMARY KEY,
  actor      TEXT NOT NULL,
  action     TEXT NOT NULL,
  target     TEXT NOT NULL DEFAULT '',
  data       JSONB NOT NULL DEFAULT '{}',
  ip         TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ───────────── Finance: double-entry general ledger ─────────────
CREATE TABLE IF NOT EXISTS accounts (
  id     SERIAL PRIMARY KEY,
  code   TEXT NOT NULL UNIQUE,
  name   TEXT NOT NULL,
  type   TEXT NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense'))
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id          SERIAL PRIMARY KEY,
  entry_date  DATE NOT NULL DEFAULT CURRENT_DATE,
  memo        TEXT NOT NULL,
  source      TEXT NOT NULL DEFAULT 'manual',   -- manual | invoice | payment | bill | payroll | receipt
  source_id   INT,
  created_by  TEXT NOT NULL DEFAULT 'system',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS journal_lines (
  id         SERIAL PRIMARY KEY,
  entry_id   INT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  account_id INT NOT NULL REFERENCES accounts(id),
  debit      NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit     NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  CHECK ((debit = 0) <> (credit = 0))
);
CREATE INDEX IF NOT EXISTS journal_lines_account ON journal_lines(account_id);

CREATE TABLE IF NOT EXISTS customers (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  email      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS invoices (
  id          SERIAL PRIMARY KEY,
  number      TEXT NOT NULL UNIQUE,
  customer_id INT NOT NULL REFERENCES customers(id),
  issue_date  DATE NOT NULL DEFAULT CURRENT_DATE,
  due_date    DATE NOT NULL,
  status      TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','partial','paid','void')),
  total       NUMERIC(14,2) NOT NULL,
  paid        NUMERIC(14,2) NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS invoice_lines (
  id          SERIAL PRIMARY KEY,
  invoice_id  INT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  product_id  INT,
  description TEXT NOT NULL,
  quantity    NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  unit_price  NUMERIC(14,2) NOT NULL CHECK (unit_price >= 0)
);

CREATE TABLE IF NOT EXISTS payments (
  id         SERIAL PRIMARY KEY,
  invoice_id INT NOT NULL REFERENCES invoices(id),
  amount     NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  paid_on    DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ───────────── Inventory & procurement ─────────────
CREATE TABLE IF NOT EXISTS suppliers (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  email      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS warehouses (
  id   SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id            SERIAL PRIMARY KEY,
  sku           TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  unit_cost     NUMERIC(14,2) NOT NULL DEFAULT 0,
  unit_price    NUMERIC(14,2) NOT NULL DEFAULT 0,
  reorder_level NUMERIC(14,3) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS stock_levels (
  product_id   INT NOT NULL REFERENCES products(id),
  warehouse_id INT NOT NULL REFERENCES warehouses(id),
  quantity     NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  PRIMARY KEY (product_id, warehouse_id)
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id           BIGSERIAL PRIMARY KEY,
  product_id   INT NOT NULL REFERENCES products(id),
  warehouse_id INT NOT NULL REFERENCES warehouses(id),
  quantity     NUMERIC(14,3) NOT NULL,          -- positive in, negative out
  reason       TEXT NOT NULL,                   -- receipt | sale | adjustment | transfer
  reference    TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id           SERIAL PRIMARY KEY,
  number       TEXT NOT NULL UNIQUE,
  supplier_id  INT NOT NULL REFERENCES suppliers(id),
  warehouse_id INT NOT NULL REFERENCES warehouses(id),
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','received','cancelled')),
  total        NUMERIC(14,2) NOT NULL DEFAULT 0,
  approved_by  TEXT,
  received_at  TIMESTAMPTZ,
  created_by   TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id         SERIAL PRIMARY KEY,
  po_id      INT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id INT NOT NULL REFERENCES products(id),
  quantity   NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  unit_cost  NUMERIC(14,2) NOT NULL CHECK (unit_cost >= 0)
);

-- ───────────── HR & payroll ─────────────
CREATE TABLE IF NOT EXISTS departments (
  id   SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS employees (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  title         TEXT NOT NULL,
  department_id INT REFERENCES departments(id),
  annual_salary NUMERIC(14,2) NOT NULL CHECK (annual_salary >= 0),
  hired_on      DATE NOT NULL DEFAULT CURRENT_DATE,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','on_leave','terminated'))
);

CREATE TABLE IF NOT EXISTS leave_requests (
  id          SERIAL PRIMARY KEY,
  employee_id INT NOT NULL REFERENCES employees(id),
  kind        TEXT NOT NULL CHECK (kind IN ('vacation','sick','unpaid','other')),
  start_date  DATE NOT NULL,
  end_date    DATE NOT NULL,
  reason      TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);

CREATE TABLE IF NOT EXISTS payroll_runs (
  id         SERIAL PRIMARY KEY,
  period     TEXT NOT NULL UNIQUE,              -- YYYY-MM
  status     TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted')),
  gross      NUMERIC(14,2) NOT NULL DEFAULT 0,
  tax        NUMERIC(14,2) NOT NULL DEFAULT 0,
  net        NUMERIC(14,2) NOT NULL DEFAULT 0,
  posted_at  TIMESTAMPTZ,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payslips (
  id          SERIAL PRIMARY KEY,
  run_id      INT NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  employee_id INT NOT NULL REFERENCES employees(id),
  gross       NUMERIC(14,2) NOT NULL,
  tax         NUMERIC(14,2) NOT NULL,
  net         NUMERIC(14,2) NOT NULL,
  UNIQUE (run_id, employee_id)
);
