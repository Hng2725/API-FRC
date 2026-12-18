import assert from 'node:assert/strict';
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
  waitForCatalogHealthy,
} from './fault-helpers.mjs';

async function main() {
  await checkFaultPreconditions();
  const runId = newRunId('fault-delay');
  const records = [];
  const logs = [];

  const since = new Date().toISOString();
  await runFaultExperiment({ runId, scenarioName: 'fault-delay', records, logs,
    restore: () => restoreCatalog(logs),
    execute: async () => {
      const { buyerToken, offerId, stockBefore } = await setupUsersAndOffer(runId, { totalQuantity: 3, pickupOffsetMs: 3_600_000 });

      logs.push('$ docker compose -f docker-compose.yml -f compose.fault-delay.yml up -d --no-deps catalog-service');
      const enableFault = await runCompose(['-f', 'docker-compose.yml', '-f', 'compose.fault-delay.yml', 'up', '-d', '--no-deps', 'catalog-service']);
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

      // Observe committed allocation while Order is still uncertain, before restoring.
      const stockWhilePending = await readStock(offerId);
      const pendingObservation = await apiCall('/orders/' + orderId, { token: buyerToken });
      assert.equal(pendingObservation.status, 200);
      assert.equal(pendingObservation.json.data.status, 'PENDING');
      assert.equal(stockWhilePending, stockBefore - 1, 'Allocation must be committed before recovery');
      const pendingObservedAt = new Date().toISOString();
      const attemptLog = await measureAttempts(since, orderRes, orderId);

      // Disable delay fault keeping volume intact
      const restoreStartedAt = Date.now();
      logs.push('$ docker compose -f docker-compose.yml up -d --no-deps catalog-service');
      const disableFault = await runCompose(['-f', 'docker-compose.yml', 'up', '-d', '--no-deps', 'catalog-service']);
      assert.equal(disableFault.status, 0, `Failed to restore catalog-service: ${disableFault.stderr}`);
      await waitForCatalogHealthy();

      const recovered = await pollOrderUntil(orderId, buyerToken, (o) => o.status === 'CONFIRMED', 60_000, restoreStartedAt);

      // Replay same key must return same orderId (200)
      const replay = await apiCall('/orders', {
        method: 'POST',
        token: buyerToken,
        headers: { 'Idempotency-Key': delayKey },
        body: { offerId, quantity: 1 },
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.json.data.id, orderId);

      const stockAfter = await readStock(offerId);
      assert.equal(stockAfter, stockBefore - 1, 'Expected exactly one allocation despite retry');

      records.push({
        scenario: 'F2_post_commit_delay_3000ms',
        timestamp: new Date().toISOString(),
        requestId: orderRes.requestId,
        orderId,
        idempotencyKey: delayKey,
        latencyMs: orderRes.latencyMs,
        attempts: attemptLog.length,
        attemptScope: 'initial_request_order_to_catalog',
        attemptLog,
        stockWhilePending,
        pendingObservedAt,
        pendingStatus: pendingObservation.json.data.status,
        stateBefore: 'PENDING',
        stateAfter: recovered.order.status,
        stockBefore,
        stockAfter,
        restoreStartedAt: new Date(restoreStartedAt).toISOString(),
        recoveryMs: recovered.recoveryMs,
      });
    },
  });
}

main().catch((err) => {
  console.error(redactSecrets(err instanceof Error ? err.message : 'Fault experiment failed'));
  process.exitCode = 1;
});
