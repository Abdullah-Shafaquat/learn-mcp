https://learn-mcp-step-06.abdullah-shafaquat.workers.dev/mcp

## What was built
- Copied Step 05 into `step-06-neon-production` and kept it as the same Stockroom MCP server, now production-hardened for Neon.
- Switched DB access from `@neondatabase/serverless` SQL-over-HTTP to `pg` `Client` through Cloudflare Hyperdrive (`HYPERDRIVE` binding), with `DATABASE_URL` kept as a fallback secret.
- Added a per-request tenant transaction helper: every tool query runs inside `BEGIN` ... `SELECT set_config('app.tenant_id', $1, true)` ... `COMMIT/ROLLBACK`, so PostgreSQL RLS sees the signed-in `orgId` for the whole request.
- Kept Step 05 tools (`describe_schema`, `answer_business_question`, `compare_designs`, `list_company_members`) and added Step 06 tools: `list_orders` (paginated), `get_sales_summary`, and transactional `create_order` (validates tenant-owned customer/products, snapshots catalog price into `order_items.unit_price`, rolls back on any error).

## Neon / Cloudflare resources
- Neon project: `learn-mcp` (`long-shadow-86306605`, aws-us-east-2, org `org-long-shape-02441669`).
- Step 05 source branch (parent): `step-05` `br-soft-night-bec3zfy1`.
- Step 06 production branch: `step-06` `br-small-mode-be34slmg` (parent `step-05`), compute `ep-icy-poetry-be7fqbl9` / pooled `ep-icy-poetry-be7fqbl9-pooler`.
- Step 06 dev branch: `step-06-dev` `br-rapid-salad-ber1rwzw` (parent `step-06`), compute `ep-dry-fire-be8vo8ck` / pooled `ep-dry-fire-be8vo8ck-pooler`.
- Hyperdrive: `learn-mcp-step-06` id `7bc7fbd403544d2393b072ef2268d215` (origin points to step-06 prod direct host, database `neondb`, user `stockroom_app`, caching disabled, connection limit 20).
- D1 (auth, isolated): `learn-mcp-step-06-auth` `8cdb085c-4e05-41fc-a6ec-6c712cf81e8d` (APAC), migration `migrations/0001_better_auth.sql` applied remotely.
- Worker: `learn-mcp-step-06` deployed to `https://learn-mcp-step-06.abdullah-shafaquat.workers.dev` (version `f65cbe36-af66-4a4a-9ca5-b7a53505e057`, 2026-12-07).

## Migrations / least-privilege roles
- Applied `db/migrations/0001-0005` to `step-06-dev` and `step-06` using the direct owner connection (`DATABASE_URL_DIRECT`).
- `0005_rls.sql` enables and forces RLS on all business/staging tables used by tools (`public.customers/categories/products/orders/order_items`, `staging.flat_sales/flat_sales_1nf/orders_2nf/order_lines_2nf`) and revokes TRUNCATE from PUBLIC.
- Policies (all 9 tables): `USING (org_id = current_setting('app.tenant_id', true))` and `WITH CHECK (org_id = current_setting('app.tenant_id', true))`.
- Least-privilege app role: `stockroom_app` (LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOINHERIT, NOBYPASSRLS). Grants: CONNECT on `neondb`; USAGE on `public, staging`; SELECT/INSERT/UPDATE/DELETE on public tables; SELECT on staging tables; USAGE/SELECT on public sequences; TRUNCATE revoked. Role setup: `npm run db:setup-roles` (idempotent; skips ALTER ROLE only when role is already login+NOBYPASSRLS).
- `stockroom_app` password was rotated after appearing in local command output; `.dev.vars`, Hyperdrive, and Worker secrets were updated (values not recorded).

## create_order line_no and tool content fixes
- `order_items.line_no` is NOT NULL and part of the primary key; `create_order` now inserts 1..N in the same statement as `org_id, order_id, product_id, quantity, unit_price`, and the RLS matrix asserts line numbers 1 and 2 plus price snapshots.
- Tool results now put the full serialized JSON payload in `content[0].text` via `JSON.stringify(structuredContent, null, 2)` while still returning `structuredContent`, so clients that read only text see the actual rows instead of a count.

## create_order ID type fix
- Fixed live operator does not exist: bigint = text by casting numeric ID params in SQL (customer_id=::bigint, product_id = ANY(::bigint[]), insert casts for order/customer/product IDs) while keeping tool input schema as strings for MCP/ChatGPT compatibility.
- create_order now generates numeric string order_id (BIGINT-compatible) instead of ORD-... text.
- Added RLS-matrix assertion that string numeric IDs work end-to-end (insert order+item, price snapshot matches catalog price, tenant isolation holds).

## Tool behavior
- `list_orders`: tenant-scoped, paginated (`limit` 1-50 default 10, `offset` default 0), returns order id/date/customer/total and `hasMore`.
- `get_sales_summary`: tenant-scoped totals (revenue, order count, average order value, top product).
- `create_order`: transactional; checks customer/products exist in the same tenant (RLS hides others), snapshots `catalog_price` as `unit_price`, inserts order + items, commits once; any failure rolls back.
- `compare_designs` remains read-only and is tenant-scoped by RLS on staging tables as well.

## Verification
- `npm run typecheck` passed.
- `npm test` passed (Vitest/cloudflare pool): `test/stateless.test.ts` confirms unauthenticated `POST /mcp` returns 401 with protected-resource metadata.
- Live checks: `POST /mcp` (no auth) => 401; `GET /.well-known/oauth-protected-resource/mcp` returns protected-resource metadata pointing to `/mcp` and `/api/auth`.
- RLS/data matrix (`node --test test/rls-matrix.test.mjs`, real Neon dev branch, app role `stockroom_app`, two orgs `matrix-org-a`/`matrix-org-b`): 14/14 passed. Covers all 5 business tables for select isolation, read-by-id isolation, update/delete denial, WITH CHECK cross-org insert denial, unset-`app.tenant_id` fail-closed select+insert; tool-shaped `list_orders`/`get_sales_summary`/`create_order` tenant scoping, cross-tenant ID hiding, price snapshot, and transaction rollback (no partial order).

## Root-cause fix (live 403 permission denied)
- Live symptom: ChatGPT list_orders/get_sales_summary failed with permission denied for table orders / order_items on the deployed Worker.
- Cause: on step-06 prod branch the stockroom_app role existed (NOBYPASSRLS) but table/schema grants were missing (orders/order_items/customers/products/categories SELECT = false; staging USAGE false). RLS/policies were present; tenant context was already set by withTenant (set_config('app.tenant_id',...,true) inside a transaction) on all DB tools.
- Fix: reapplied idempotent grants to both step-06 and step-06-dev (CONNECT/USAGE/SELECT/INSERT/UPDATE/DELETE/sequence/default privileges; TRUNCATE revoked). Added db/migrations/0006_grants.sql for clean replay. Verified grants on both branches and ran tenant-context smoke query on prod. Redeployed Worker 67efac70-acb8-4feb-894a-cfa47d828a21.

## Planted-bug proof (caught, then removed)
- Bug A (missing tenant protection / missing WHERE org_id filter equivalent): temporarily disabled RLS on `orders`; tenant A query saw rows from other orgs (leak detected). Restored ENABLE+FORCE RLS.
- Bug B (policy/insert path missing WITH CHECK enforcement): temporarily recreated `customers` policy with `WITH CHECK (true)`; cross-org insert succeeded (leak detected). Restored tenant WITH CHECK policy.
- Bug C (query executed outside forTenant): query with `app.tenant_id` unset returned 0 rows under forced RLS (fail-closed), showing why tools must set tenant context before queries.
- All planted bugs removed/restored; matrix rerun passed 14/14 and codebase left clean.


