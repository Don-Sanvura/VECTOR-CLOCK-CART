/**
 * Tests for core vector clock and merge logic
 */

const VectorClock = require('../src/models/VectorClock');
const CartMergeService = require('../src/services/CartMergeService');

// ── VectorClock Tests ─────────────────────────────────────────────────────────

describe('VectorClock', () => {
  test('tick increments the node counter', () => {
    const vc = new VectorClock();
    vc.tick('A');
    expect(vc.clock.A).toBe(1);
    vc.tick('A');
    expect(vc.clock.A).toBe(2);
  });

  test('merge takes max of each component', () => {
    const a = new VectorClock({ A: 3, B: 1 });
    const b = new VectorClock({ A: 1, B: 4, C: 2 });
    const merged = a.merge(b);
    expect(merged.clock).toEqual({ A: 3, B: 4, C: 2 });
  });

  test('compare: equal clocks', () => {
    const a = new VectorClock({ A: 1, B: 2 });
    const b = new VectorClock({ A: 1, B: 2 });
    expect(a.compare(b)).toBe('equal');
  });

  test('compare: A happened before B', () => {
    const a = new VectorClock({ A: 1, B: 2 });
    const b = new VectorClock({ A: 2, B: 3 }); // B dominates
    expect(a.compare(b)).toBe('before');
    expect(b.compare(a)).toBe('after');
  });

  test('compare: concurrent clocks', () => {
    const a = new VectorClock({ A: 2, B: 1 }); // A got ahead on A
    const b = new VectorClock({ A: 1, B: 2 }); // B got ahead on B
    expect(a.compare(b)).toBe('concurrent');
    expect(b.compare(a)).toBe('concurrent');
  });

  test('dominates is true when this is causally after', () => {
    const newer = new VectorClock({ A: 2, B: 2 });
    const older = new VectorClock({ A: 1, B: 1 });
    expect(newer.dominates(older)).toBe(true);
    expect(older.dominates(newer)).toBe(false);
  });
});

// ── CartMergeService Tests ────────────────────────────────────────────────────

describe('CartMergeService.mergeCarts', () => {
  const makeItem = (productId, quantity, clock, deleted = false) => ({
    productId,
    quantity,
    clock,
    deleted,
    updatedAt: new Date().toISOString(),
  });

  test('no conflict: one cart has item the other doesnt', () => {
    const cartA = { deviceId: 'A', items: [makeItem('p1', 2, { A: 1 })] };
    const cartB = { deviceId: 'B', items: [makeItem('p2', 3, { B: 1 })] };
    const result = CartMergeService.mergeCarts(cartA, cartB);
    expect(result.items).toHaveLength(2);
    expect(result.conflicts).toHaveLength(0);
  });

  test('causal: newer item wins on quantity', () => {
    // B's clock dominates → B's quantity wins
    const cartA = { deviceId: 'A', items: [makeItem('p1', 2, { A: 1, B: 1 })] };
    const cartB = { deviceId: 'B', items: [makeItem('p1', 5, { A: 1, B: 2 })] };
    const result = CartMergeService.mergeCarts(cartA, cartB);
    expect(result.items[0].quantity).toBe(5);
    expect(result.conflicts).toHaveLength(0);
  });

  test('concurrent: higher quantity wins', () => {
    // Both devices advanced independently → concurrent
    const cartA = { deviceId: 'A', items: [makeItem('p1', 2, { A: 2, B: 1 })] };
    const cartB = { deviceId: 'B', items: [makeItem('p1', 7, { A: 1, B: 3 })] };
    const result = CartMergeService.mergeCarts(cartA, cartB);
    expect(result.items[0].quantity).toBe(7);
    expect(result.conflicts[0].type).toBe('concurrent_quantity');
    expect(result.conflicts[0].resolved).toBe(7);
  });

  test('tombstone: deleted item stays deleted by default', () => {
    const cartA = { deviceId: 'A', items: [makeItem('p1', 0, { A: 2 }, true)] };
    const cartB = { deviceId: 'B', items: [makeItem('p1', 3, { A: 1, B: 1 })] }; // older
    const result = CartMergeService.mergeCarts(cartA, cartB);
    expect(result.items).toHaveLength(0); // deleted item filtered out
    expect(result.allItems[0].deleted).toBe(true);
  });

  test('tombstone: re-add after delete wins', () => {
    // cartB re-added after cartA deleted (B's clock is newer)
    const cartA = { deviceId: 'A', items: [makeItem('p1', 0, { A: 2 }, true)] };
    const cartB = { deviceId: 'B', items: [makeItem('p1', 1, { A: 3, B: 1 })] }; // B's clock > A's
    const result = CartMergeService.mergeCarts(cartA, cartB);
    expect(result.items[0].deleted).toBe(false);
    expect(result.conflicts[0].type).toBe('delete_vs_update');
  });
});

// ── Operational Transforms ────────────────────────────────────────────────────

describe('CartMergeService OT', () => {
  test('transformOperation: delete makes quantity-set a no-op', () => {
    const op1 = { type: 'DELETE_ITEM', productId: 'p1' };
    const op2 = { type: 'SET_QUANTITY', productId: 'p1', quantity: 5 };
    const result = CartMergeService.transformOperation(op1, op2);
    expect(result.type).toBe('NO_OP');
  });

  test('transformOperation: concurrent adds merge quantities', () => {
    const op1 = { type: 'ADD_ITEM', productId: 'p1', quantity: 2 };
    const op2 = { type: 'ADD_ITEM', productId: 'p1', quantity: 3 };
    const result = CartMergeService.transformOperation(op1, op2);
    expect(result.type).toBe('SET_QUANTITY');
    expect(result.quantity).toBe(5);
  });

  test('transformOperation: independent products are unchanged', () => {
    const op1 = { type: 'DELETE_ITEM', productId: 'p1' };
    const op2 = { type: 'SET_QUANTITY', productId: 'p2', quantity: 5 };
    const result = CartMergeService.transformOperation(op1, op2);
    expect(result).toEqual(op2);
  });

  test('applyOT filters out no-ops', () => {
    const base = [{ type: 'DELETE_ITEM', productId: 'p1' }];
    const incoming = [
      { type: 'SET_QUANTITY', productId: 'p1', quantity: 3 },
      { type: 'SET_QUANTITY', productId: 'p2', quantity: 1 },
    ];
    const result = CartMergeService.applyOT(base, incoming);
    expect(result).toHaveLength(1);
    expect(result[0].productId).toBe('p2');
  });
});
