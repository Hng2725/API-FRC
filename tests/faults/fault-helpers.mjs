import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const BASE_URL = (process.env.GATEWAY_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
export const API_URL = `${BASE_URL}/api/v1`;
export const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'DemoPass123!';
export const COMPOSE_PROJECT_NAME = process.env.COMPOSE_PROJECT_NAME ?? 'api-frc';

export async function runCompose(args, timeoutMs = 120_000) {
  return await new Promise((resolve, reject) => {
    const child = spawn('docker', ['compose', ...args], { env: process.env, windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('Docker Compose timed out')); }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (status) => { clearTimeout(timer); resolve({ status: status ?? 1, stdout, stderr }); });
  });
}

export async function checkFaultPreconditions() {
  const dockerCheck = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  if (dockerCheck.status !== 0) {
    throw new Error(`Docker Engine is not running or inaccessible: ${dockerCheck.stderr || dockerCheck.stdout}`);
  }
  const gwRes = await fetch(`${BASE_URL}/health`, { signal: AbortSignal.timeout(10_000), headers: { Connection: "close" } }).catch((err) => {
    throw new Error(`Gateway is not reachable at ${BASE_URL}: ${err instanceof Error ? err.message : String(err)}`);
  });
  await gwRes.text();
  if (!gwRes.ok) {
    throw new Error(`Gateway /health returned HTTP ${gwRes.status}`);
  }
}

export async function apiCall(pathname, { method = 'GET', token, headers = {}, body } = {}) {
  const reqHeaders = { Connection: "close", ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';
  const start = Date.now();
  const res = await fetch(`${API_URL}${pathname}`, {
    method,
    signal: AbortSignal.timeout(10_000),
    headers: reqHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const latencyMs = Date.now() - start;
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return {
    status: res.status,
    requestId: res.headers.get('x-request-id') ?? json?.meta?.requestId ?? null,
    latencyMs,
    json,
  };
}

export async function setupUsersAndOffer(runId, { totalQuantity = 3, pickupOffsetMs = 3_600_000 } = {}) {
  const buyerEmail = `fault.buyer.${runId}@gmail.com`;
  const merchantEmail = `fault.merchant.${runId}@gmail.com`;

  await apiCall('/auth/register', { method: 'POST', body: { email: buyerEmail, password: DEMO_PASSWORD, displayName: 'Fault Buyer', accountType: 'BUYER' } });
  await apiCall('/auth/register', { method: 'POST', body: { email: merchantEmail, password: DEMO_PASSWORD, displayName: 'Fault Merchant', accountType: 'MERCHANT' } });

  const buyerLogin = await apiCall('/auth/login', { method: 'POST', body: { email: buyerEmail, password: DEMO_PASSWORD } });
  const merchantLogin = await apiCall('/auth/login', { method: 'POST', body: { email: merchantEmail, password: DEMO_PASSWORD } });
  const buyerToken = buyerLogin.json?.data?.accessToken;
  const merchantToken = merchantLogin.json?.data?.accessToken;
  if (!buyerToken || !merchantToken) {
    throw new Error('Failed to obtain buyer/merchant tokens for fault experiment.');
  }

  const now = Date.now();
  const offerRes = await apiCall('/offers', {
    method: 'POST',
    token: merchantToken,
    body: {
      title: `Fault Offer ${runId}`,
      originalPrice: 50000,
      price: 25000,
      totalQuantity,
      saleStartAt: new Date(now - 60_000).toISOString(),
      pickupStartAt: new Date(now + pickupOffsetMs).toISOString(),
      pickupEndAt: new Date(now + pickupOffsetMs + 3_600_000).toISOString(),
    },
  });
  if (offerRes.status !== 201) {
    throw new Error(`Failed to create offer: ${JSON.stringify(offerRes.json)}`);
  }
  const offerId = offerRes.json.data.id;
  const pubRes = await apiCall(`/offers/${offerId}/publication`, { method: 'PUT', token: merchantToken, body: {} });
  if (pubRes.status !== 200) {
    throw new Error(`Failed to publish offer: ${JSON.stringify(pubRes.json)}`);
  }
  return { buyerToken, merchantToken, offerId, stockBefore: await readStock(offerId) };
}

export async function pollOrderUntil(orderId, buyerToken, predicate, timeoutMs = 60_000, restoreStartedAt = Date.now()) {
  const deadline = restoreStartedAt + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await apiCall(`/orders/${orderId}`, { token: buyerToken });
      if (res.status === 200 && predicate(res.json.data)) {
        return { order: res.json.data, recoveryMs: Date.now() - restoreStartedAt };
      }
    } catch {
      // Transient connection error while services restart
    }
    await delay(1000);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for order ${orderId} to reach expected state.`);
}

export function redactSecrets(text) {
  return text
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]')
    .replace(/"(accessToken|password|serviceToken|refreshToken)"\s*:\s*"[^"]+"/gi, '"$1":"[REDACTED]"')
    .replace(/(X-Service-Token|SERVICE_TOKEN|JWT_SECRET)[=:]\s*[^\s"']+/gi, '$1=[REDACTED]');
}

export async function writeEvidence(runId, scenarioName, records, commandLog, outcome) {
  const dir = path.join(process.cwd(), 'tests', 'evidence', runId);
  await mkdir(dir, { recursive: true });
  const summaryPath = path.join(dir, `${scenarioName}.summary.json`);
  // Invalidate any previous outcome before touching artifacts for this run.
  await unlink(summaryPath).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  await writeFile(path.join(dir, `${scenarioName}.json`), redactSecrets(JSON.stringify(records, null, 2)), 'utf8');

  const headers = [
    'scenario',
    'timestamp',
    'requestId',
    'orderId',
    'idempotencyKey',
    'latencyMs',
    'attempts',
    'stateBefore',
    'stateAfter',
    'stockBefore',
    'stockAfter',
    'recoveryMs',
  ];
  const csvRows = [
    headers.join(','),
    ...records.map((r) => headers.map((h) => JSON.stringify(r[h] ?? '')).join(',')),
  ];
  await writeFile(path.join(dir, `${scenarioName}.csv`), csvRows.join('\n'), 'utf8');
  await writeFile(path.join(dir, `${scenarioName}.log`), redactSecrets(commandLog.join('\n')), 'utf8');
  // The outcome is the publication marker: expose it only after all artifacts exist.
  const temporarySummary = summaryPath + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporarySummary, redactSecrets(JSON.stringify(outcome, null, 2)), { encoding: 'utf8', flag: 'wx' });
    await rename(temporarySummary, summaryPath);
  } finally {
    await unlink(temporarySummary).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  }
  return dir;
}

export function newRunId(prefix) {
  return `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 6)}`;
}

// Only Order service logs are supplied. operationId excludes Gateway's public hop.
export function parseAttemptLogs(text, requestId, orderId) {
  if (!requestId || !orderId) throw new Error('Missing request/order correlation for attempts');
  const attempts = text.split(/\r?\n/).flatMap((line) => {
    try {
      const row = JSON.parse(line);
      return row.event === 'upstream_attempt' && row.requestId === requestId && row.operationId === orderId && Number.isInteger(row.attempt) && row.attempt > 0
        ? [{ requestId: row.requestId, operationId: row.operationId, attempt: row.attempt, statusCode: row.statusCode, failure: row.failure, latencyMs: row.latencyMs }] : [];
    } catch { return []; }
  });
  if (!attempts.length) throw new Error('No correlated Order attempt logs for ' + requestId + '/' + orderId);
  return attempts;
}

export async function measureAttempts(since, response, orderId) {
  const result = await runCompose(['logs', '--no-color', '--no-log-prefix', '--since', since, 'order-service']);
  if (result.status !== 0) throw new Error('Could not read Order attempt logs');
  return parseAttemptLogs(result.stdout, response.requestId, orderId);
}

export async function readStock(offerId) {
  const result = await apiCall('/offers/' + offerId);
  const stock = result.json?.data?.remainingQuantity;
  if (result.status !== 200 || !Number.isInteger(stock) || stock < 0) throw new Error('Could not measure offer stock');
  return stock;
}

export async function waitForCatalogHealthy(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await apiCall('/offers?page=1&pageSize=1')).status === 200) return;
    } catch { /* Restart may temporarily close connections. */ }
    await delay(500);
  }
  throw new Error('Catalog did not become ready via Gateway');
}

export async function restoreCatalog(logs, args = ['-f', 'docker-compose.yml', 'up', '-d', '--no-deps', 'catalog-service']) {
  logs.push('$ docker compose ' + args.join(' '));
  const result = await runCompose(args);
  logs.push('restore exit=' + result.status);
  if (result.status !== 0) throw new Error('Catalog restore command failed');
  await waitForCatalogHealthy();
  logs.push('Catalog readiness passed via Gateway');
}

export async function runFaultExperiment({ runId, scenarioName, records, logs, execute, restore, publish = writeEvidence }) {
  let error;
  let cleanupError;
  try {
    await execute();
    if (!records.length) throw new Error('No completed scenario records');
  } catch (caught) { error = caught; }
  finally {
    try { await restore(); } catch (caught) { cleanupError = caught; }
    const errors = [error, cleanupError].filter(Boolean);
    const outcome = {
      passed: errors.length === 0,
      error: errors.length ? redactSecrets(errors.map((item) => item instanceof Error ? item.message : String(item)).join('; ')) : null,
      cleanup: { passed: !cleanupError, readiness: cleanupError ? 'failed' : 'passed', error: cleanupError ? redactSecrets(String(cleanupError)) : null },
      completedRecords: records.length,
    };
    await publish(runId, scenarioName, records, logs, outcome);
  }
  if (error && cleanupError) throw new AggregateError([error, cleanupError], 'Fault execution and cleanup failed');
  if (error || cleanupError) throw error ?? cleanupError;
}
