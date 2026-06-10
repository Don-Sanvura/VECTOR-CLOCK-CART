/**
 * PostgreSQL Database Setup & Migrations
 */

const { Pool } = require('pg');
require('dotenv').config();

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/vectorcart',
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});

const MIGRATIONS = [
  // ── Users / Devices ─────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS users (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username    VARCHAR(100) UNIQUE NOT NULL,
    email       VARCHAR(255) UNIQUE NOT NULL,
    created_at  TIMESTAMPTZ DEFAULT NOW(),
    updated_at  TIMESTAMPTZ DEFAULT NOW()
  )`,

  `CREATE TABLE IF NOT EXISTS devices (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_name VARCHAR(100) NOT NULL,
    device_type VARCHAR(50) DEFAULT 'unknown',
    last_seen   TIMESTAMPTZ DEFAULT NOW(),
    created_at  TIMESTAMPTZ DEFAULT NOW()
  )`,

  // ── Products ─────────────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS products (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name        VARCHAR(255) NOT NULL,
    description TEXT,
    price       NUMERIC(10,2) NOT NULL DEFAULT 0.00,
    image_url   VARCHAR(512),
    category    VARCHAR(100),
    in_stock    BOOLEAN DEFAULT TRUE,
    created_at  TIMESTAMPTZ DEFAULT NOW()
  )`,

  // ── Carts ─────────────────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS carts (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id     UUID REFERENCES devices(id) ON DELETE SET NULL,
    vector_clock  JSONB NOT NULL DEFAULT '{}',
    status        VARCHAR(20) DEFAULT 'active' CHECK (status IN ('active', 'merged', 'abandoned')),
    created_at    TIMESTAMPTZ DEFAULT NOW(),
    updated_at    TIMESTAMPTZ DEFAULT NOW()
  )`,

  `CREATE TABLE IF NOT EXISTS cart_items (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    cart_id       UUID NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
    product_id    UUID NOT NULL REFERENCES products(id),
    quantity      INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 0),
    vector_clock  JSONB NOT NULL DEFAULT '{}',
    deleted       BOOLEAN DEFAULT FALSE,
    deleted_at    TIMESTAMPTZ,
    added_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at    TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE(cart_id, product_id)
  )`,

  // ── Operations Log (for OT replay) ──────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS cart_operations (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    cart_id       UUID NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
    device_id     UUID,
    operation     JSONB NOT NULL,
    vector_clock  JSONB NOT NULL DEFAULT '{}',
    applied_at    TIMESTAMPTZ DEFAULT NOW(),
    sequence_num  BIGSERIAL
  )`,

  // ── Merge History ─────────────────────────────────────────────────────────────
  `CREATE TABLE IF NOT EXISTS merge_history (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users(id),
    cart_a_id       UUID,
    cart_b_id       UUID,
    merged_cart_id  UUID REFERENCES carts(id),
    conflicts       JSONB DEFAULT '[]',
    resolutions     JSONB DEFAULT '[]',
    merged_clock    JSONB DEFAULT '{}',
    merged_at       TIMESTAMPTZ DEFAULT NOW()
  )`,

  // ── Indexes ────────────────────────────────────────────────────────────────────
  `CREATE INDEX IF NOT EXISTS idx_carts_user_id ON carts(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cart_items_cart_id ON cart_items(cart_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cart_items_product_id ON cart_items(product_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cart_operations_cart_id ON cart_operations(cart_id)`,
  `CREATE INDEX IF NOT EXISTS idx_cart_operations_seq ON cart_operations(sequence_num)`,
  `CREATE INDEX IF NOT EXISTS idx_devices_user_id ON devices(user_id)`,

  // ── JSONB index on vector_clock for efficient queries ────────────────────────
  `CREATE INDEX IF NOT EXISTS idx_cart_items_clock ON cart_items USING gin(vector_clock)`,
];

// ── In-Memory Fallback Storage (for DEMO MODE) ──────────────────────────────────
let isDatabaseAvailable = false;
const inMemoryStorage = {
  carts: new Map(),
  items: new Map(),
  products: new Map(),
  operations: new Map(),
};

async function runMigrations() {
  try {
    const client = await pool.connect();
    try {
      console.log('🔄 Running database migrations...');
      for (const sql of MIGRATIONS) {
        await client.query(sql);
      }
      console.log('✅ Migrations complete');
      isDatabaseAvailable = true;
    } finally {
      client.release();
    }
  } catch (err) {
    console.warn('⚠️  PostgreSQL connection failed:', err.message);
    console.warn('   Running in DEMO MODE (no persistence)');
    console.warn('   To enable persistence, ensure PostgreSQL is running on localhost:5432');
    isDatabaseAvailable = false;
  }
}

module.exports = { pool, runMigrations, isDatabaseAvailable: () => isDatabaseAvailable, inMemoryStorage };
