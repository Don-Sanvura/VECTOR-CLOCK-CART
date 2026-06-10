import { useState, useEffect, useCallback, useRef } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { api } from './services/api';
import './App.css';

// ── Constants ─────────────────────────────────────────────────────────────────
const USER_ID_KEY = 'vc_user_id';
const DEMO_USER_ID = '00000000-0000-0000-0000-000000000001'; // seeded demo user

// Simulated devices for the demo
const DEVICES = [
  { id: 'device-laptop', name: 'Laptop', icon: '💻' },
  { id: 'device-phone',  name: 'Phone',  icon: '📱' },
  { id: 'device-tablet', name: 'Tablet', icon: '🖥️' },
];

function App() {
  const [products, setProducts] = useState([]);
  const [deviceCarts, setDeviceCarts] = useState({}); // deviceId → cart state
  const [activeDevice, setActiveDevice] = useState(DEVICES[0].id);
  const [mergeResult, setMergeResult] = useState(null);
  const [mergedCart, setMergedCart] = useState(null);
  const [log, setLog] = useState([]);
  const [loading, setLoading] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);
  const [conflicts, setConflicts] = useState([]);
  const wsRef = useRef(null);

  const addLog = useCallback((msg, type = 'info') => {
    setLog((prev) => [
      { id: Date.now() + Math.random(), msg, type, time: new Date().toLocaleTimeString() },
      ...prev.slice(0, 49),
    ]);
  }, []);

  // ── Load products ────────────────────────────────────────────────────────────
  useEffect(() => {
    async function load() {
      try {
        const { products } = await api.getProducts();
        setProducts(products);

        // Init a cart for each device
        const carts = {};
        for (const device of DEVICES) {
          try {
            const { cart } = await api.getSession(DEMO_USER_ID, device.id);
            carts[device.id] = cart;
          } catch {
            carts[device.id] = { id: null, items: [], vector_clock: {} };
          }
        }
        setDeviceCarts(carts);
        addLog('✅ Loaded products and device carts', 'success');
      } catch (err) {
        addLog(`❌ Failed to connect to server: ${err.message}`, 'error');
        addLog('💡 Make sure the server is running (npm run dev in /server)', 'warn');
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  // ── WebSocket ────────────────────────────────────────────────────────────────
  useEffect(() => {
    const wsUrl = (import.meta.env.VITE_WS_URL || 'ws://localhost:3001') + '/ws';
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      setWsConnected(true);
      addLog('🔌 WebSocket connected', 'success');
      ws.send(JSON.stringify({ type: 'SUBSCRIBE_USER', userId: DEMO_USER_ID }));
    };

    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === 'ITEM_UPDATED') {
        addLog(`📡 Real-time: item updated on ${msg.deviceId}`, 'ws');
      } else if (msg.type === 'CARTS_MERGED') {
        addLog(`🔀 Real-time: carts merged! Conflicts: ${msg.conflicts?.length || 0}`, 'ws');
      } else if (msg.type === 'PONG') {
        // silent
      }
    };

    ws.onerror = () => addLog('⚠️ WebSocket connection failed', 'warn');
    ws.onclose = () => { setWsConnected(false); addLog('🔌 WebSocket disconnected', 'warn'); };

    return () => ws.close();
  }, []);

  // ── Actions ──────────────────────────────────────────────────────────────────

  const addItem = async (product, quantity = 1) => {
    const cart = deviceCarts[activeDevice];
    if (!cart?.id) return addLog('❌ No active cart', 'error');

    try {
      const { cart: updated } = await api.upsertItem(cart.id, product.id, quantity, activeDevice);
      setDeviceCarts((prev) => ({ ...prev, [activeDevice]: updated }));
      addLog(`🛒 [${getDeviceName(activeDevice)}] Added ${product.name} ×${quantity}`, 'action');
    } catch (err) {
      addLog(`❌ ${err.message}`, 'error');
    }
  };

  const removeItem = async (product_id, name) => {
    const cart = deviceCarts[activeDevice];
    if (!cart?.id) return;

    try {
      await api.deleteItem(cart.id, product_id, activeDevice);
      const { cart: updated } = await api.getSession(DEMO_USER_ID, activeDevice);
      setDeviceCarts((prev) => ({ ...prev, [activeDevice]: updated }));
      addLog(`🗑️ [${getDeviceName(activeDevice)}] Deleted ${name} (tombstone created)`, 'action');
    } catch (err) {
      addLog(`❌ ${err.message}`, 'error');
    }
  };

  const mergeTwoCarts = async (devA, devB) => {
    const cartA = deviceCarts[devA];
    const cartB = deviceCarts[devB];
    if (!cartA?.id || !cartB?.id) return addLog('❌ Both carts need items first', 'error');

    try {
      addLog(`🔀 Merging ${getDeviceName(devA)} + ${getDeviceName(devB)} carts...`, 'info');
      const result = await api.mergeCarts(cartA.id, cartB.id, DEMO_USER_ID, devA);
      setMergedCart(result.mergedCart);
      setMergeResult(result);
      setConflicts(result.conflicts);

      if (result.conflicts.length > 0) {
        addLog(`⚠️ Merge complete with ${result.conflicts.length} conflicts resolved`, 'warn');
        result.conflicts.forEach((c) => {
          addLog(`  → ${c.type} on product ${c.productId.slice(0, 8)}... resolved: ${c.resolution}`, 'conflict');
        });
      } else {
        addLog('✅ Merge complete, no conflicts!', 'success');
      }

      result.resolutions.forEach((r) => {
        addLog(`  Strategy: ${r.strategy} (${r.productId.slice(0, 8)}...)`, 'resolution');
      });

      // Refresh carts
      const carts = { ...deviceCarts };
      for (const device of DEVICES) {
        const { cart } = await api.getSession(DEMO_USER_ID, device.id);
        carts[device.id] = cart;
      }
      setDeviceCarts(carts);
    } catch (err) {
      addLog(`❌ Merge failed: ${err.message}`, 'error');
    }
  };

  const simulateConflict = async () => {
    const [devA, devB] = [DEVICES[0].id, DEVICES[1].id];
    const cartA = deviceCarts[devA];
    const cartB = deviceCarts[devB];
    if (!cartA?.id || !cartB?.id || products.length === 0) {
      return addLog('❌ Need products and carts loaded first', 'error');
    }

    const product = products[0];
    addLog('⚡ Simulating concurrent conflict...', 'info');

    // Both devices set different quantities "simultaneously"
    await api.upsertItem(cartA.id, product.id, 2, devA);
    await api.upsertItem(cartB.id, product.id, 5, devB);
    addLog(`📱 ${getDeviceName(devA)}: set ${product.name} qty=2`, 'action');
    addLog(`💻 ${getDeviceName(devB)}: set ${product.name} qty=5 (concurrent!)`, 'action');

    // Refresh display
    const { cart: updA } = await api.getSession(DEMO_USER_ID, devA);
    const { cart: updB } = await api.getSession(DEMO_USER_ID, devB);
    setDeviceCarts((prev) => ({ ...prev, [devA]: updA, [devB]: updB }));

    addLog('💡 Now click "Merge Laptop + Phone" to see conflict resolution!', 'info');
  };

  const simulateOfflineSync = async () => {
    const device = DEVICES[2];
    addLog(`📴 Simulating ${device.name} going offline...`, 'info');
    addLog(`📦 Offline: adding 3 items to ${device.name} cart`, 'action');

    if (products.length < 3) return addLog('❌ Need more products', 'error');
    const cart = deviceCarts[device.id];
    if (!cart?.id) return;

    // Add items as if offline (direct API calls, no WebSocket broadcast)
    for (const product of products.slice(0, 3)) {
      await api.upsertItem(cart.id, product.id, Math.floor(Math.random() * 3) + 1, device.id);
    }

    addLog(`📶 ${device.name} back online — syncing...`, 'info');
    const { cart: updated } = await api.getSession(DEMO_USER_ID, device.id);
    setDeviceCarts((prev) => ({ ...prev, [device.id]: updated }));
    addLog(`✅ ${device.name} synced! ${updated.items?.length || 0} items`, 'success');
  };

  const getDeviceName = (id) => DEVICES.find((d) => d.id === id)?.name || id;
  const getDeviceIcon = (id) => DEVICES.find((d) => d.id === id)?.icon || '📦';

  const activeCart = deviceCarts[activeDevice];
  const activeItems = activeCart?.items || [];

  if (loading) {
    return (
      <div className="loading">
        <div className="spinner" />
        <p>Connecting to Vector Cart server...</p>
      </div>
    );
  }

  return (
    <div className="app">
      {/* Header */}
      <header className="header">
        <div className="header-left">
          <h1><span className="logo-icon">⏱</span> Vector Cart</h1>
          <p className="subtitle">Offline-first shopping with vector clock sync</p>
        </div>
        <div className="header-right">
          <span className={`ws-badge ${wsConnected ? 'connected' : 'disconnected'}`}>
            {wsConnected ? '🟢 Live' : '🔴 Offline'}
          </span>
        </div>
      </header>

      <div className="main-grid">
        {/* Left: Device simulator */}
        <section className="panel devices-panel">
          <h2>Devices</h2>
          <div className="device-tabs">
            {DEVICES.map((d) => (
              <button
                key={d.id}
                className={`device-tab ${activeDevice === d.id ? 'active' : ''}`}
                onClick={() => setActiveDevice(d.id)}
              >
                {d.icon} {d.name}
                <span className="item-count">
                  {(deviceCarts[d.id]?.items?.filter(i => !i.deleted).length) || 0}
                </span>
              </button>
            ))}
          </div>

          <div className="cart-display">
            <div className="cart-header">
              <h3>{getDeviceIcon(activeDevice)} {getDeviceName(activeDevice)} Cart</h3>
              {activeCart?.vector_clock && (
                <code className="clock-badge">
                  VC: {JSON.stringify(activeCart.vector_clock).slice(0, 40)}...
                </code>
              )}
            </div>
            {activeItems.filter(i => !i.deleted).length === 0 ? (
              <p className="empty-cart">Cart is empty — add items below</p>
            ) : (
              <ul className="cart-items">
                {activeItems.filter(i => !i.deleted).map((item) => (
                  <li key={item.product_id} className="cart-item">
                    <div className="item-info">
                      <span className="item-name">{item.name}</span>
                      <span className="item-clock" title={JSON.stringify(item.vector_clock)}>
                        VC:{Object.values(item.vector_clock || {}).join(',')}
                      </span>
                    </div>
                    <div className="item-controls">
                      <button onClick={() => addItem({ id: item.product_id, name: item.name, price: item.price, image_url: item.image_url }, item.quantity - 1)} disabled={item.quantity <= 1}>−</button>
                      <span className="qty">{item.quantity}</span>
                      <button onClick={() => addItem({ id: item.product_id, name: item.name, price: item.price, image_url: item.image_url }, item.quantity + 1)}>+</button>
                      <button className="del-btn" onClick={() => removeItem(item.product_id, item.name)}>🗑</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Center: Products */}
        <section className="panel products-panel">
          <h2>Products</h2>
          <div className="products-grid">
            {products.map((p) => (
              <div key={p.id} className="product-card">
                <div className="product-img" style={{ background: `hsl(${p.id.charCodeAt(0) * 17 % 360},60%,15%)` }}>
                  {p.name.slice(0, 2)}
                </div>
                <div className="product-info">
                  <div className="product-name">{p.name}</div>
                  <div className="product-price">${p.price}</div>
                  <div className="product-cat">{p.category}</div>
                </div>
                <button className="add-btn" onClick={() => addItem(p)}>
                  + Add to {getDeviceName(activeDevice)}
                </button>
              </div>
            ))}
          </div>
        </section>

        {/* Right: Actions + log */}
        <section className="panel actions-panel">
          <h2>Sync Controls</h2>

          <div className="action-group">
            <h3>⚡ Demo Scenarios</h3>
            <button className="action-btn conflict" onClick={simulateConflict}>
              Simulate Concurrent Conflict
            </button>
            <button className="action-btn sync" onClick={simulateOfflineSync}>
              Simulate Offline → Sync
            </button>
          </div>

          <div className="action-group">
            <h3>🔀 Merge Carts</h3>
            {DEVICES.slice(0, -1).map((d, i) =>
              DEVICES.slice(i + 1).map((d2) => (
                <button
                  key={`${d.id}-${d2.id}`}
                  className="action-btn merge"
                  onClick={() => mergeTwoCarts(d.id, d2.id)}
                >
                  Merge {d.icon}{d.name} + {d2.icon}{d2.name}
                </button>
              ))
            )}
          </div>

          {/* Merge result */}
          {mergeResult && (
            <div className="merge-result">
              <h3>Last Merge Result</h3>
              <div className="merge-stats">
                <span>Items: {mergedCart?.items?.length || 0}</span>
                <span>Conflicts: {conflicts.length}</span>
              </div>
              {conflicts.length > 0 && (
                <div className="conflicts">
                  {conflicts.map((c, i) => (
                    <div key={i} className="conflict-item">
                      <span className="conflict-type">{c.type}</span>
                      <span className="conflict-res">{c.resolution}</span>
                      {c.quantityA && (
                        <span className="conflict-detail">
                          qty: {c.quantityA} vs {c.quantityB} → {c.resolved}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Activity log */}
          <div className="log-panel">
            <h3>Activity Log</h3>
            <div className="log-entries">
              {log.map((entry) => (
                <div key={entry.id} className={`log-entry ${entry.type}`}>
                  <span className="log-time">{entry.time}</span>
                  <span className="log-msg">{entry.msg}</span>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>

      {/* Footer: Vector Clock legend */}
      <footer className="footer">
        <div className="legend">
          <span>🔢 Vector Clocks track causality per-device</span>
          <span>⚖️ Concurrent edits → higher quantity wins</span>
          <span>🪦 Deletions use tombstones (never silently dropped)</span>
          <span>🔄 OT transforms offline ops before applying</span>
        </div>
      </footer>
    </div>
  );
}

export default App;
