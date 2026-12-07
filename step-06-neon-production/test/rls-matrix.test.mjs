import fs from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

const { Client } = pg;
function loadDevVars(filePath) {
  const content = fs.readFileSync(filePath, "utf8");
  const env = {};
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    let value = trimmed.slice(idx + 1).trim();
    if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    env[key] = value;
  }
  return env;
}
const env = loadDevVars(new URL("../.dev.vars", import.meta.url));
const connectionString = env.DATABASE_URL;
const adminConnectionString = env.DATABASE_URL_DIRECT;
const ORG_A = "matrix-org-a";
const ORG_B = "matrix-org-b";

async function withClient(url, fn) {
  const client = new Client({ connectionString: url, ssl: { rejectUnauthorized: true } });
  await client.connect();
  try { return await fn(client); } finally { await client.end(); }
}
async function asTenant(client, orgId, fn) {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  try { const r = await fn(client); await client.query("COMMIT"); return r; }
  catch (e) { await client.query("ROLLBACK"); throw e; }
}
async function asUnsetTenant(client, fn) {
  await client.query("BEGIN");
  await client.query("RESET app.tenant_id");
  try { const r = await fn(client); await client.query("COMMIT"); return r; }
  catch (e) { await client.query("ROLLBACK"); throw e; }
}

const ids = { a: {}, b: {} };
async function seed() {
  await withClient(adminConnectionString, async (admin) => {
    for (const org of [ORG_A, ORG_B]) {
      await admin.query("BEGIN");
      await admin.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
      await admin.query("DELETE FROM order_items WHERE org_id=$1", [org]);
      await admin.query("DELETE FROM orders WHERE org_id=$1", [org]);
      await admin.query("DELETE FROM products WHERE org_id=$1", [org]);
      await admin.query("DELETE FROM categories WHERE org_id=$1", [org]);
      await admin.query("DELETE FROM customers WHERE org_id=$1", [org]);
      await admin.query("COMMIT");
    }
    for (const [org, key, price] of [[ORG_A, "a", 10.00], [ORG_B, "b", 20.00]]) {
      await admin.query("BEGIN");
      await admin.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
      const c = (await admin.query("INSERT INTO customers (org_id,name,email,city) VALUES ($1,$2,$3,$4) RETURNING customer_id", [org, `Customer ${key}`, `${key}@example.com`, `City${key}`])).rows[0];
      const cat = (await admin.query("INSERT INTO categories (org_id,name) VALUES ($1,$2) RETURNING category_id", [org, `Category ${key}`])).rows[0];
      const p = (await admin.query("INSERT INTO products (org_id,category_id,name,catalog_price) VALUES ($1,$2,$3,$4) RETURNING product_id", [org, cat.category_id, `Product ${key}`, price])).rows[0];
      const orderId = key === "a" ? 910001 : 910002;
      await admin.query("INSERT INTO orders (org_id,order_id,customer_id,order_date) VALUES ($1,$2,$3,$4::date)", [org, orderId, c.customer_id, "2026-01-01"]);
      await admin.query("INSERT INTO order_items (org_id,order_id,line_no,product_id,quantity,unit_price) VALUES ($1,$2,1,$3,$4,$5)", [org, orderId, p.product_id, 2, price]);
      await admin.query("COMMIT");
      ids[key] = { customerId: c.customer_id, categoryId: cat.category_id, productId: p.product_id, orderId };
    }
  });
}
async function cleanup() {
  await withClient(adminConnectionString, async (admin) => {
    for (const org of [ORG_A, ORG_B]) {
      await admin.query("BEGIN");
      await admin.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
      await admin.query("DELETE FROM order_items WHERE org_id=$1", [org]);
      await admin.query("DELETE FROM orders WHERE org_id=$1", [org]);
      await admin.query("DELETE FROM products WHERE org_id=$1", [org]);
      await admin.query("DELETE FROM categories WHERE org_id=$1", [org]);
      await admin.query("DELETE FROM customers WHERE org_id=$1", [org]);
      await admin.query("COMMIT");
    }
  });
}

test("RLS cross-tenant data matrix", async (t) => {
  await seed();
  const client = new Client({ connectionString, ssl: { rejectUnauthorized: true } });
  await client.connect();
  try {
    const tables = ["customers", "categories", "products", "orders", "order_items"];

    await t.test("tenant A sees only tenant A rows in all business tables", async () => {
      await asTenant(client, ORG_A, async (c) => {
        for (const table of tables) {
          const r = await c.query(`SELECT org_id FROM ${table}`);
          assert.ok(r.rows.length > 0, `${table} should have rows for A`);
          for (const row of r.rows) assert.equal(row.org_id, ORG_A, `${table} leaked another org`);
        }
      });
    });

    await t.test("tenant B sees only tenant B rows in all business tables", async () => {
      await asTenant(client, ORG_B, async (c) => {
        for (const table of tables) {
          const r = await c.query(`SELECT org_id FROM ${table}`);
          assert.ok(r.rows.length > 0, `${table} should have rows for B`);
          for (const row of r.rows) assert.equal(row.org_id, ORG_B, `${table} leaked another org`);
        }
      });
    });

    await t.test("tenant A cannot read tenant B rows by id", async () => {
      await asTenant(client, ORG_A, async (c) => {
        const checks = [
          ["customers", "customer_id", ids.b.customerId],
          ["categories", "category_id", ids.b.categoryId],
          ["products", "product_id", ids.b.productId],
          ["orders", "order_id", ids.b.orderId],
          ["order_items", "product_id", ids.b.productId],
        ];
        for (const [table, col, id] of checks) {
          const r = await c.query(`SELECT * FROM ${table} WHERE ${col}=$1`, [id]);
          assert.equal(r.rows.length, 0, `${table} exposed tenant B row to A`);
        }
      });
    });

    await t.test("tenant A cannot update tenant B rows", async () => {
      await asTenant(client, ORG_A, async (c) => {
        const r = await c.query(`UPDATE customers SET name='hacked' WHERE customer_id=$1`, [ids.b.customerId]);
        assert.equal(r.rowCount, 0);
      });
      await asTenant(client, ORG_B, async (c) => {
        const r = await c.query(`SELECT name FROM customers WHERE customer_id=$1`, [ids.b.customerId]);
        assert.equal(r.rows[0].name, "Customer b");
      });
    });

    await t.test("tenant A cannot delete tenant B rows", async () => {
      await asTenant(client, ORG_A, async (c) => {
        const r = await c.query(`DELETE FROM order_items WHERE order_id=$1`, [ids.b.orderId]);
        assert.equal(r.rowCount, 0);
      });
      await asTenant(client, ORG_B, async (c) => {
        const r = await c.query(`SELECT * FROM order_items WHERE order_id=$1`, [ids.b.orderId]);
        assert.equal(r.rows.length, 1);
      });
    });

    await t.test("tenant A cannot insert row with org_id of tenant B (WITH CHECK)", async () => {
      await assert.rejects(async () => {
        await asTenant(client, ORG_A, async (c) => {
          await c.query(`INSERT INTO customers (org_id,name,email,city) VALUES ($1,$2,$3,$4)`, [ORG_B, "Bad", "bad@example.com", "X"]);
        });
      }, (err) => { assert.match(String(err.message), /row-level security|new row violates/i); return true; });
    });

    await t.test("unset tenant fails closed on select", async () => {
      await asUnsetTenant(client, async (c) => {
        for (const table of tables) {
          const r = await c.query(`SELECT * FROM ${table}`);
          assert.equal(r.rows.length, 0, `${table} should return no rows when tenant unset`);
        }
      });
    });

    await t.test("unset tenant fails closed on insert", async () => {
      await assert.rejects(async () => {
        await asUnsetTenant(client, async (c) => {
          await c.query(`INSERT INTO customers (org_id,name,email,city) VALUES ('nope','N','n@example.com','N')`);
        });
      }, (err) => { assert.match(String(err.message), /row-level security|new row violates/i); return true; });
    });

    await t.test("tool-shaped list_orders is tenant-scoped", async () => {
      await asTenant(client, ORG_A, async (c) => {
        const r = await c.query(`SELECT o.order_id FROM orders o JOIN customers c ON c.org_id=o.org_id AND c.customer_id=o.customer_id JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id GROUP BY o.order_id, o.order_date, c.name ORDER BY o.order_date DESC, o.order_id DESC LIMIT $1 OFFSET $2`, [11, 0]);
        assert.deepEqual(r.rows.map(x=>String(x.order_id)), [String(ids.a.orderId)]);
      });
      await asTenant(client, ORG_B, async (c) => {
        const r = await c.query(`SELECT o.order_id FROM orders o JOIN customers c ON c.org_id=o.org_id AND c.customer_id=o.customer_id JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id GROUP BY o.order_id, o.order_date, c.name ORDER BY o.order_date DESC, o.order_id DESC LIMIT 11 OFFSET 0`);
        assert.deepEqual(r.rows.map(x=>String(x.order_id)), [String(ids.b.orderId)]);
      });
    });

    await t.test("tool-shaped get_sales_summary is tenant-scoped", async () => {
      await asTenant(client, ORG_A, async (c) => {
        const totals = (await c.query(`SELECT COALESCE(sum(order_total),0)::text AS total_revenue, count(*)::int AS order_count FROM (SELECT o.order_id, sum(oi.quantity * oi.unit_price) AS order_total FROM orders o JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id GROUP BY o.order_id) t`)).rows[0];
        assert.equal(totals.order_count, 1);
        assert.equal(Number(totals.total_revenue), 20);
      });
      await asTenant(client, ORG_B, async (c) => {
        const totals = (await c.query(`SELECT COALESCE(sum(order_total),0)::text AS total_revenue, count(*)::int AS order_count FROM (SELECT o.order_id, sum(oi.quantity * oi.unit_price) AS order_total FROM orders o JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id GROUP BY o.order_id) t`)).rows[0];
        assert.equal(totals.order_count, 1);
        assert.equal(Number(totals.total_revenue), 40);
      });
    });

    await t.test("tool-shaped create_order writes only within tenant and snapshots price (string numeric IDs)", async () => {
      await asTenant(client, ORG_A, async (c) => {
        const customerId = String(ids.a.customerId);
        const productId = String(ids.a.productId);
        const products = (await c.query(`SELECT product_id::text AS product_id, catalog_price::text AS catalog_price FROM products WHERE product_id = ANY($1::bigint[])`, [[productId]])).rows;
        assert.equal(products.length, 1);
        const orderId = "920001";
        await c.query(`INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1,$2::bigint,$3::bigint,$4::date)`, [ORG_A, orderId, customerId, "2026-02-01"]);
        const items = [
          { product_id: productId, quantity: 3 },
          { product_id: productId, quantity: 2 },
        ];
        let total = 0;
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          const lineNo = i + 1;
          const unitPrice = products[0].catalog_price;
          await c.query(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,$2::bigint,$3,$4::bigint,$5,$6::numeric)`, [ORG_A, orderId, lineNo, item.product_id, item.quantity, unitPrice]);
          total += Number(unitPrice) * item.quantity;
        }
        const rows = (await c.query(`SELECT o.order_id::text AS order_id, o.customer_id::text AS customer_id, oi.line_no, oi.quantity, oi.unit_price::text AS unit_price, p.catalog_price::text AS catalog_price FROM orders o JOIN order_items oi ON oi.org_id=o.org_id AND oi.order_id=o.order_id JOIN products p ON p.org_id=oi.org_id AND p.product_id=oi.product_id WHERE o.order_id=$1::bigint ORDER BY oi.line_no`, [orderId])).rows;
        assert.deepEqual(rows.map((r) => r.line_no), [1, 2]);
        assert.equal(rows.length, 2);
        assert.equal(rows[0].order_id, orderId);
        assert.equal(rows[0].customer_id, customerId);
        assert.equal(rows[0].quantity, 3);
        assert.equal(rows[1].quantity, 2);
        for (const r of rows) assert.equal(Number(r.unit_price), Number(r.catalog_price));
        assert.equal(total, 50);
      });
      await asTenant(client, ORG_B, async (c) => {
        const r = await c.query(`SELECT * FROM orders WHERE order_id=$1::bigint`, ["920001"]);
        assert.equal(r.rows.length, 0);
      });
    });

    await t.test("create_order cannot use another tenant's customer/product ids (RLS hides them)", async () => {
      await asTenant(client, ORG_A, async (c) => {
        const cust = (await c.query(`SELECT customer_id FROM customers WHERE customer_id=$1`, [ids.b.customerId])).rows[0];
        assert.equal(cust, undefined);
        const prod = (await c.query(`SELECT product_id FROM products WHERE product_id = ANY($1::bigint[])`, [[ids.b.productId]])).rows;
        assert.equal(prod.length, 0);
      });
    });

    await t.test("transaction rollback leaves no partial order", async () => {
      await assert.rejects(async () => {
        await asTenant(client, ORG_A, async (c) => {
          await c.query(`INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1,$2,$3,$4::date)`, [ORG_A, 930001, ids.a.customerId, "2026-03-01"]);
          await c.query(`INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1,$2,1,$3,$4,$5::numeric)`, [ORG_A, 930001, 999999999, 1, 1]);
        });
      });
      await asTenant(client, ORG_A, async (c) => {
        const r = await c.query(`SELECT * FROM orders WHERE order_id=930001`);
        assert.equal(r.rows.length, 0);
      });
    });
  } finally {
    await client.end();
    await cleanup();
  }
});
