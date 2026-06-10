/**
 * Vector Clock Shopping Cart — Server Entry Point
 */

require('dotenv').config();
const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const { runMigrations } = require('./db/database');
const cartRoutes = require('./routes/cart.routes');
const CartWebSocketServer = require('./websocket/CartWebSocket');

const app = express();
const server = http.createServer(app);

// ── Middleware ────────────────────────────────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({
  origin: process.env.CORS_ORIGIN || '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));
app.use(express.json({ limit: '10mb' }));
app.use(morgan('combined'));

// Rate limiting
app.use('/api/', rateLimit({
  windowMs: 15 * 60 * 1000, // 15 min
  max: 200,
  message: { error: 'Too many requests, please slow down.' },
}));

// ── Routes ────────────────────────────────────────────────────────────────────
app.use('/api/carts', cartRoutes);

// Health check
app.get('/health', (req, res) => {
  const wss = req.app.get('wss');
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    websocketClients: wss?.clientCount || 0,
    environment: process.env.NODE_ENV || 'development',
  });
});

// API docs (quick reference)
app.get('/api', (req, res) => {
  res.json({
    name: 'Vector Clock Shopping Cart API',
    version: '1.0.0',
    endpoints: {
      'POST /api/carts/session':         'Get or create cart for user+device',
      'GET  /api/carts/user/:userId':    'Get all carts for user',
      'GET  /api/carts/:cartId':         'Get cart with items',
      'PUT  /api/carts/:cartId/items':   'Add/update item (with vector clock)',
      'DELETE /api/carts/:cartId/items/:productId': 'Delete item (tombstone)',
      'POST /api/carts/merge':           'Merge two carts (vector clock resolution)',
      'POST /api/carts/sync':            'Sync offline cart state',
      'GET  /api/carts/:cartId/ops':     'Get operation log (for OT)',
      'GET  /api/carts/products/all':    'List all products',
    },
    websocket: {
      url: 'ws://localhost:PORT/ws',
      subscribe: 'Send { type: "SUBSCRIBE_CART", cartId } or { type: "SUBSCRIBE_USER", userId }',
    },
  });
});

// 404
app.use((req, res) => res.status(404).json({ error: 'Route not found' }));

// Error handler
app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
});

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3001;

async function start() {
  try {
    await runMigrations();
  } catch (err) {
    console.warn('⚠️  Database initialization failed, continuing anyway...');
  }

  // Attach WebSocket server
  const wss = new CartWebSocketServer(server);
  app.set('wss', wss);

  server.listen(PORT, () => {
    console.log(`\n🚀 Vector Cart Server running on port ${PORT}`);
    console.log(`   REST API : http://localhost:${PORT}/api`);
    console.log(`   WebSocket: ws://localhost:${PORT}/ws`);
    console.log(`   Health   : http://localhost:${PORT}/health\n`);
  });
}

start();

module.exports = { app, server };
