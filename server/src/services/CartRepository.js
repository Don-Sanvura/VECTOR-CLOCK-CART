/**
 * Cart Repository — all database operations for carts
 */

const { pool } = require('../db/database');
const VectorClock = require('../models/VectorClock');
const { v4: uuidv4 } = require('uuid');

class CartRepository {
  /**
   * Get or create an active cart for a user+device
   */
  async getOrCreateCart(userId, deviceId) {
    const client = await pool.connect();
    try {
      let res = await client.query(
        `SELECT * FROM carts WHERE user_id = $1 AND device_id = $2 AND status = 'active' LIMIT 1`,
        [userId, deviceId]
      );

      if (res.rows.length > 0) return res.rows[0];

      const newRes = await client.query(
        `INSERT INTO carts (user_id, device_id, vector_clock)
         VALUES ($1, $2, $3) RETURNING *`,
        [userId, deviceId, JSON.stringify({})]
      );
      return newRes.rows[0];
    } finally {
      client.release();
    }
  }

  /**
   * Get full cart with items
   */
  async getCartWithItems(cartId) {
    const client = await pool.connect();
    try {
      const cartRes = await client.query('SELECT * FROM carts WHERE id = $1', [cartId]);
      if (cartRes.rows.length === 0) return null;

      const itemsRes = await client.query(
        `SELECT ci.*, p.name, p.price, p.image_url, p.category, p.description
         FROM cart_items ci
         JOIN products p ON p.id = ci.product_id
         WHERE ci.cart_id = $1
         ORDER BY ci.added_at`,
        [cartId]
      );

      return {
        ...cartRes.rows[0],
        items: itemsRes.rows,
      };
    } finally {
      client.release();
    }
  }

  /**
   * Upsert a cart item with vector clock tracking
   */
  async upsertItem(cartId, productId, quantity, deviceId) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Get current cart clock
      const cartRes = await client.query('SELECT vector_clock FROM carts WHERE id = $1', [cartId]);
      const cartClock = VectorClock.fromJSON(cartRes.rows[0]?.vector_clock || {});

      // Increment this device's counter
      cartClock.tick(deviceId);

      // Get existing item clock
      const existingRes = await client.query(
        'SELECT vector_clock FROM cart_items WHERE cart_id = $1 AND product_id = $2',
        [cartId, productId]
      );

      const itemClock = existingRes.rows.length > 0
        ? VectorClock.fromJSON(existingRes.rows[0].vector_clock)
        : new VectorClock();

      itemClock.tick(deviceId);

      // Upsert the item
      const itemRes = await client.query(
        `INSERT INTO cart_items (cart_id, product_id, quantity, vector_clock, deleted, updated_at)
         VALUES ($1, $2, $3, $4, FALSE, NOW())
         ON CONFLICT (cart_id, product_id) DO UPDATE SET
           quantity = $3,
           vector_clock = $4,
           deleted = FALSE,
           deleted_at = NULL,
           updated_at = NOW()
         RETURNING *`,
        [cartId, productId, quantity, JSON.stringify(itemClock.toJSON())]
      );

      // Update cart clock
      await client.query(
        'UPDATE carts SET vector_clock = $1, updated_at = NOW() WHERE id = $2',
        [JSON.stringify(cartClock.toJSON()), cartId]
      );

      // Log operation for OT
      await this._logOperation(client, cartId, deviceId, {
        type: quantity > 0 ? 'SET_QUANTITY' : 'DELETE_ITEM',
        productId,
        quantity,
      }, cartClock.toJSON());

      await client.query('COMMIT');
      return itemRes.rows[0];
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Soft-delete a cart item (tombstone)
   */
  async deleteItem(cartId, productId, deviceId) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const cartRes = await client.query('SELECT vector_clock FROM carts WHERE id = $1', [cartId]);
      const cartClock = VectorClock.fromJSON(cartRes.rows[0]?.vector_clock || {});
      cartClock.tick(deviceId);

      const itemRes = await client.query(
        `UPDATE cart_items
         SET deleted = TRUE, deleted_at = NOW(), updated_at = NOW(),
             vector_clock = vector_clock || $1::jsonb
         WHERE cart_id = $2 AND product_id = $3
         RETURNING *`,
        [JSON.stringify({ [deviceId]: (cartClock.clock[deviceId] || 1) }), cartId, productId]
      );

      await client.query(
        'UPDATE carts SET vector_clock = $1, updated_at = NOW() WHERE id = $2',
        [JSON.stringify(cartClock.toJSON()), cartId]
      );

      await this._logOperation(client, cartId, deviceId, {
        type: 'DELETE_ITEM',
        productId,
      }, cartClock.toJSON());

      await client.query('COMMIT');
      return itemRes.rows[0];
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Save a fully merged cart (from CartMergeService output)
   */
  async saveMergedCart(userId, deviceId, mergedResult, cartAId, cartBId) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Create new merged cart
      const cartRes = await client.query(
        `INSERT INTO carts (user_id, device_id, vector_clock, status)
         VALUES ($1, $2, $3, 'active') RETURNING *`,
        [userId, deviceId, JSON.stringify(mergedResult.mergedClock)]
      );
      const mergedCartId = cartRes.rows[0].id;

      // Insert all merged items
      for (const item of mergedResult.allItems) {
        await client.query(
          `INSERT INTO cart_items (cart_id, product_id, quantity, vector_clock, deleted, deleted_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW())
           ON CONFLICT (cart_id, product_id) DO UPDATE SET
             quantity = EXCLUDED.quantity,
             vector_clock = EXCLUDED.vector_clock,
             deleted = EXCLUDED.deleted,
             deleted_at = EXCLUDED.deleted_at,
             updated_at = NOW()`,
          [
            mergedCartId,
            item.productId || item.product_id,
            item.quantity,
            JSON.stringify(item.clock || item.vector_clock || {}),
            item.deleted || false,
            item.deleted ? (item.deletedAt || item.deleted_at || new Date()) : null,
          ]
        );
      }

      // Mark source carts as merged
      if (cartAId) await client.query(`UPDATE carts SET status = 'merged' WHERE id = $1`, [cartAId]);
      if (cartBId) await client.query(`UPDATE carts SET status = 'merged' WHERE id = $1`, [cartBId]);

      // Record merge history
      await client.query(
        `INSERT INTO merge_history (user_id, cart_a_id, cart_b_id, merged_cart_id, conflicts, resolutions, merged_clock)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          userId,
          cartAId || null,
          cartBId || null,
          mergedCartId,
          JSON.stringify(mergedResult.conflicts),
          JSON.stringify(mergedResult.resolutions),
          JSON.stringify(mergedResult.mergedClock),
        ]
      );

      await client.query('COMMIT');
      return this.getCartWithItems(mergedCartId);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Get all active carts for a user (across devices)
   */
  async getUserCarts(userId) {
    const client = await pool.connect();
    try {
      const res = await client.query(
        `SELECT c.*, d.device_name, d.device_type,
           (SELECT COUNT(*) FROM cart_items WHERE cart_id = c.id AND deleted = FALSE) as item_count
         FROM carts c
         LEFT JOIN devices d ON d.id = c.device_id
         WHERE c.user_id = $1 AND c.status = 'active'
         ORDER BY c.updated_at DESC`,
        [userId]
      );
      return res.rows;
    } finally {
      client.release();
    }
  }

  /**
   * Get recent operation log for a cart (used for OT replay)
   */
  async getOperationLog(cartId, sinceSequence = 0) {
    const client = await pool.connect();
    try {
      const res = await client.query(
        `SELECT * FROM cart_operations
         WHERE cart_id = $1 AND sequence_num > $2
         ORDER BY sequence_num ASC`,
        [cartId, sinceSequence]
      );
      return res.rows;
    } finally {
      client.release();
    }
  }

  async _logOperation(client, cartId, deviceId, operation, clock) {
    await client.query(
      `INSERT INTO cart_operations (cart_id, device_id, operation, vector_clock)
       VALUES ($1, $2, $3, $4)`,
      [cartId, deviceId || null, JSON.stringify(operation), JSON.stringify(clock)]
    );
  }
}

module.exports = new CartRepository();
