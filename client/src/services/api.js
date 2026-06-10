const BASE = import.meta.env.VITE_API_URL || 'http://localhost:3001/api';

async function req(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

export const api = {
  getProducts: () => req('GET', '/carts/products/all'),
  getSession: (userId, deviceId) => req('POST', '/carts/session', { userId, deviceId }),
  getUserCarts: (userId) => req('GET', `/carts/user/${userId}`),
  getCart: (cartId) => req('GET', `/carts/${cartId}`),
  upsertItem: (cartId, productId, quantity, deviceId) =>
    req('PUT', `/carts/${cartId}/items`, { productId, quantity, deviceId }),
  deleteItem: (cartId, productId, deviceId) =>
    req('DELETE', `/carts/${cartId}/items/${productId}`, { deviceId }),
  mergeCarts: (cartAId, cartBId, userId, deviceId) =>
    req('POST', '/carts/merge', { cartAId, cartBId, userId, deviceId }),
  syncOffline: (userId, deviceId, offlineCart, sinceSequence) =>
    req('POST', '/carts/sync', { userId, deviceId, offlineCart, sinceSequence }),
  getOps: (cartId, since) => req('GET', `/carts/${cartId}/ops?since=${since || 0}`),
};
