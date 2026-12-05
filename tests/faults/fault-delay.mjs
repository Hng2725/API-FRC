import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import {
  apiCall,
  checkFaultPreconditions,
  newRunId,
  pollOrderUntil,
  runCompose,
  setupUsersAndOffer,
  writeEvidence,
} from './fault-helpers.mjs';

async function waitForCatalogHealthy(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await apiCall('/offers?page=1&pageSize=1');
      if (res.status === 200) return;
    } catch {
      // Transient connection error while catalog-service restarts
    }
    await delay(1000);
  }
  throw new Error('Catalog did not become healthy via Gateway in time.');
}

async function main() {
  await checkFaultPreconditions();
  const runId = newRunId('fault-delay');
  const records = [];
  const logs = [];

  try {
    const { buyerToken, offerId, stockBefore } = await setupUsersAndOffer(runId, { totalQuantity: 3, pickupOffsetMs: 3_600_000 });

    logs.push('$ docker compose -f docker-compose.yml -f compose.fault-delay.yml up -d --no-deps catalog-service');
    const enableFault = runCompose(['-f', 'docker-compose.yml', '-f', 'compose.fault-delay.yml', 'up', '-d', '--no-deps', 'catalog-service']);
    assert.equal(enableFault.status, 0, `Failed to enable delay fault: ${enableFault.stderr}`);
    await waitForCatalogHealthy();

    const delayKey = `f2-delay-${runId}`;
    const orderRes = await apiCall('/orders', {
      method: 'POST',
      token: buyerToken,
      headers: { 'Idempotency-Key': delayKey },
      body: { offerId, quantity: 1 },
    });
    assert.equal(orderRes.status, 202, `Expected 202 PENDING on post-commit delay, got ${orderRes.status}`);
    assert.equal(orderRes.json.data.status, 'PENDING');
    const orderId = orderRes.json.data.id;

    // Disable delay fault keeping volume intact
    logs.push('$ docker compose -f docker-compose.yml up -d --no-deps catalog-service');
    const disableFault = runCompose(['-f', 'docker-compose.yml', 'up', '-d', '--no-deps', 'catalog-service']);
    assert.equal(disableFault.status, 0, `Failed to restore catalog-service: ${disableFault.stderr}`);
    await waitForCatalogHealthy();

    const recovered = await pollOrderUntil(orderId, buyerToken, (o) => o.status === 'CONFIRMED', 60_000);

    // Replay same key must return same orderId (200)
    const replay = await apiCall('/orders', {
      method: 'POST',
      token: buyerToken,
      headers: { 'Idempotency-Key': delayKey },
      body: { offerId, quantity: 1 },
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.data.id, orderId);

    const offerAfter = await apiCall(`/offers/${offerId}`);
    const stockAfter = offerAfter.json.data.remainingQuantity;
    assert.equal(stockAfter, stockBefore - 1, 'Expected exactly one allocation despite retry');

    records.push({
      scenario: 'F2_post_commit_delay_3000ms',
      timestamp: new Date().toISOString(),
      requestId: orderRes.requestId,
      orderId,
      idempotencyKey: delayKey,
      latencyMs: orderRes.latencyMs,
      attempts: 2,
      stateBefore: 'PENDING',
      stateAfter: recovered.order.status,
      stockBefore,
      stockAfter,
      recoveryMs: recovered.recoveryMs,
    });
  } finally {
    logs.push('$ docker compose -f docker-compose.yml up -d --no-deps catalog-service (finally restore)');
    const restore = runCompose(['-f', 'docker-compose.yml', 'up', '-d', '--no-deps', 'catalog-service']);
    logs.push(`restore exit=${restore.status}`);
    const dir = await writeEvidence(runId, 'fault-delay', records, logs);
    console.log(`Evidence written to ${dir}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
