import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import {
  apiCall,
  checkFaultPreconditions,
  newRunId,
  pollOrderUntil,
  runCompose,
  setupUsersAndOffer,
  runFaultExperiment,
  redactSecrets,
  measureAttempts,
  readStock,
  restoreCatalog,
} from './fault-helpers.mjs';

async function main() {
  await checkFaultPreconditions();
  const runId = newRunId('fault-down');
  const records = [];
  const logs = [];

  const since = new Date().toISOString();
  await runFaultExperiment({ runId, scenarioName: 'fault-down', records, logs,
    restore: () => restoreCatalog(logs),
    execute: async () => {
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
      const baselineStockAfter = await readStock(offerId);
      assert.equal(baselineStockAfter, stockBefore - 1);
      const baselineAttempts = await measureAttempts(since, baseline, baseline.json.data.id);
      records.push({
        scenario: 'F1_baseline',
        timestamp: new Date().toISOString(),
        requestId: baseline.requestId,
        orderId: baseline.json.data.id,
        idempotencyKey: baselineKey,
        latencyMs: baseline.latencyMs,
        attempts: baselineAttempts.length,
        attemptScope: 'initial_request_order_to_catalog',
        attemptLog: baselineAttempts,
        stateBefore: 'NEW',
        stateAfter: baseline.json.data.status,
        stockBefore,
        stockAfter: baselineStockAfter,
        recoveryMs: 0,
      });

      // F1b: short window offer that will pass pickupStartAt while Catalog is down
      const cutoffSetup = await setupUsersAndOffer(`${runId}-cutoff`, { totalQuantity: 2, pickupOffsetMs: 12_000 });

      logs.push('$ docker compose stop catalog-service');
      const stopRes = await runCompose(['stop', 'catalog-service']);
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
      assert.equal(cutoffOrder.json.data.status, 'PENDING');
      const cutoffOrderId = cutoffOrder.json.data.id;

      logs.push('Waiting 13s so short-window offer passes pickupStartAt while Catalog is down...');
      await delay(13_000);

      const downAttempts = await measureAttempts(since, downOrder, downOrderId);
      const cutoffAttempts = await measureAttempts(since, cutoffOrder, cutoffOrderId);
      const restoreStartedAt = Date.now();
      logs.push('$ docker compose start catalog-service');
      const startRes = await runCompose(['start', 'catalog-service']);
      assert.equal(startRes.status, 0, `Failed to start catalog-service: ${startRes.stderr}`);

      const recovered = await pollOrderUntil(downOrderId, buyerToken, (o) => o.status === 'CONFIRMED', 60_000, restoreStartedAt);
      const stockAfter = await readStock(offerId);
      assert.equal(stockAfter, stockBefore - 2, 'Expected stock decreased once for baseline and once for recovered order');

      records.push({
        scenario: 'F1_catalog_down_recover_confirmed',
        timestamp: new Date().toISOString(),
        requestId: downOrder.requestId,
        orderId: downOrderId,
        idempotencyKey: downKey,
        latencyMs: downOrder.latencyMs,
        attempts: downAttempts.length,
        attemptScope: 'initial_request_order_to_catalog',
        attemptLog: downAttempts,
        stateBefore: 'PENDING',
        stateAfter: recovered.order.status,
        stockBefore: baselineStockAfter,
        stockAfter,
        restoreStartedAt: new Date(restoreStartedAt).toISOString(),
        recoveryMs: recovered.recoveryMs,
      });

      const cutoffRecovered = await pollOrderUntil(cutoffOrderId, cutoffSetup.buyerToken, (o) => o.status === 'FAILED', 60_000, restoreStartedAt);
      assert.equal(cutoffRecovered.order.failure?.code, 'OFFER_NOT_AVAILABLE');
      const cutoffStockAfter = await readStock(cutoffSetup.offerId);
      assert.equal(cutoffStockAfter, cutoffSetup.stockBefore, 'No allocation after cutoff');
      records.push({
        scenario: 'F1_catalog_down_past_cutoff_failed',
        timestamp: new Date().toISOString(),
        requestId: cutoffOrder.requestId,
        orderId: cutoffOrderId,
        idempotencyKey: cutoffKey,
        latencyMs: cutoffOrder.latencyMs,
        attempts: cutoffAttempts.length,
        attemptScope: 'initial_request_order_to_catalog',
        attemptLog: cutoffAttempts,
        stateBefore: 'PENDING',
        stateAfter: cutoffRecovered.order.status,
        stockBefore: cutoffSetup.stockBefore,
        stockAfter: cutoffStockAfter,
        restoreStartedAt: new Date(restoreStartedAt).toISOString(),
        recoveryMs: cutoffRecovered.recoveryMs,
      });
    },
  });
}

main().catch((err) => {
  console.error(redactSecrets(err instanceof Error ? err.message : 'Fault experiment failed'));
  process.exitCode = 1;
});
