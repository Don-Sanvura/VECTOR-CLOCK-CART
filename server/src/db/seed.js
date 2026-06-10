/**
 * Seed database with sample products and a demo user
 */

const { pool, runMigrations } = require('./database');

const PRODUCTS = [
  { name: 'Mechanical Keyboard', description: 'Cherry MX Blue switches, RGB backlight', price: 149.99, category: 'Electronics', image_url: 'https://placehold.co/300x200/1a1a2e/e94560?text=Keyboard' },
  { name: 'USB-C Hub', description: '7-in-1 multiport adapter', price: 49.99, category: 'Electronics', image_url: 'https://placehold.co/300x200/16213e/0f3460?text=USB+Hub' },
  { name: 'Desk Lamp', description: 'LED adjustable arm lamp', price: 34.99, category: 'Office', image_url: 'https://placehold.co/300x200/533483/e94560?text=Lamp' },
  { name: 'Wireless Mouse', description: 'Ergonomic, 3-month battery life', price: 39.99, category: 'Electronics', image_url: 'https://placehold.co/300x200/0f3460/e94560?text=Mouse' },
  { name: 'Standing Desk Mat', description: 'Anti-fatigue foam mat', price: 59.99, category: 'Office', image_url: 'https://placehold.co/300x200/1a1a2e/533483?text=Mat' },
  { name: 'Monitor Stand', description: 'Adjustable height bamboo stand', price: 29.99, category: 'Office', image_url: 'https://placehold.co/300x200/16213e/533483?text=Stand' },
  { name: 'Webcam HD', description: '1080p with built-in mic', price: 79.99, category: 'Electronics', image_url: 'https://placehold.co/300x200/e94560/1a1a2e?text=Webcam' },
  { name: 'Cable Management Kit', description: 'Velcro straps and clips bundle', price: 14.99, category: 'Office', image_url: 'https://placehold.co/300x200/533483/16213e?text=Cables' },
];

async function seed() {
  await runMigrations();
  const client = await pool.connect();

  try {
    console.log('🌱 Seeding database...');

    // Demo user
    const userRes = await client.query(
      `INSERT INTO users (username, email) VALUES ($1, $2)
       ON CONFLICT (email) DO UPDATE SET username = EXCLUDED.username
       RETURNING id`,
      ['demo_user', 'demo@vectorcart.dev']
    );
    const userId = userRes.rows[0].id;
    console.log(`👤 Demo user: ${userId}`);

    // Products
    for (const p of PRODUCTS) {
      await client.query(
        `INSERT INTO products (name, description, price, category, image_url)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT DO NOTHING`,
        [p.name, p.description, p.price, p.category, p.image_url]
      );
    }
    console.log(`📦 ${PRODUCTS.length} products seeded`);

    // Demo devices
    const devices = ['Laptop', 'Phone', 'Tablet'];
    for (const name of devices) {
      await client.query(
        `INSERT INTO devices (user_id, device_name, device_type)
         VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [userId, name, name.toLowerCase()]
      );
    }
    console.log('📱 Demo devices seeded');

    console.log('✅ Seeding complete');
  } finally {
    client.release();
    await pool.end();
  }
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
