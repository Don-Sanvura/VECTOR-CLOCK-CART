/**
 * WebSocket Server — real-time cart sync
 *
 * Clients can subscribe to:
 *   - A specific cartId room
 *   - A userId room (receive cross-device merge events)
 *
 * Message types (client → server):
 *   SUBSCRIBE_CART   { cartId }
 *   SUBSCRIBE_USER   { userId }
 *   ITEM_UPDATE      { cartId, productId, quantity, deviceId, vectorClock }
 *   PING             {}
 *
 * Message types (server → client):
 *   ITEM_UPDATED     { cartId, item, deviceId }
 *   ITEM_DELETED     { cartId, productId, deviceId }
 *   CARTS_MERGED     { mergedCartId, conflicts, resolutions }
 *   SYNC_REQUIRED    { cartId, reason }
 *   PONG             {}
 *   ERROR            { message }
 */

const WebSocket = require('ws');

class CartWebSocketServer {
  constructor(server) {
    this.wss = new WebSocket.Server({ server, path: '/ws' });

    // Maps: cartId → Set<ws>, userId → Set<ws>
    this.cartRooms = new Map();
    this.userRooms = new Map();

    // Map: ws → { cartIds, userId, deviceId }
    this.clientMeta = new WeakMap();

    this.wss.on('connection', (ws, req) => this._handleConnection(ws, req));

    // Heartbeat to clean up dead connections
    this._startHeartbeat();

    console.log('🔌 WebSocket server ready at /ws');
  }

  _handleConnection(ws, req) {
    console.log(`🔗 New WS connection from ${req.socket.remoteAddress}`);

    this.clientMeta.set(ws, { cartIds: new Set(), userId: null, deviceId: null, alive: true });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        this._handleMessage(ws, msg);
      } catch {
        this._send(ws, { type: 'ERROR', message: 'Invalid JSON' });
      }
    });

    ws.on('pong', () => {
      const meta = this.clientMeta.get(ws);
      if (meta) meta.alive = true;
    });

    ws.on('close', () => this._handleDisconnect(ws));
    ws.on('error', (err) => console.error('WS error:', err.message));

    this._send(ws, { type: 'CONNECTED', message: 'Vector Cart WebSocket ready' });
  }

  _handleMessage(ws, msg) {
    const meta = this.clientMeta.get(ws);

    switch (msg.type) {
      case 'SUBSCRIBE_CART': {
        if (!msg.cartId) return this._send(ws, { type: 'ERROR', message: 'cartId required' });
        if (!this.cartRooms.has(msg.cartId)) {
          this.cartRooms.set(msg.cartId, new Set());
        }
        this.cartRooms.get(msg.cartId).add(ws);
        meta.cartIds.add(msg.cartId);
        this._send(ws, { type: 'SUBSCRIBED', room: 'cart', cartId: msg.cartId });
        break;
      }

      case 'SUBSCRIBE_USER': {
        if (!msg.userId) return this._send(ws, { type: 'ERROR', message: 'userId required' });
        if (!this.userRooms.has(msg.userId)) {
          this.userRooms.set(msg.userId, new Set());
        }
        this.userRooms.get(msg.userId).add(ws);
        meta.userId = msg.userId;
        meta.deviceId = msg.deviceId;
        this._send(ws, { type: 'SUBSCRIBED', room: 'user', userId: msg.userId });
        break;
      }

      case 'PING':
        this._send(ws, { type: 'PONG', timestamp: Date.now() });
        break;

      default:
        this._send(ws, { type: 'ERROR', message: `Unknown message type: ${msg.type}` });
    }
  }

  _handleDisconnect(ws) {
    const meta = this.clientMeta.get(ws);
    if (!meta) return;

    // Remove from cart rooms
    for (const cartId of meta.cartIds) {
      const room = this.cartRooms.get(cartId);
      if (room) {
        room.delete(ws);
        if (room.size === 0) this.cartRooms.delete(cartId);
      }
    }

    // Remove from user room
    if (meta.userId) {
      const room = this.userRooms.get(meta.userId);
      if (room) {
        room.delete(ws);
        if (room.size === 0) this.userRooms.delete(meta.userId);
      }
    }

    console.log('🔌 Client disconnected');
  }

  /**
   * Broadcast to all clients subscribed to a cart
   */
  broadcastToCart(cartId, message) {
    const room = this.cartRooms.get(cartId);
    if (!room) return;
    for (const ws of room) {
      this._send(ws, message);
    }
  }

  /**
   * Broadcast to all devices of a user
   */
  broadcastToUser(userId, message) {
    const room = this.userRooms.get(userId);
    if (!room) return;
    for (const ws of room) {
      this._send(ws, message);
    }
  }

  _send(ws, message) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  _startHeartbeat() {
    setInterval(() => {
      this.wss.clients.forEach((ws) => {
        const meta = this.clientMeta.get(ws);
        if (!meta) return;
        if (!meta.alive) {
          ws.terminate();
          return;
        }
        meta.alive = false;
        ws.ping();
      });
    }, 30000);
  }

  get clientCount() {
    return this.wss.clients.size;
  }
}

module.exports = CartWebSocketServer;
