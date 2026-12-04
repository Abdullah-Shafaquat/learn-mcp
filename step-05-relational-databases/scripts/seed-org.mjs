import { Client } from "@neondatabase/serverless";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import ws from "ws";

function loadDevVars(filePath) {
  return fs.readFile(filePath, "utf8").then((content) => {
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const idx = trimmed.indexOf("=");
      if (idx <= 0) continue;
      const key = trimmed.slice(0, idx).trim();
      let value = trimmed.slice(idx + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = value;
    }
  }).catch(() => {});
}

async function main() {
  const cwd = process.cwd();
  await loadDevVars(path.join(cwd, ".dev.vars"));
  const databaseUrl = process.env.DATABASE_URL;
  const targetOrg = process.argv[2];
  const sourceOrg = process.argv[3] ?? "demo-company";
  if (!databaseUrl) throw new Error("DATABASE_URL is not set.");
  if (!targetOrg) {
    throw new Error(
      "Usage: node scripts/seed-org.mjs <targetOrgId> [sourceOrgId]\n" +
      "Find your org ID after signing up (from D1 auth DB):\n" +
      "  npx wrangler d1 execute learn-mcp-step-05-auth --remote --command \"SELECT id, name, slug FROM organization;\"\n" +
      "Then seed: npm run db:seed:org -- <orgId>"
    );
  }

  const client = new Client({ connectionString: databaseUrl, webSocketConstructor: ws });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM order_items WHERE org_id = $1", [targetOrg]);
    await client.query("DELETE FROM orders WHERE org_id = $1", [targetOrg]);
    await client.query("DELETE FROM products WHERE org_id = $1", [targetOrg]);
    await client.query("DELETE FROM categories WHERE org_id = $1", [targetOrg]);
    await client.query("DELETE FROM customers WHERE org_id = $1", [targetOrg]);

    await client.query(
      `INSERT INTO customers (org_id, name, email, city)
       SELECT $1, name, email, city FROM customers WHERE org_id = $2`,
      [targetOrg, sourceOrg],
    );
    await client.query(
      `INSERT INTO categories (org_id, name)
       SELECT $1, name FROM categories WHERE org_id = $2`,
      [targetOrg, sourceOrg],
    );
    await client.query(
      `INSERT INTO products (org_id, category_id, name, catalog_price)
       SELECT $1, tc.category_id, sp.name, sp.catalog_price
       FROM products sp
       JOIN categories sc ON sc.org_id = sp.org_id AND sc.category_id = sp.category_id
       JOIN categories tc ON tc.org_id = $1 AND tc.name = sc.name
       WHERE sp.org_id = $2`,
      [targetOrg, sourceOrg],
    );
    await client.query(
      `INSERT INTO orders (org_id, order_id, customer_id, order_date)
       SELECT $1, so.order_id, tc.customer_id, so.order_date
       FROM orders so
       JOIN customers sc ON sc.org_id = so.org_id AND sc.customer_id = so.customer_id
       JOIN customers tc ON tc.org_id = $1 AND tc.email = sc.email
       WHERE so.org_id = $2`,
      [targetOrg, sourceOrg],
    );
    await client.query(
      `INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       SELECT $1, soi.order_id, soi.line_no, tp.product_id, soi.quantity, soi.unit_price
       FROM order_items soi
       JOIN products sp ON sp.org_id = soi.org_id AND sp.product_id = soi.product_id
       JOIN products tp ON tp.org_id = $1 AND tp.name = sp.name
       WHERE soi.org_id = $2`,
      [targetOrg, sourceOrg],
    );
    await client.query("COMMIT");
    console.log(`seeded ${targetOrg} from ${sourceOrg}`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
