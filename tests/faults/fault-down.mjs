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

async function main() {
  await checkFaultPreconditions();
  const runId = newRunId('fault-down');
  const records = [];
  const logs = [];

  try {
    // Baseline + F1a: sufficient window so recovery leads to CONFIRMED
    const { buyerToken, offerId, stockBefore } = await setupUsersAndOffer(runId, { totalQuantity: 3, pickupOffsetMs: 3_600_000 });
    const baselineKey = `f1-base-${runId}`;
    const baseline = await apiCall('/orders', {
      method: 'POST',
      token: buyerToken,
      headers: { 'Idempotency-Key': baselineKey },
      body: { offerId, quantity: 1 },
    });
    assert.equal(baseline.status, 201);
    records.push({
      scenario: 'F1_baseline',
      timestamp: new Date().toISOString(),
      requestId: baseline.requestId,
      orderId: baseline.json.data.id,
      idempotencyKey: baselineKey,
      latencyMs: baseline.latencyMs,
      attempts: 1,
      stateBefore: 'NEW',
      stateAfter: baseline.json.data.status,
      stockBefore,
      stockAfter: stockBefore - 1,
      recoveryMs: 0,
    });

    // F1b: short window offer that will pass pickupStartAt while Catalog is down
    const cutoffSetup = await setupUsersAndOffer(`${runId}-cutoff`, { totalQuantity: 2, pickupOffsetMs: 12_000 });

    logs.push('$ docker compose stop catalog-service');
    const stopRes = runCompose(['stop', 'catalog-service']);
    assert.equal(stopRes.status, 0, `Failed to stop catalog-service: ${stopRes.stderr}`);

    const downKey = `f1-down-${runId}`;
    const downOrder = await apiCall('/orders', {
      method: 'POST',
      token: buyerToken,
      headers: { 'Idempotency-Key': downKey },
      body: { offerId, quantity: 1 },
    });
    assert.equal(downOrder.status, 202, `Expected 202 while Catalog is down, got ${downOrder.status}`);
    assert.equal(downOrder.json.data.status, 'PENDING');
    const downOrderId = downOrder.json.data.id;

    // Retry same key while Catalog is still down -> must return same orderId, no duplicate order
    const downRetry = await apiCall('/orders', {
      method: 'POST',
      token: buyerToken,
      headers: { 'Idempotency-Key': downKey },
      body: { offerId, quantity: 1 },
    });
    assert.equal(downRetry.status, 202);
    assert.equal(downRetry.json.data.id, downOrderId);

    // Place order on the short-window offer while Catalog is down, then wait past cutoff
    const cutoffKey = `f1-cutoff-${runId}`;
    const cutoffOrder = await apiCall('/orders', {
      method: 'POST',
      token: cutoffSetup.buyerToken,
      headers: { 'Idempotency-Key': cutoffKey },
      body: { offerId: cutoffSetup.offerId, quantity: 1 },
    });
    assert.equal(cutoffOrder.status, 202);
    const cutoffOrderId = cutoffOrder.json.data.id;

    logs.push('Waiting 13s so short-window offer passes pickupStartAt while Catalog is down...');
    await delay(13_000);

    logs.push('$ docker compose start catalog-service');
    const startRes = runCompose(['start', 'catalog-service']);
    assert.equal(startRes.status, 0, `Failed to start catalog-service: ${startRes.stderr}`);

    const recovered = await pollOrderUntil(downOrderId, buyerToken, (o) => o.status === 'CONFIRMED', 60_000);
    const offerAfter = await apiCall(`/offers/${offerId}`);
    const stockAfter = offerAfter.json.data.remainingQuantity;
    assert.equal(stockAfter, stockBefore - 2, 'Expected stock decreased once for baseline and once for recovered order');

    records.push({
      scenario: 'F1_catalog_down_recover_confirmed',
      timestamp: new Date().toISOString(),
      requestId: downOrder.requestId,
      orderId: downOrderId,
      idempotencyKey: downKey,
      latencyMs: downOrder.latencyMs,
      attempts: 2,
      stateBefore: 'PENDING',
      stateAfter: recovered.order.status,
      stockBefore: stockBefore - 1,
      stockAfter,
      recoveryMs: recovered.recoveryMs,
    });

    const cutoffRecovered = await pollOrderUntil(cutoffOrderId, cutoffSetup.buyerToken, (o) => o.status === 'FAILED', 60_000);
    assert.equal(cutoffRecovered.order.failure?.code, 'OFFER_NOT_AVAILABLE');
    records.push({
      scenario: 'F1_catalog_down_past_cutoff_failed',
      timestamp: new Date().toISOString(),
      requestId: cutoffOrder.requestId,
      orderId: cutoffOrderId,
      idempotencyKey: cutoffKey,
      latencyMs: cutoffOrder.latencyMs,
      attempts: 2,
      stateBefore: 'PENDING',
      stateAfter: cutoffRecovered.order.status,
      stockBefore: cutoffSetup.stockBefore,
      stockAfter: cutoffSetup.stockBefore,
      recoveryMs: cutoffRecovered.recoveryMs,
    });
  } finally {
    logs.push('$ docker compose start catalog-service (finally restore)');
    const restore = runCompose(['start', 'catalog-service']);
    logs.push(`restore exit=${restore.status}`);
    const dir = await writeEvidence(runId, 'fault-down', records, logs);
    console.log(`Evidence written to ${dir}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
