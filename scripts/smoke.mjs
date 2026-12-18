import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import YAML from 'yaml';

const origin = process.env.BASE_URL ?? 'http://localhost:8080';
const evidence = new URL('../tests/evidence/hung-g1/', import.meta.url);
const stateFile = new URL('smoke-state.json', evidence);
const results = [];
// No automatic retries: POST/registration must not be repeated after an unknown transport outcome.
async function call(path, status, { method = 'GET', token, body, key } = {}) {
  const start = performance.now();
  const response = await fetch(new URL(path, origin), {
    method,
    signal: AbortSignal.timeout(7000),
    headers: { ...(key ? { 'Idempotency-Key': key } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${path}: ${text}`);
  results.push({ method, path, status: response.status, latencyMs: Math.round(performance.now() - start), requestId: response.headers.get('x-request-id') });
  return response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text;
}
const password = 'SmokePass123!';
await mkdir(evidence, { recursive: true });
if (process.argv.includes('--verify-persistence')) {
  const state = JSON.parse(await readFile(stateFile, 'utf8'));
  const login = await call('/api/v1/auth/login', 200, { method: 'POST', body: { email: state.email, password } });
  const profile = await call('/api/v1/users/me', 200, { token: login.data.accessToken });
  assert.equal(profile.data.id, state.id); assert.equal(profile.data.displayName, state.displayName);
  await writeFile(new URL('persistence.json', evidence), JSON.stringify({ timestamp: new Date().toISOString(), passed: true, checks: results }, null, 2));
  console.log('PASS: identity user/password/profile persisted across restart.');
} else {
  await call('/health', 200);
  assert.match(await call('/docs/', 200), /swagger-ui/i);
  const specs = {};
  for (const name of ['identity','catalog','order']) {
    specs[name] = YAML.parse(await call(`/openapi/${name}.yaml`, 200));
    assert.equal(specs[name].openapi, '3.0.3');
  }
  await call('/api/v1/users/me', 401);
  const email = `${randomUUID()}@example.net`;
  const registration = { email, password, displayName: 'Smoke buyer', accountType: 'BUYER' };
  const user = await call('/api/v1/auth/register', 201, { method: 'POST', body: registration });
  assert.deepEqual(user.data.roles, ['BUYER']); assert.equal(user.data.passwordHash, undefined);
  await call('/api/v1/auth/register', 409, { method: 'POST', body: { ...registration, email: ` ${email.toUpperCase()} ` } });
  const login = await call('/api/v1/auth/login', 200, { method: 'POST', body: { email, password } });
  assert.equal(login.data.expiresIn, 3600);
  const token = login.data.accessToken;
  await call('/api/v1/users/me', 200, { token });
  const displayName = 'API smoke persisted profile';
  await call('/api/v1/users/me', 200, { method: 'PATCH', token, body: { displayName } });
  await call('/api/v1/users/me', 400, { method: 'PATCH', token, body: { roles: ['MERCHANT'] } });
  await call('/api/v1/offers', 403, { method: 'POST', token, body: {} });
  const offers = await call('/api/v1/offers', 200);
  assert.ok(Array.isArray(offers.data));
  assert.ok(offers.data.every(offer => offer.status === 'PUBLISHED'));
  assert.equal(offers.meta.page, 1); assert.equal(offers.meta.pageSize, 20);

  const merchantRegistration = { email: `${randomUUID()}@example.net`, password, displayName: 'Smoke merchant', accountType: 'MERCHANT' };
  const merchant = await call('/api/v1/auth/register', 201, { method: 'POST', body: merchantRegistration });
  assert.deepEqual(merchant.data.roles, ['BUYER', 'MERCHANT']);
  const merchantLogin = await call('/api/v1/auth/login', 200, { method: 'POST', body: { email: merchantRegistration.email, password } });
  const merchantToken = merchantLogin.data.accessToken;
  // Exercise the exact example that Swagger presents, including its refreshed time window.
  const example = specs.catalog.components.schemas.OfferInput.example;
  assert.ok(example && typeof example === 'object', 'Catalog must provide an editable offer example.');
  assert.ok(Date.parse(example.pickupStartAt) > Date.now(), 'Reloaded Swagger example must have a future pickup window.');
  const created = await call('/api/v1/offers', 201, { method: 'POST', token: merchantToken, body: { ...example, title: `[Smoke] ${randomUUID()}` } });
  const offerId = created.data.id;
  assert.equal(created.data.status, 'DRAFT'); assert.equal(created.data.merchantId, merchant.data.id);
  await call(`/api/v1/offers/${offerId}`, 404);
  const patched = await call(`/api/v1/offers/${offerId}`, 200, { method: 'PATCH', token: merchantToken, body: { price: 28000, totalQuantity: 3 } });
  assert.equal(patched.data.price, 28000); assert.equal(patched.data.remainingQuantity, 3);
  const published = await call(`/api/v1/offers/${offerId}/publication`, 200, { method: 'PUT', token: merchantToken, body: {} });
  assert.equal(published.data.status, 'PUBLISHED');
  const detail = await call(`/api/v1/offers/${offerId}`, 200);
  assert.equal(detail.data.id, offerId); assert.equal(detail.data.price, 28000);
  const immutable = await call(`/api/v1/offers/${offerId}`, 409, { method: 'PATCH', token: merchantToken, body: { price: 25000 } });
  assert.equal(immutable.error.code, 'OFFER_IMMUTABLE');
  const emptyOrders = await call('/api/v1/orders', 200, { token });
  assert.deepEqual(emptyOrders.data, []);
  const orderBody = { offerId, quantity: 1 };
  await call('/api/v1/orders', 400, { method: 'POST', token, body: orderBody });
  const key = 'smoke-' + randomUUID();
  const order = await call('/api/v1/orders', 201, { method: 'POST', token, key, body: orderBody });
  assert.equal(order.data.status, 'CONFIRMED');
  assert.equal(order.data.buyerId, user.data.id);
  assert.equal(order.data.snapshot.totalPrice, 28000);
  const orderId = order.data.id;
  const replay = await call('/api/v1/orders', 200, { method: 'POST', token, key, body: orderBody });
  assert.equal(replay.data.id, orderId);
  assert.equal((await call('/api/v1/orders', 409, { method: 'POST', token, key, body: { offerId, quantity: 2 } })).error.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal((await call('/api/v1/offers/' + offerId, 200)).data.remainingQuantity, 2);
  assert.equal((await call('/api/v1/orders/' + orderId, 200, { token })).data.id, orderId);
  await call('/api/v1/orders/' + orderId, 404, { token: merchantToken });
  await call('/api/v1/orders/' + orderId + '/cancellation', 404, { method: 'PUT', token: merchantToken, body: {} });
  assert.equal((await call('/api/v1/orders/' + orderId + '/pickup', 409, { method: 'PUT', token, body: {} })).error.code, 'OUTSIDE_PICKUP_WINDOW');
  assert.equal((await call('/api/v1/orders/' + orderId + '/cancellation', 200, { method: 'PUT', token, body: {} })).data.status, 'CANCELLED');
  assert.equal((await call('/api/v1/orders/' + orderId + '/cancellation', 200, { method: 'PUT', token, body: {} })).data.status, 'CANCELLED');
  assert.equal((await call('/api/v1/offers/' + offerId, 200)).data.remainingQuantity, 3);
  assert.equal((await call('/api/v1/orders/' + orderId + '/pickup', 409, { method: 'PUT', token, body: {} })).error.code, 'CANNOT_PICKUP');
  assert.equal((await call('/api/v1/orders', 200, { method: 'POST', token, key, body: orderBody })).data.status, 'CANCELLED');
  const ownOrders = await call('/api/v1/orders', 200, { token });
  assert.equal(ownOrders.meta.total, 1);
  assert.ok(ownOrders.data.every(item => item.buyerId === user.data.id));
  await call('/internal/reservations/test', 404, { method: 'PUT', body: {} });
  await writeFile(stateFile, JSON.stringify({ id: user.data.id, email, displayName }, null, 2));
  await writeFile(new URL('smoke.json', evidence), JSON.stringify({ timestamp: new Date().toISOString(), passed: true, checks: results }, null, 2));
  console.log(`PASS: ${results.length} live Gateway/Identity/Catalog/Order/docs checks. No tokens or passwords were recorded.`);
}
