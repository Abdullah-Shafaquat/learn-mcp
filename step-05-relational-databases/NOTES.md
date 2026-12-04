# Step 05 Notes

Live MCP URL: https://learn-mcp-step-05.abdullah-shafaquat.workers.dev/mcp

## IDs and environment

- Neon project: `learn-mcp` (`long-shadow-86306605`, `aws-us-east-2`, Postgres 18)
- Neon branches:
  - `main`: `br-young-unit-be7pys1v`
  - `step-05`: `br-soft-night-bec3zfy1` (parent `main`)
  - `step-05-dev`: `br-twilight-mud-bes80dch` (parent `step-05`)
- D1 auth database: `learn-mcp-step-05-auth` (`d1cde4e3-9539-465e-b03d-a7bff938c97e`)
- Worker: `learn-mcp-step-05`, deployed to `https://learn-mcp-step-05.abdullah-shafaquat.workers.dev` (version `c50674ca-2829-4899-9994-15f26bdacbb5`)

## What was built

- Step 04 auth (Better Auth + D1) kept for identity; business data moved from Workers KV to Neon Postgres.
- `DATABASE_URL` is stored as a Worker secret / local `.dev.vars` value and is not committed.
- Read-only MCP tools:
  - `describe_schema`: tables/columns/PKs/FKs for the signed-in company.
  - `answer_business_question`: fixed parameterized business queries, scoped by `identity.orgId`.
  - `compare_designs`: same question against flat staging and normalized 3NF data, reporting anomalies.
  - `list_company_members`: admin-only D1/auth tool.

## 1NF, 2NF, 3NF walkthrough (from `staging.flat_sales`)

### Staging: `staging.flat_sales` (flat spreadsheet)

Each row represents an order line as imported from a spreadsheet. It intentionally contains anomalies:

- **Repeating groups / non-atomic cells (1NF violation):** `product_names`, `category_names`, `unit_prices_at_sale` contain pipe-delimited values when an order has multiple products.
- **Partial dependency on a composite key (2NF violation once split):** after splitting to order lines, order/customer facts like `order_date`, `customer_name`, `customer_email`, `customer_city` depend on `order_id`, not the full line key.
- **Transitive dependencies (3NF violation):** `customer_city` depends on customer/email; `category_name` depends on product; catalog/product facts are repeated across rows.
- **Anomalies demonstrated by migration seed (`org_id='demo-company'`):**
  - Update anomaly: Blue Mart appears with two emails (`blue@mart.test`, `accounts@bluemart.test`); Wireless Mouse appears as both `Electronics` and `Consumer Electronics`.
  - Redundancy: customer and product facts repeat on every row.
  - Delete/insert risk in a flat table: removing the last row for a product/customer can lose that fact; inconsistent values can be inserted.

### 1NF - First Normal Form

**Rule:** Every cell must hold one atomic value; no repeating groups or arrays packed into a column. Each row should be uniquely identifiable.

**Violation in staging:** `product_names`, `category_names`, and `unit_prices_at_sale` packed multiple values per row.

**Migration:** `db/migrations/0002_1nf.sql` creates `staging.flat_sales_1nf` by splitting those pipe-delimited columns into one row per order line (`CROSS JOIN LATERAL generate_series(...)`).

**Result:** `staging.flat_sales_1nf` has atomic columns and primary key `(org_id, order_id, line_no)`. `quantity` remains line-level in this teaching shape; customer/order facts are still repeated across lines of the same order.

### 2NF - Second Normal Form

**Rule:** Must be in 1NF, and every non-key column must depend on the whole primary key, not part of it. This matters for composite keys.

**Violation in 1NF:** key is `(org_id, order_id, line_no)`. Columns `order_date`, `customer_name`, `customer_email`, `customer_city` depend only on `(org_id, order_id)` (part of the key), not on `line_no`.

**Migration:** `db/migrations/0003_2nf.sql` splits data into:
- `staging.orders_2nf` with PK `(org_id, order_id)` for order/customer facts.
- `staging.order_lines_2nf` with PK `(org_id, order_id, line_no)` and FK to `orders_2nf` for line facts (`product_name`, `category_name`, `unit_price_at_sale`, `quantity`).

**Result:** order/customer facts are stored once per order. Product/category facts still repeat across order lines.

### 3NF - Third Normal Form

**Rule:** Must be in 2NF, and non-key columns must not depend on other non-key columns (no transitive dependencies). Each fact belongs in the table it describes.

**Violations in 2NF:**
- `customer_name`, `customer_email`, `customer_city` describe a customer, not just an order.
- `category_name` depends on product, not directly on the order line key.
- `product_name`/catalog facts describe a product.

**Migration:** `db/migrations/0004_3nf.sql` creates normalized tables in `public`:
- `customers(org_id, customer_id, name, email, city)`, PK `(org_id, customer_id)`, UNIQUE `(org_id, email)`.
- `categories(org_id, category_id, name)`, PK `(org_id, category_id)`, UNIQUE `(org_id, name)`.
- `products(org_id, product_id, category_id, name, catalog_price)`, PK `(org_id, product_id)`, FK `(org_id, category_id)` -> `categories`.
- `orders(org_id, order_id, customer_id, order_date)`, PK `(org_id, order_id)`, FK `(org_id, customer_id)` -> `customers`.
- `order_items(org_id, order_id, line_no, product_id, quantity, unit_price)`, PK `(org_id, order_id, line_no)`, FK `(org_id, order_id)` -> `orders`, FK `(org_id, product_id)` -> `products`.

### Intentional copy: `unit_price` on `order_items`

`order_items.unit_price` is kept deliberately even though products have `catalog_price`. This is an intentional snapshot/denormalization: the price charged on a past sale must not change when the catalog price changes. It preserves historical revenue correctness. `products.catalog_price` can evolve independently.

### Multi-tenant composite keys with `org_id`

Every business row is tenant-owned. `org_id` is included in primary keys and matching composite foreign keys, e.g. `orders(org_id, order_id)` referenced by `order_items(org_id, order_id)`, and `products(org_id, product_id)` referenced by `order_items(org_id, product_id)`. This prevents cross-tenant references at the database level and makes tenant scoping explicit in every query (`WHERE org_id = $1` / parameterized tenant filter in tools). MCP tools resolve `org_id` from authenticated identity, never from tool input.

## ER diagram (3NF)

```mermaid
erDiagram
  customers ||--o{ orders : places
  categories ||--o{ products : contains
  orders ||--o{ order_items : has
  products ||--o{ order_items : sold_as

  customers {
    text org_id PK
    bigint customer_id PK
    text name
    text email UK
    text city
  }
  categories {
    text org_id PK
    bigint category_id PK
    text name UK
  }
  products {
    text org_id PK
    bigint product_id PK
    bigint category_id FK
    text name UK
    numeric catalog_price
  }
  orders {
    text org_id PK
    bigint order_id PK
    bigint customer_id FK
    date order_date
  }
  order_items {
    text org_id PK
    bigint order_id PK_FK
    integer line_no PK
    bigint product_id FK
    integer quantity
    numeric unit_price "intentional sale-price snapshot"
  }
```

## Seed data for my signed-in company

After signing up via Claude/ChatGPT and getting your org/company through the auth flow, seed demo sales into your own org so the read-only tools return data.

1. Find your org ID. You can get it from the Better Auth/D1 org record for your signed-in account (e.g. `npx wrangler d1 execute learn-mcp-step-05-auth --remote --command "SELECT id,name,slug FROM organization;"`) or from your app/session flow.
2. Run the seed script from `step-05-relational-databases` with `DATABASE_URL` set in `.dev.vars` or environment:

```bash
npm run db:seed:org -- <your-org-id>
```

Optional source org (defaults to `demo-company`):

```bash
npm run db:seed:org -- <your-org-id> demo-company
```

The script deletes existing sales rows for the target org in Neon, then copies customers/categories/products/orders/order_items from the source org, remapping IDs by natural keys.

## Testing

- `npm run typecheck` passes.
- `npm test` passes (smoke: unauthenticated `POST /mcp` returns 401 with `WWW-Authenticate` resource metadata).
- Live: `GET /.well-known/oauth-protected-resource` returns Step 05 MCP metadata; `POST /mcp` unauth returns 401.
- Manual client checks still needed for submission: Claude + ChatGPT screenshots showing schema explanation and a business question answer.

## Submission follow-up

- Commit `claude.png` and `chatgpt.png` in this step folder.
- Ensure no secrets committed (`.dev.vars` is gitignored; only `.dev.vars.example` committed).
- Tag `step-05-done` and push to fork; submit/update form.
