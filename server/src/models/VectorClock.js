/**
 * Vector Clock Implementation
 *
 * A vector clock tracks causality across distributed nodes.
 * Each node maintains a counter per node in the system.
 * When comparing two clocks:
 *   - A < B (A happened before B): all of A's counters are <= B's, and at least one is strictly <
 *   - A || B (concurrent): neither dominates the other → CONFLICT
 *   - A == B: identical clocks (same event)
 */

class VectorClock {
  constructor(clock = {}) {
    this.clock = { ...clock };
  }

  /**
   * Increment this node's counter
   * @param {string} nodeId
   */
  tick(nodeId) {
    this.clock[nodeId] = (this.clock[nodeId] || 0) + 1;
    return this;
  }

  /**
   * Merge two vector clocks — take the max of each component
   * @param {VectorClock} other
   */
  merge(other) {
    const merged = { ...this.clock };
    for (const [nodeId, count] of Object.entries(other.clock)) {
      merged[nodeId] = Math.max(merged[nodeId] || 0, count);
    }
    return new VectorClock(merged);
  }

  /**
   * Compare this clock to another.
   * @param {VectorClock} other
   * @returns {'before' | 'after' | 'concurrent' | 'equal'}
   */
  compare(other) {
    const allNodes = new Set([
      ...Object.keys(this.clock),
      ...Object.keys(other.clock),
    ]);

    let thisAhead = false;
    let otherAhead = false;

    for (const nodeId of allNodes) {
      const a = this.clock[nodeId] || 0;
      const b = other.clock[nodeId] || 0;
      if (a > b) thisAhead = true;
      if (b > a) otherAhead = true;
    }

    if (!thisAhead && !otherAhead) return 'equal';
    if (thisAhead && !otherAhead) return 'after';
    if (!thisAhead && otherAhead) return 'before';
    return 'concurrent'; // Both have advances → conflict!
  }

  /**
   * Returns true if this clock causally dominates other (this happened after)
   */
  dominates(other) {
    const result = this.compare(other);
    return result === 'after';
  }

  /**
   * Returns true if events are concurrent (no causal relationship)
   */
  isConcurrentWith(other) {
    return this.compare(other) === 'concurrent';
  }

  toJSON() {
    return { ...this.clock };
  }

  static fromJSON(obj) {
    return new VectorClock(obj || {});
  }

  toString() {
    return JSON.stringify(this.clock);
  }
}

module.exports = VectorClock;
