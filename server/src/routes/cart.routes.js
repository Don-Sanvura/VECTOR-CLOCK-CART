/**
 * Cart REST API Routes
 *
 * POST   /api/carts/sync          - Push offline changes and merge
 * GET    /api/carts/:userId        - Get all carts for user
 * GET    /api/carts/:cartId/items  - Get items in a specific cart
 * PUT    /api/carts/:cartId/items  - Add/update item
 * DELETE /api/carts/:cartId/items/:productId - Delete item (tombstone)
 * POST   /api/carts/merge          - Explicitly trigger merge of two carts
 * GET    /api/carts/:cartId/ops    - Get operation log
 */

const express = require('express');
const router = express.Router();
const CartRepository = require('../services/CartRepository');
const CartMergeService = require('../services/CartMergeService');
const { isDatabaseAvailable, inMemoryStorage } = require('../db/database');
const { v4: uuidv4 } = require('uuid');

// ── DEMO MODE: Mock Products ────────────────────────────────────────────────────
const MOCK_PRODUCTS = [
  { id: 'prod-1', name: 'Laptop', price: 999.99, category: 'Electronics', image_url: '💻' },
  { id: 'prod-2', name: 'Phone', price: 699.99, category: 'Electronics', image_url: '📱' },
  { id: 'prod-3', name: 'Headphones', price: 199.99, category: 'Electronics', image_url: '🎧' },
  { id: 'prod-4', name: 'Keyboard', price: 149.99, category: 'Accessories', image_url: '⌨️' },
  { id: 'prod-5', name: 'Mouse', price: 49.99, category: 'Accessories', image_url: '🖱️' },
];

// ── Demo Mode: In-Memory Cart Storage ───────────────────────────────────────────
class DemoCartRepository {
  constructor() {
    this.carts = new Map();
    this.items = new Map();
  }

  async getOrCreateCart(userId, deviceId) {
    const key = `${userId}:${deviceId}`;
    if (!this.carts.has(key)) {
      this.carts.set(key, {
        id: uuidv4(),
        user_id: userId,
        device_id: deviceId,
        vector_clock: {},
        status: 'active',
        created_at: new Date(),
        updated_at: new Date(),
      });
    }
    return this.carts.get(key);
  }

  async getCartWithItems(cartId) {
    const cart = Array.from(this.carts.values()).find(c => c.id === cartId);
    if (!cart) return null;

    const items = Array.from(this.items.values())
      .filter(i => i.cart_id === cartId && !i.deleted)
      .map(i => {
        const product = MOCK_PRODUCTS.find(p => p.id === i.product_id);
        return { ...i, ...product };
      });

    return { ...cart, items };
  }

  async upsertItem(cartId, productId, quantity, deviceId) {
    const key = `${cartId}:${productId}`;
    const item = this.items.get(key) || {
      id: uuidv4(),
      cart_id: cartId,
      product_id: productId,
      vector_clock: {},
      deleted: false,
      added_at: new Date(),
    };

    item.quantity = quantity;
    item.deleted = false;
    item.updated_at = new Date();
    item.vector_clock[deviceId] = (item.vector_clock[deviceId] || 0) + 1;

    this.items.set(key, item);
    return item;
  }

  async deleteItem(cartId, productId, deviceId) {
    const key = `${cartId}:${productId}`;
    const item = this.items.get(key);
    if (item) {
      item.deleted = true;
      item.deleted_at = new Date();
      item.vector_clock[deviceId] = (item.vector_clock[deviceId] || 0) + 1;
    }
    return item;
  }

  async getUserCarts(userId) {
    return Array.from(this.carts.values()).filter(c => c.user_id === userId);
  }

  async mergeCartStates(cartA, cartB, userId) {
    // Simple merge: keep both items, higher quantity wins
    const itemMap = new Map();
    const allItems = [
      ...Array.from(this.items.values()).filter(i => i.cart_id === cartA.id),
      ...Array.from(this.items.values()).filter(i => i.cart_id === cartB.id),
    ];

    for (const item of allItems) {
      const key = item.product_id;
      if (!itemMap.has(key) || item.quantity > (itemMap.get(key)?.quantity || 0)) {
        itemMap.set(key, item);
      }
    }

    return { mergedItems: Array.from(itemMap.values()), conflicts: [] };
  }
}

const demoRepo = new DemoCartRepository();
const getRepository = () => isDatabaseAvailable() ? CartRepository : demoRepo;

// ─── GET all carts for user ────────────────────────────────────────────────────
router.get('/user/:userId', async (req, res) => {
  try {
    const repo = getRepository();
    const carts = await repo.getUserCarts(req.params.userId);
    res.json({ carts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── GET cart with items ───────────────────────────────────────────────────────
router.get('/:cartId', async (req, res) => {
  try {
    const repo = getRepository();
    const cart = await repo.getCartWithItems(req.params.cartId);
    if (!cart) return res.status(404).json({ error: 'Cart not found' });
    res.json({ cart });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── GET or create cart for user+device ───────────────────────────────────────
router.post('/session', async (req, res) => {
  const { userId, deviceId } = req.body;
  if (!userId || !deviceId) {
    return res.status(400).json({ error: 'userId and deviceId required' });
  }
  try {
    const repo = getRepository();
    const cart = await repo.getOrCreateCart(userId, deviceId);
    const full = await repo.getCartWithItems(cart.id);
    res.json({ cart: full });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── ADD / UPDATE item ────────────────────────────────────────────────────────
router.put('/:cartId/items', async (req, res) => {
  const { productId, quantity, deviceId } = req.body;
  if (!productId || quantity === undefined || !deviceId) {
    return res.status(400).json({ error: 'productId, quantity, deviceId required' });
  }
  try {
    const repo = getRepository();
    const item = await repo.upsertItem(
      req.params.cartId,
      productId,
      quantity,
      deviceId
    );
    const cart = await repo.getCartWithItems(req.params.cartId);

    // Broadcast via WebSocket (attached to req.app)
    const wss = req.app.get('wss');
    if (wss) {
      wss.broadcastToCart(req.params.cartId, {
        type: 'ITEM_UPDATED',
        cartId: req.params.cartId,
        item,
        deviceId,
      });
    }

    res.json({ item, cart });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── DELETE item (tombstone) ───────────────────────────────────────────────────
router.delete('/:cartId/items/:productId', async (req, res) => {
  const { deviceId } = req.body;
  if (!deviceId) return res.status(400).json({ error: 'deviceId required' });

  try {
    const repo = getRepository();
    const item = await repo.deleteItem(
      req.params.cartId,
      req.params.productId,
      deviceId
    );

    const wss = req.app.get('wss');
    if (wss) {
      wss.broadcastToCart(req.params.cartId, {
        type: 'ITEM_DELETED',
        cartId: req.params.cartId,
        productId: req.params.productId,
        deviceId,
      });
    }

    res.json({ deleted: true, item });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── GET Products (Mock) ────────────────────────────────────────────────────────
router.get('/products/all', async (req, res) => {
  res.json({ products: MOCK_PRODUCTS });
});

// ─── MERGE two carts ───────────────────────────────────────────────────────────
router.post('/merge', async (req, res) => {
  const { cartAId, cartBId, userId, deviceId } = req.body;
  if (!cartAId || !cartBId || !userId || !deviceId) {
    return res.status(400).json({ error: 'cartAId, cartBId, userId, deviceId required' });
  }

  try {
    const repo = getRepository();
    const [cartA, cartB] = await Promise.all([
      repo.getCartWithItems(cartAId),
      repo.getCartWithItems(cartBId),
    ]);

    if (!cartA || !cartB) {
      return res.status(404).json({ error: 'One or both carts not found' });
    }

    // Normalize for merge service
    const normalizeCart = (cart) => ({
      deviceId: cart.device_id || deviceId,
      items: (cart.items || []).map((item) => ({
        productId: item.product_id,
        quantity: item.quantity,
        clock: item.vector_clock || {},
        deleted: item.deleted || false,
        deletedAt: item.deleted_at,
        updatedAt: item.updated_at,
        name: item.name,
        price: item.price,
        image_url: item.image_url,
      })),
    });

    const mergeResult = CartMergeService.mergeCarts(
      normalizeCart(cartA),
      normalizeCart(cartB)
    );

    // In demo mode, create a new merged cart
    const mergedCart = await repo.getOrCreateCart(userId, `${deviceId}-merged`);
    const mergedCartFull = await repo.getCartWithItems(mergedCart.id);
    
    // Add merged items
    for (const item of mergeResult.items || []) {
      if (!item.deleted && item.quantity > 0) {
        await repo.upsertItem(mergedCart.id, item.productId, item.quantity, deviceId);
      }
    }

    // Broadcast merge event
    const wss = req.app.get('wss');
    if (wss) {
      wss.broadcastToUser(userId, {
        type: 'CARTS_MERGED',
        mergedCartId: mergedCart.id,
        conflicts: mergeResult.conflicts || [],
        resolutions: mergeResult.resolutions || [],
      });
    }

    const finalCart = await repo.getCartWithItems(mergedCart.id);
    res.json({
      mergedCart: finalCart,
      conflicts: mergeResult.conflicts || [],
      resolutions: mergeResult.resolutions || [],
      summary: {
        totalItems: finalCart.items?.length || 0,
        conflictsResolved: (mergeResult.conflicts || []).length,
      },
    });
  } catch (err) {
    console.error('Merge error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── SYNC (offline push) ───────────────────────────────────────────────────────
router.post('/sync', async (req, res) => {
  const { userId, deviceId, offlineCart, sinceSequence } = req.body;
  if (!userId || !deviceId || !offlineCart) {
    return res.status(400).json({ error: 'userId, deviceId, offlineCart required' });
  }

  try {
    const repo = getRepository();
    const serverCart = await repo.getOrCreateCart(userId, deviceId);
    const serverCartFull = await repo.getCartWithItems(serverCart.id);

    // In demo mode, just merge the carts
    const normalizeCart = (items, devId) => ({
      deviceId: devId,
      items: (items || []).map((item) => ({
        productId: item.productId || item.product_id,
        quantity: item.quantity || 0,
        clock: item.vector_clock || item.clock || {},
        deleted: item.deleted || false,
        deletedAt: item.deleted_at || item.deletedAt,
        updatedAt: item.updated_at || item.updatedAt || new Date().toISOString(),
      })),
    });

    const mergeResult = CartMergeService.mergeCarts(
      normalizeCart(serverCartFull.items || [], deviceId),
      normalizeCart(offlineCart.items || [], deviceId)
    );

    // Apply merged items to server cart
    for (const item of mergeResult.items || []) {
      if (!item.deleted && item.quantity > 0) {
        await repo.upsertItem(serverCart.id, item.productId, item.quantity, deviceId);
      }
    }

    const mergedCart = await repo.getCartWithItems(serverCart.id);

    res.json({
      mergedCart,
      transformedOps: [],
      conflicts: mergeResult.conflicts || [],
      resolutions: mergeResult.resolutions || [],
      serverSequence: 0,
    });
  } catch (err) {
    console.error('Sync error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ─── GET operation log ─────────────────────────────────────────────────────────
router.get('/:cartId/ops', async (req, res) => {
  res.json({ operations: [] });
});

module.exports = router;
