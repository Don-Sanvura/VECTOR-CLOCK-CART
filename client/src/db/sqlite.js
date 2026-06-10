/**
 * Client-side SQLite store (using sql.js — runs in browser via WASM)
 *
 * Stores cart state offline. Syncs with server when online.
 *
 * Schema mirrors the server but simpler:
 *   cart_items: productId, quantity, vectorClock (JSON), deleted, updatedAt
 *   pending_ops: operation (JSON), createdAt, synced
 */

let db = null;

const INIT_SQL = `
  CREATE TABLE IF NOT EXISTS cart_items (
    product_id    TEXT PRIMARY KEY,
    name          TEXT,
    price         REAL,
    image_url     TEXT,
    quantity      INTEGER DEFAULT 1,
    vector_clock  TEXT DEFAULT '{}',
    deleted       INTEGER DEFAULT 0,
    updated_at    TEXT DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS pending_ops (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    operation   TEXT NOT NULL,
    created_at  TEXT DEFAULT (datetime('now')),
    synced      INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT
  );
`;

export async function initDB() {
  if (db) return db;

  // sql.js loads WASM — use CDN in browser
  const initSqlJs = (await import('https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.11.0/sql-wasm.js')).default;
  const SQL = await initSqlJs({
    locateFile: () => 'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.11.0/sql-wasm.wasm',
  });

  // Try restoring from localStorage
  const saved = localStorage.getItem('vectorcart-db');
  if (saved) {
    const bytes = Uint8Array.from(atob(saved), (c) => c.charCodeAt(0));
    db = new SQL.Database(bytes);
  } else {
    db = new SQL.Database();
  }

  db.run(INIT_SQL);
  return db;
}

export function saveDB() {
  if (!db) return;
  const data = db.export();
  const base64 = btoa(String.fromCharCode(...data));
  localStorage.setItem('vectorcart-db', base64);
}

// ── Cart Item Operations ───────────────────────────────────────────────────────

export function getItems() {
  if (!db) return [];
  const res = db.exec(
    `SELECT product_id, name, price, image_url, quantity, vector_clock, deleted, updated_at
     FROM cart_items WHERE deleted = 0 ORDER BY updated_at DESC`
  );
  if (!res.length) return [];
  const [{ columns, values }] = res;
  return values.map((row) =>
    Object.fromEntries(columns.map((col, i) => [col, row[i]]))
  );
}

export function getAllItems() {
  if (!db) return [];
  const res = db.exec(
    `SELECT product_id, name, price, image_url, quantity, vector_clock, deleted, updated_at
     FROM cart_items ORDER BY updated_at DESC`
  );
  if (!res.length) return [];
  const [{ columns, values }] = res;
  return values.map((row) =>
    Object.fromEntries(columns.map((col, i) => [col, row[i]]))
  );
}

export function upsertItem(item, deviceId) {
  if (!db) return;

  const existing = db.exec(
    `SELECT vector_clock FROM cart_items WHERE product_id = ?`,
    [item.productId]
  );

  let clock = {};
  if (existing.length && existing[0].values.length) {
    try { clock = JSON.parse(existing[0].values[0][0]); } catch {}
  }
  clock[deviceId] = (clock[deviceId] || 0) + 1;

  db.run(
    `INSERT INTO cart_items (product_id, name, price, image_url, quantity, vector_clock, deleted, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, datetime('now'))
     ON CONFLICT(product_id) DO UPDATE SET
       quantity = ?,
       vector_clock = ?,
       deleted = 0,
       updated_at = datetime('now')`,
    [
      item.productId, item.name, item.price, item.image_url,
      item.quantity, JSON.stringify(clock),
      item.quantity, JSON.stringify(clock),
    ]
  );

  logOp({ type: 'SET_QUANTITY', productId: item.productId, quantity: item.quantity });
  saveDB();
}

export function deleteItem(productId, deviceId) {
  if (!db) return;

  const existing = db.exec(`SELECT vector_clock FROM cart_items WHERE product_id = ?`, [productId]);
  let clock = {};
  if (existing.length && existing[0].values.length) {
    try { clock = JSON.parse(existing[0].values[0][0]); } catch {}
  }
  clock[deviceId] = (clock[deviceId] || 0) + 1;

  db.run(
    `UPDATE cart_items SET deleted = 1, vector_clock = ?, updated_at = datetime('now') WHERE product_id = ?`,
    [JSON.stringify(clock), productId]
  );

  logOp({ type: 'DELETE_ITEM', productId });
  saveDB();
}

// ── Pending Ops (for OT sync) ─────────────────────────────────────────────────

export function logOp(operation) {
  if (!db) return;
  db.run(`INSERT INTO pending_ops (operation) VALUES (?)`, [JSON.stringify(operation)]);
}

export function getPendingOps() {
  if (!db) return [];
  const res = db.exec(`SELECT id, operation FROM pending_ops WHERE synced = 0 ORDER BY id`);
  if (!res.length) return [];
  return res[0].values.map(([id, op]) => ({ id, ...JSON.parse(op) }));
}

export function markOpsSynced(ids) {
  if (!db || !ids.length) return;
  db.run(`UPDATE pending_ops SET synced = 1 WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
  saveDB();
}

// ── Meta ──────────────────────────────────────────────────────────────────────

export function getMeta(key) {
  if (!db) return null;
  const res = db.exec(`SELECT value FROM meta WHERE key = ?`, [key]);
  if (!res.length || !res[0].values.length) return null;
  return res[0].values[0][0];
}

export function setMeta(key, value) {
  if (!db) return;
  db.run(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = ?`, [key, value, value]);
  saveDB();
}

export function clearCart() {
  if (!db) return;
  db.run(`DELETE FROM cart_items`);
  db.run(`DELETE FROM pending_ops`);
  saveDB();
}

export function loadFromServer(serverItems, deviceId) {
  if (!db) return;
  for (const item of serverItems) {
    db.run(
      `INSERT INTO cart_items (product_id, name, price, image_url, quantity, vector_clock, deleted, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(product_id) DO UPDATE SET
         quantity = ?, vector_clock = ?, deleted = ?, updated_at = datetime('now')`,
      [
        item.product_id, item.name, item.price, item.image_url,
        item.quantity, JSON.stringify(item.vector_clock || {}), item.deleted ? 1 : 0,
        item.quantity, JSON.stringify(item.vector_clock || {}), item.deleted ? 1 : 0,
      ]
    );
  }
  saveDB();
}
