import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const BASE_URL = (process.env.GATEWAY_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
const API_URL = `${BASE_URL}/api/v1`;
const PASSWORD = process.env.DEMO_PASSWORD ?? 'DemoPass123!';

async function api(path, { method = 'GET', token, headers = {}, body } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: reqHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, headers: res.headers, json };
}

async function checkGatewayReady() {
  try {
    const res = await fetch(`${BASE_URL}/health`);
    if (!res.ok) {
      throw new Error(`Gateway /health returned ${res.status}`);
    }
  } catch (error) {
    console.error(`Precondition failed: Gateway is not reachable at ${BASE_URL}. Start the stack with "docker compose up --build" first.`);
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

async function registerAndLogin(email, displayName, accountType) {
  const reg = await api('/auth/register', {
    method: 'POST',
    body: { email, password: PASSWORD, displayName, accountType },
  });
  assert.equal(reg.status, 201, `Register ${email} failed: ${JSON.stringify(reg.json)}`);
  const login = await api('/auth/login', {
    method: 'POST',
    body: { email, password: PASSWORD },
  });
  assert.equal(login.status, 200, `Login ${email} failed: ${JSON.stringify(login.json)}`);
  return { token: login.json.data.accessToken, user: login.json.data.user };
}

async function main() {
  await checkGatewayReady();
  const runId = `${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
  console.log(`Running E2E Gateway suite (runId=${runId}) against ${API_URL}`);

  // 1. Register external-domain buyer, second buyer, and merchant (who also has BUYER role)
  const buyerA = await registerAndLogin(`buyer.a.${runId}@gmail.com`, `Buyer A ${runId}`, 'BUYER');
  const buyerB = await registerAndLogin(`buyer.b.${runId}@yahoo.com`, `Buyer B ${runId}`, 'BUYER');
  const merchant = await registerAndLogin(`merchant.${runId}@gmail.com`, `Merchant ${runId}`, 'MERCHANT');
  assert.ok(merchant.user.roles.includes('BUYER'), 'Merchant must also have BUYER role');

  // 2. Merchant creates and publishes offer for cancel + stock restore + race tests
  const now = Date.now();
  const offerRes = await api('/offers', {
    method: 'POST',
    token: merchant.token,
    body: {
      title: `E2E Cancel Offer ${runId}`,
      description: 'Created by e2e-gateway.mjs',
      originalPrice: 50000,
      price: 25000,
      totalQuantity: 2,
      saleStartAt: new Date(now - 60_000).toISOString(),
      pickupStartAt: new Date(now + 3_600_000).toISOString(),
      pickupEndAt: new Date(now + 7_200_000).toISOString(),
    },
  });
  assert.equal(offerRes.status, 201, `Create offer failed: ${JSON.stringify(offerRes.json)}`);
  const offerId = offerRes.json.data.id;

  const pubRes = await api(`/offers/${offerId}/publication`, {
    method: 'PUT',
    token: merchant.token,
    body: {},
  });
  assert.equal(pubRes.status, 200, `Publish offer failed: ${JSON.stringify(pubRes.json)}`);

  // 3. Buyer A places order + replay same key + reuse key with different body
  const keyA = `e2e-a-${runId}`;
  const placeA = await api('/orders', {
    method: 'POST',
    token: buyerA.token,
    headers: { 'Idempotency-Key': keyA },
    body: { offerId, quantity: 1 },
  });
  assert.equal(placeA.status, 201, `Expected 201 CONFIRMED: ${JSON.stringify(placeA.json)}`);
  const orderAId = placeA.json.data.id;
  assert.equal(placeA.json.data.status, 'CONFIRMED');

  const replayA = await api('/orders', {
    method: 'POST',
    token: buyerA.token,
    headers: { 'Idempotency-Key': keyA },
    body: { offerId, quantity: 1 },
  });
  assert.equal(replayA.status, 200);
  assert.equal(replayA.json.data.id, orderAId);

  const reuseWrongBody = await api('/orders', {
    method: 'POST',
    token: buyerA.token,
    headers: { 'Idempotency-Key': keyA },
    body: { offerId, quantity: 2 },
  });
  assert.equal(reuseWrongBody.status, 409);
  assert.equal(reuseWrongBody.json.error.code, 'IDEMPOTENCY_KEY_REUSED');

  // 4. Wrong owner cannot view, cancel, or pickup Buyer A's order (BR02 -> 404)
  const getWrong = await api(`/orders/${orderAId}`, { token: buyerB.token });
  assert.equal(getWrong.status, 404);
  const cancelWrong = await api(`/orders/${orderAId}/cancellation`, { method: 'PUT', token: buyerB.token, body: {} });
  assert.equal(cancelWrong.status, 404);
  const pickupWrong = await api(`/orders/${orderAId}/pickup`, { method: 'PUT', token: buyerB.token, body: {} });
  assert.equal(pickupWrong.status, 404);

  // 5. Last-item race between Buyer B and Merchant (acting as BUYER) for the remaining 1 unit
  const [raceB, raceM] = await Promise.all([
    api('/orders', {
      method: 'POST',
      token: buyerB.token,
      headers: { 'Idempotency-Key': `race-b-${runId}` },
      body: { offerId, quantity: 1 },
    }),
    api('/orders', {
      method: 'POST',
      token: merchant.token,
      headers: { 'Idempotency-Key': `race-m-${runId}` },
      body: { offerId, quantity: 1 },
    }),
  ]);
  const raceStatuses = [raceB.status, raceM.status].sort((a, b) => a - b);
  assert.deepEqual(raceStatuses, [201, 409], `Expected one 201 and one 409 in last-item race, got ${JSON.stringify([raceB, raceM])}`);

  // 6. Buyer A cancels orderAId -> stock restored by 1 (remainingQuantity becomes 1)
  const cancelA = await api(`/orders/${orderAId}/cancellation`, {
    method: 'PUT',
    token: buyerA.token,
    body: {},
  });
  assert.equal(cancelA.status, 200);
  assert.equal(cancelA.json.data.status, 'CANCELLED');

  const offerAfterCancel = await api(`/offers/${offerId}`);
  assert.equal(offerAfterCancel.status, 200);
  assert.equal(offerAfterCancel.json.data.remainingQuantity, 1);

  // 7. Separate offer for pickup flow: pickupStartAt ~20s in the future, place now, wait, then pickup
  const pickupOfferStart = Date.now();
  const pickupOfferRes = await api('/offers', {
    method: 'POST',
    token: merchant.token,
    body: {
      title: `E2E Pickup Offer ${runId}`,
      originalPrice: 40000,
      price: 20000,
      totalQuantity: 1,
      saleStartAt: new Date(pickupOfferStart - 5_000).toISOString(),
      pickupStartAt: new Date(pickupOfferStart + 20_000).toISOString(),
      pickupEndAt: new Date(pickupOfferStart + 120_000).toISOString(),
    },
  });
  assert.equal(pickupOfferRes.status, 201);
  const pickupOfferId = pickupOfferRes.json.data.id;
  await api(`/offers/${pickupOfferId}/publication`, { method: 'PUT', token: merchant.token, body: {} });

  const pickupOrderRes = await api('/orders', {
    method: 'POST',
    token: buyerA.token,
    headers: { 'Idempotency-Key': `pickup-${runId}` },
    body: { offerId: pickupOfferId, quantity: 1 },
  });
  assert.equal(pickupOrderRes.status, 201);
  const pickupOrderId = pickupOrderRes.json.data.id;

  const waitMs = Math.max(0, pickupOfferStart + 21_000 - Date.now());
  console.log(`Waiting ${Math.round(waitMs / 1000)}s for pickup window to open...`);
  await delay(waitMs);

  const pickupRes = await api(`/orders/${pickupOrderId}/pickup`, {
    method: 'PUT',
    token: buyerA.token,
    body: {},
  });
  assert.equal(pickupRes.status, 200);
  assert.equal(pickupRes.json.data.status, 'PICKED_UP');

  console.log('E2E Gateway suite passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
