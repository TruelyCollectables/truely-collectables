import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";

const repoDir = path.resolve(import.meta.dirname, "..");
const backupRoot =
  process.env.TCOS_WEEKLY_SUPABASE_BACKUP_DIR ||
  "/Volumes/5TB Projects/Projects/Truely Collectables/backups/weekly-supabase";
const keepWeeks = 4;

function readEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  for (const line of fs.readFileSync(filePath, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[m[1]] = val;
  }
  return out;
}

const envLocal = readEnvFile(path.join(repoDir, ".env.local"));
const SB_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || envLocal.NEXT_PUBLIC_SUPABASE_URL;
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || envLocal.SUPABASE_SERVICE_ROLE_KEY;
const DB_URL = process.env.DATABASE_URL || envLocal.DATABASE_URL || "";

const CORE_TABLES = [
  "stores",
  "store_settings",
  "store_promotions",
  "store_promotion_redemptions",
  "store_sales_campaigns",
  "account_profiles",
  "account_store_memberships",
  "products",
  "inventory_items",
  "inventory_images",
  "inventory_attributes",
  "inventory_history",
  "orders",
  "order_items",
  "order_inventory_consumptions",
  "order_shipping_labels",
  "collectible_assets",
  "collectible_sales",
  "seller_marketplace_connections",
  "seller_marketplace_connection_tokens",
  "seller_marketplace_orders",
  "seller_marketplace_order_items",
  "seller_payout_accounts",
  "seller_payout_ledger_entries",
  "stripe_reconciliation_runs",
  "ebay_tokens",
  "ebay_sync_state",
  "ebay_inbound_sale_guards",
];

async function exportTable(table, outDir) {
  const all = [];
  let offset = 0;
  while (true) {
    const res = await fetch(`${SB_URL}/rest/v1/${table}?select=*&limit=1000&offset=${offset}`, {
      headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
    });
    if (!res.ok) {
      return { table, ok: false, status: res.status, rows: 0 };
    }
    const batch = await res.json();
    if (!Array.isArray(batch) || !batch.length) break;
    all.push(...batch);
    if (batch.length < 1000) break;
    offset += 1000;
  }
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(all)));
  fs.writeFileSync(path.join(outDir, `${table}.json.gz`), gz);
  return { table, ok: true, rows: all.length, bytes: gz.length };
}

async function main() {
  if (!SB_URL || !SB_KEY) throw new Error("Missing Supabase URL or service role key.");
  const stamp = new Date().toISOString().slice(0, 10);
  const outDir = path.join(backupRoot, stamp);
  fs.mkdirSync(outDir, { recursive: true });

  const results = [];
  for (const t of CORE_TABLES) {
    results.push(await exportTable(t, outDir));
  }

  // Export Auth users
  const authRes = await fetch(`${SB_URL}/auth/v1/admin/users?page=1&per_page=1000`, {
    headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
  });
  if (authRes.ok) {
    const authData = await authRes.json();
    fs.writeFileSync(path.join(outDir, "auth_users.json.gz"), zlib.gzipSync(Buffer.from(JSON.stringify(authData))));
  }

  // Optional full pg_dump if libpq + DATABASE_URL are configured
  const pgDumpBin = "/opt/homebrew/opt/libpq/bin/pg_dump";
  let pgDumpOk = false;
  if (DB_URL && fs.existsSync(pgDumpBin)) {
    const dumpPath = path.join(outDir, "postgres_full.sql.gz");
    const res = spawnSync(
      "sh",
      ["-c", `"${pgDumpBin}" "$DATABASE_URL" --no-owner --no-acl | gzip > "${dumpPath}"`],
      { env: { ...process.env, DATABASE_URL: DB_URL }, encoding: "utf8" },
    );
    pgDumpOk = res.status === 0;
  }

  fs.writeFileSync(
    path.join(outDir, "manifest.json"),
    JSON.stringify({ createdAt: new Date().toISOString(), pgDumpOk, tables: results }, null, 2),
  );

  // Prune older than keepWeeks
  const dirs = fs
    .readdirSync(backupRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(d.name))
    .map((d) => d.name)
    .sort()
    .reverse();
  for (const old of dirs.slice(keepWeeks)) {
    fs.rmSync(path.join(backupRoot, old), { recursive: true, force: true });
  }

  const totalRows = results.reduce((s, r) => s + (r.rows || 0), 0);
  console.log(`Weekly Supabase backup complete: ${outDir} (${results.filter((r) => r.ok).length}/${results.length} tables, ${totalRows} rows, pg_dump=${pgDumpOk})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
