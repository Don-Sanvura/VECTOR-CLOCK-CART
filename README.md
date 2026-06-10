# ⏱ Vector Clock Shopping Cart

> **Offline-first e-commerce cart with vector clock-based multi-device merge, operational transforms, REST + WebSocket API.**

A production-quality demo of distributed systems concepts applied to a real e-commerce problem. When a user adds items on their phone while offline, then later syncs on their laptop, this system correctly merges both carts — no items silently lost, no duplicates, conflicts resolved with well-defined rules.

---

## ✨ Features

| Feature | Implementation |
|---|---|
| **Vector Clocks** | Per-item causal ordering across devices |
| **Merge Rules** | Latest-wins for quantity, tombstones for deletes |
| **Conflict Resolution** | Higher quantity on concurrent edits; re-add beats old delete |
| **Operational Transforms** | OT layer for sequential offline op replay |
| **REST API** | Full CRUD + sync + merge endpoints |
| **WebSocket** | Real-time broadcast on cart changes |
| **SQLite (client)** | Offline storage, pending op queue |
| **PostgreSQL (server)** | Persistent cart state + operation log + merge history |
| **Unit Tests** | Vector clock comparison, merge rules, OT transforms |
| **Docker Compose** | One-command full-stack launch |

---

## 🏗 Architecture

```
┌────────────────────────────────────────────────────┐
│                   CLIENT (React)                   │
│                                                    │
│  Device A    Device B    Device C (offline sim)   │
│  [cart]      [cart]      [SQLite + pending ops]   │
│      │           │              │                 │
│      └───────────┴──────────────┘                 │
│                  │                                 │
│          REST API + WebSocket                      │
└──────────────────┼─────────────────────────────────┘
                   │
┌──────────────────┼─────────────────────────────────┐
│           SERVER (Node.js/Express)                 │
│                                                    │
│  CartRepository      CartMergeService              │
│  (PostgreSQL)        (Vector Clock logic)          │
│                      (OT transforms)               │
│                                                    │
│  WebSocket Server    REST Routes                   │
│  (cart rooms)        (sync, merge, CRUD)           │
└──────────────────┬─────────────────────────────────┘
                   │
        PostgreSQL (carts, items, ops, history)
```

---

## 🧠 Vector Clock Merge Rules

```
Two clocks compared:

  A = {laptop:2, phone:1}
  B = {laptop:1, phone:3}

  → CONCURRENT (neither dominates)
  → Conflict resolution: higher quantity wins

  A = {laptop:2, phone:2}
  B = {laptop:1, phone:1}

  → A happened AFTER B
  → A wins, no conflict

Deletion (Tombstone) rules:
  - Device A deleted item  → clock {A:3}
  - Device B had quantity 2 → clock {A:2, B:1} (older)
  → Deletion wins (B's update is causally before A's delete)

  - Device A deleted item  → clock {A:2}
  - Device B re-added item → clock {A:3, B:1} (newer)
  → Re-add wins (B's update is causally after A's delete)
```

---

## 🔄 Operational Transforms

OT ensures offline operations, when applied in different orders, produce the same final state.

```
Server committed: DELETE_ITEM(p1)
Offline queue:    SET_QUANTITY(p1, 5), SET_QUANTITY(p2, 3)

After OT:
  SET_QUANTITY(p1, 5) → NO_OP  (item was deleted)
  SET_QUANTITY(p2, 3) → unchanged

Applied ops: [SET_QUANTITY(p2, 3)]
```

---

## 🚀 Quick Start

### Prerequisites
- Node.js 20+
- PostgreSQL 14+ (or Docker)

### Option A: Docker (recommended)

```bash
git clone https://github.com/YOUR_USERNAME/vector-clock-cart
cd vector-clock-cart
docker-compose up --build
```

- **App**: http://localhost:5173
- **API**: http://localhost:3001/api
- **API Docs**: http://localhost:3001/api

### Option B: Local development

```bash
# 1. Install all deps
npm run install:all

# 2. Set up environment
cp server/.env.example server/.env
# Edit server/.env → set your DATABASE_URL

# 3. Run migrations + seed
cd server && npm run migrate && npm run seed && cd ..

# 4. Start both services
npm run dev
```

---

## 📡 API Reference

### Endpoints

```http
# Create/get cart session for user+device
POST /api/carts/session
{ "userId": "uuid", "deviceId": "device-laptop" }

# Get all carts for a user (multi-device)
GET /api/carts/user/:userId

# Add or update item (auto-increments vector clock)
PUT /api/carts/:cartId/items
{ "productId": "uuid", "quantity": 3, "deviceId": "device-laptop" }

# Delete item (creates tombstone, never silently drops)
DELETE /api/carts/:cartId/items/:productId
{ "deviceId": "device-laptop" }

# Merge two carts with automatic conflict resolution
POST /api/carts/merge
{ "cartAId": "uuid", "cartBId": "uuid", "userId": "uuid", "deviceId": "device-laptop" }

# Sync offline changes when device comes online
POST /api/carts/sync
{ "userId": "uuid", "deviceId": "uuid", "offlineCart": { items, pendingOperations }, "sinceSequence": 42 }

# Operation log for OT replay
GET /api/carts/:cartId/ops?since=42
```

### WebSocket

```javascript
const ws = new WebSocket('ws://localhost:3001/ws');

// Subscribe to cart updates
ws.send(JSON.stringify({ type: 'SUBSCRIBE_CART', cartId: 'uuid' }));

// Subscribe to user-level events (merges, cross-device)
ws.send(JSON.stringify({ type: 'SUBSCRIBE_USER', userId: 'uuid' }));

// Events you receive:
// { type: 'ITEM_UPDATED', cartId, item, deviceId }
// { type: 'ITEM_DELETED', cartId, productId, deviceId }
// { type: 'CARTS_MERGED', mergedCartId, conflicts, resolutions }
```

---

## 🧪 Tests

```bash
cd server
npm test              # Run all tests
npm test -- --coverage  # With coverage report
```

Test coverage includes:
- `VectorClock.compare()` — all 4 cases (before/after/concurrent/equal)
- `VectorClock.merge()` — component-wise max
- `CartMergeService.mergeCarts()` — causal dominance, concurrent, tombstones, re-add
- `CartMergeService.transformOperation()` — delete-vs-update, concurrent adds, independent ops
- `CartMergeService.applyOT()` — filters no-ops

---

## 📁 Project Structure

```
vector-clock-cart/
├── server/
│   ├── src/
│   │   ├── db/
│   │   │   ├── database.js        # PostgreSQL pool + migrations
│   │   │   └── seed.js            # Demo data
│   │   ├── models/
│   │   │   └── VectorClock.js     # ⭐ Core vector clock implementation
│   │   ├── services/
│   │   │   ├── CartMergeService.js  # ⭐ Merge + OT logic
│   │   │   └── CartRepository.js    # DB operations + clock tracking
│   │   ├── routes/
│   │   │   └── cart.routes.js     # REST endpoints
│   │   ├── websocket/
│   │   │   └── CartWebSocket.js   # WS server with room management
│   │   └── index.js               # App entry point
│   ├── __tests__/
│   │   └── vectorclock.test.js    # Unit tests
│   └── Dockerfile
│
├── client/
│   ├── src/
│   │   ├── db/
│   │   │   └── sqlite.js          # Browser SQLite (sql.js WASM)
│   │   ├── services/
│   │   │   └── api.js             # REST client
│   │   ├── App.jsx                # Multi-device demo UI
│   │   └── App.css
│   └── Dockerfile
│
├── docker-compose.yml
└── .github/workflows/ci.yml
```

---

## 🎯 Key Design Decisions

**Why vector clocks over timestamps?**
Wall-clock time can't distinguish causality in distributed systems. Two devices can have the same millisecond timestamp for unrelated events. Vector clocks capture *happens-before* relationships accurately.

**Why "higher quantity wins" for concurrent edits?**
In e-commerce, false negatives (losing items) are worse than false positives. If two devices concurrently set quantity to 2 and 5, taking 5 is safer UX.

**Why tombstones instead of hard deletes?**
Without tombstones, a delete on one device simply "loses" to an older add on another device during merge. Tombstones let us propagate intent across devices.

**Why OT on top of vector clocks?**
Vector clocks handle *which version to keep*. OT handles *how to replay* a sequence of offline operations that may conflict with server-committed ops, producing a consistent final state.

---

## 🌐 Deployment

### Railway / Render / Fly.io

```bash
# Build for production
cd client && npm run build  # outputs to server/public
cd server && npm start

# Set env vars:
DATABASE_URL=postgresql://...
NODE_ENV=production
PORT=3001
```

The server serves the built client from `server/public/` in production.

---

## 📄 License

MIT
