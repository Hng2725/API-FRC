import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const BASE_URL = (process.env.GATEWAY_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
export const API_URL = `${BASE_URL}/api/v1`;
export const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? 'DemoPass123!';
export const COMPOSE_PROJECT_NAME = process.env.COMPOSE_PROJECT_NAME ?? 'api-frc';

export function runCompose(args, timeoutMs = 120_000) {
  const result = spawnSync('docker', ['compose', ...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    env: process.env,
  });
  if (result.error) {
    throw result.error;
  }
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

export async function checkFaultPreconditions() {
  const dockerCheck = spawnSync('docker', ['info', '--format', '{{.ServerVersion}}'], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  if (dockerCheck.status !== 0) {
    throw new Error(`Docker Engine is not running or inaccessible: ${dockerCheck.stderr || dockerCheck.stdout}`);
  }
  const gwRes = await fetch(`${BASE_URL}/health`).catch((err) => {
    throw new Error(`Gateway is not reachable at ${BASE_URL}: ${err instanceof Error ? err.message : String(err)}`);
  });
  if (!gwRes.ok) {
    throw new Error(`Gateway /health returned HTTP ${gwRes.status}`);
  }
}

export async function apiCall(pathname, { method = 'GET', token, headers = {}, body } = {}) {
  const reqHeaders = { ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';
  const start = Date.now();
  const res = await fetch(`${API_URL}${pathname}`, {
    method,
    headers: reqHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const latencyMs = Date.now() - start;
  const text = await res.text();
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
  return { buyerToken, merchantToken, offerId, stockBefore: pubRes.json.data.remainingQuantity };
}

export async function pollOrderUntil(orderId, buyerToken, predicate, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  const start = Date.now();
  while (Date.now() < deadline) {
    try {
      const res = await apiCall(`/orders/${orderId}`, { token: buyerToken });
      if (res.status === 200 && predicate(res.json.data)) {
        return { order: res.json.data, recoveryMs: Date.now() - start };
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
    .replace(/Bearer\s+[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/gi, 'Bearer [REDACTED]')
    .replace(/"accessToken"\s*:\s*"[^"]+"/gi, '"accessToken":"[REDACTED]"')
    .replace(/(X-Service-Token|SERVICE_TOKEN|JWT_SECRET)[=:]\s*[^\s"']+/gi, '$1=[REDACTED]');
}

export async function writeEvidence(runId, scenarioName, records, commandLog) {
  const dir = path.join(process.cwd(), 'tests', 'evidence', runId);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${scenarioName}.json`), JSON.stringify(records, null, 2), 'utf8');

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
  return dir;
}

export function newRunId(prefix) {
  return `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 6)}`;
}
