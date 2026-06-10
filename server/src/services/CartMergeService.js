/**
 * Cart Merge Service
 *
 * Implements CRDT-inspired merge rules using vector clocks:
 *
 * Rules:
 * 1. NEVER delete an item unless the user explicitly deleted it (tombstone pattern)
 * 2. For quantity: latest-update-wins (determined by vector clock dominance)
 * 3. For concurrent updates: take the higher quantity (optimistic merge)
 * 4. Deleted items (tombstones) take priority — if ANY device deleted it, it stays deleted
 *    UNLESS the other device explicitly re-added it after the deletion timestamp
 *
 * Operational Transform (OT) example is also implemented for sequential edits.
 */

const VectorClock = require('../models/VectorClock');

class CartMergeService {
  /**
   * Merge two cart states from different devices.
   *
   * @param {Object} cartA - { deviceId, items: [{productId, quantity, clock, deleted, updatedAt}] }
   * @param {Object} cartB - { deviceId, items: [...] }
   * @returns {Object} merged cart with resolution metadata
   */
  mergeCarts(cartA, cartB) {
    const itemMap = new Map(); // productId → merged item
    const conflicts = [];
    const resolutions = [];

    // Index all items from both carts
    const allProductIds = new Set([
      ...cartA.items.map((i) => i.productId),
      ...cartB.items.map((i) => i.productId),
    ]);

    for (const productId of allProductIds) {
      const itemA = cartA.items.find((i) => i.productId === productId);
      const itemB = cartB.items.find((i) => i.productId === productId);

      const result = this._mergeItem(itemA, itemB, productId);
      itemMap.set(productId, result.item);

      if (result.conflict) {
        conflicts.push({ productId, ...result.conflict });
      }
      resolutions.push({ productId, strategy: result.strategy });
    }

    // Build merged vector clock (component-wise max)
    const mergedClock = this._mergeAllClocks([
      ...cartA.items.map((i) => i.clock),
      ...cartB.items.map((i) => i.clock),
    ]);

    return {
      items: Array.from(itemMap.values()).filter((i) => !i.deleted),
      allItems: Array.from(itemMap.values()), // includes tombstones
      mergedClock,
      conflicts,
      resolutions,
      mergedAt: new Date().toISOString(),
    };
  }

  /**
   * Merge a single item from two carts.
   * @private
   */
  _mergeItem(itemA, itemB, productId) {
    // Item only in one cart
    if (!itemA) return this._resolveOneWay(itemB, 'B');
    if (!itemB) return this._resolveOneWay(itemA, 'A');

    const clockA = VectorClock.fromJSON(itemA.clock);
    const clockB = VectorClock.fromJSON(itemB.clock);
    const comparison = clockA.compare(clockB);

    // TOMBSTONE RULE: explicit deletion propagates
    // Only overridden if the other side explicitly re-added after deletion
    if (itemA.deleted || itemB.deleted) {
      return this._resolveTombstone(itemA, itemB, clockA, clockB, comparison);
    }

    switch (comparison) {
      case 'equal':
        // Same clock = same state, no conflict
        return {
          item: { ...itemA },
          strategy: 'equal_clocks',
        };

      case 'after':
        // A is causally newer → A wins
        return {
          item: { ...itemA, clock: clockA.toJSON() },
          strategy: 'causal_dominance_A',
        };

      case 'before':
        // B is causally newer → B wins
        return {
          item: { ...itemB, clock: clockB.toJSON() },
          strategy: 'causal_dominance_B',
        };

      case 'concurrent':
        // Neither dominates → concurrent edit, needs resolution
        return this._resolveConcurrent(itemA, itemB, clockA, clockB);

      default:
        return { item: { ...itemA }, strategy: 'fallback' };
    }
  }

  /**
   * Resolve tombstone (deletion) conflicts.
   * @private
   */
  _resolveTombstone(itemA, itemB, clockA, clockB, comparison) {
    const deletedA = itemA.deleted;
    const deletedB = itemB.deleted;

    // Both deleted → keep tombstone
    if (deletedA && deletedB) {
      const mergedClock = clockA.merge(clockB);
      return {
        item: { ...itemA, clock: mergedClock.toJSON(), deleted: true },
        strategy: 'both_deleted',
      };
    }

    // One side deleted, other side alive
    const deletedItem = deletedA ? itemA : itemB;
    const aliveItem = deletedA ? itemB : itemA;
    const deletedClock = deletedA ? clockA : clockB;
    const aliveClock = deletedA ? clockB : clockA;
    const whichDeleted = deletedA ? 'A' : 'B';

    // If the alive item was updated AFTER the deletion → re-add wins
    if (aliveClock.dominates(deletedClock)) {
      const mergedClock = deletedClock.merge(aliveClock);
      return {
        item: { ...aliveItem, clock: mergedClock.toJSON(), deleted: false },
        strategy: `re_add_after_delete_wins_${whichDeleted}_deleted`,
        conflict: {
          type: 'delete_vs_update',
          resolution: 'update_wins',
          deletedBy: whichDeleted,
        },
      };
    }

    // Deletion wins (concurrent or deletion is newer)
    // This is the "safe" default — don't resurrect deleted items
    const mergedClock = deletedClock.merge(aliveClock);
    return {
      item: { ...deletedItem, clock: mergedClock.toJSON(), deleted: true },
      strategy: `deletion_wins_${whichDeleted}_deleted`,
      conflict: {
        type: 'delete_vs_update',
        resolution: 'delete_wins',
        deletedBy: whichDeleted,
      },
    };
  }

  /**
   * Resolve concurrent (conflicting) edits.
   * Strategy: take HIGHER quantity (optimistic — better UX for shopping carts)
   * @private
   */
  _resolveConcurrent(itemA, itemB, clockA, clockB) {
    const mergedClock = clockA.merge(clockB);

    // Pick higher quantity (user probably added more items)
    const winnerQuantity = Math.max(itemA.quantity, itemB.quantity);
    const loserQuantity = Math.min(itemA.quantity, itemB.quantity);
    const winner = itemA.quantity >= itemB.quantity ? itemA : itemB;

    // Use most recent wall-clock time for non-quantity fields
    const newerItem =
      new Date(itemA.updatedAt) >= new Date(itemB.updatedAt) ? itemA : itemB;

    return {
      item: {
        ...newerItem,
        quantity: winnerQuantity,
        clock: mergedClock.toJSON(),
        deleted: false,
      },
      strategy: 'concurrent_higher_quantity_wins',
      conflict: {
        type: 'concurrent_quantity',
        quantityA: itemA.quantity,
        quantityB: itemB.quantity,
        resolved: winnerQuantity,
        discarded: loserQuantity,
      },
    };
  }

  /**
   * Item only in one cart — pass through.
   * @private
   */
  _resolveOneWay(item, source) {
    return {
      item: { ...item },
      strategy: `only_in_${source}`,
    };
  }

  _mergeAllClocks(clocks) {
    let merged = new VectorClock();
    for (const c of clocks) {
      if (c) merged = merged.merge(VectorClock.fromJSON(c));
    }
    return merged.toJSON();
  }

  // ─────────────────────────────────────────────────
  // OPERATIONAL TRANSFORMS
  // ─────────────────────────────────────────────────

  /**
   * Apply Operational Transform for sequential cart edits.
   *
   * OT ensures two concurrent operations, when applied in different orders,
   * still produce the same result. Classic for collaborative editing (Google Docs).
   *
   * Operations:
   *   - { type: 'SET_QUANTITY', productId, quantity, position }
   *   - { type: 'DELETE_ITEM', productId, position }
   *   - { type: 'ADD_ITEM', productId, quantity, position }
   *
   * @param {Object} op1 - operation already applied on server
   * @param {Object} op2 - incoming operation to transform
   * @returns {Object} transformed op2 that can be safely applied
   */
  transformOperation(op1, op2) {
    if (op1.productId !== op2.productId) {
      // Different products → independent, no transformation needed
      return op2;
    }

    // Same product — apply OT rules
    if (op1.type === 'DELETE_ITEM') {
      if (op2.type === 'SET_QUANTITY' || op2.type === 'DELETE_ITEM') {
        // op1 deleted the item; op2 tries to modify it → no-op (item gone)
        return { ...op2, type: 'NO_OP', reason: 'item_deleted_by_concurrent_op' };
      }
    }

    if (op1.type === 'ADD_ITEM' && op2.type === 'ADD_ITEM') {
      // Both added same item concurrently → merge quantities
      return {
        ...op2,
        type: 'SET_QUANTITY',
        quantity: op1.quantity + op2.quantity,
        reason: 'concurrent_add_merged',
      };
    }

    if (op1.type === 'SET_QUANTITY' && op2.type === 'SET_QUANTITY') {
      // Concurrent quantity sets → take the higher value (same as merge rule)
      if (op1.quantity >= op2.quantity) {
        return { ...op2, type: 'NO_OP', reason: 'lower_quantity_discarded' };
      }
      return op2;
    }

    // Default: op2 unchanged
    return op2;
  }

  /**
   * Apply a sequence of operations with OT, producing consistent state.
   * @param {Object[]} baseOps - already-committed operations
   * @param {Object[]} incomingOps - new operations to integrate
   * @returns {Object[]} transformed incoming operations, safe to apply
   */
  applyOT(baseOps, incomingOps) {
    let transformed = [...incomingOps];

    for (const base of baseOps) {
      transformed = transformed.map((op) => this.transformOperation(base, op));
    }

    return transformed.filter((op) => op.type !== 'NO_OP');
  }
}

module.exports = new CartMergeService();
