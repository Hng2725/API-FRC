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
async function call(path, status, { method = 'GET', token, body } = {}) {
  const start = performance.now();
  const response = await fetch(new URL(path, origin), {
    method,
    signal: AbortSignal.timeout(7000),
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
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
  for (const name of ['identity','catalog','order']) assert.equal(YAML.parse(await call(`/openapi/${name}.yaml`, 200)).openapi, '3.0.3');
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
  const displayName = 'G1 smoke persisted profile';
  await call('/api/v1/users/me', 200, { method: 'PATCH', token, body: { displayName } });
  await call('/api/v1/users/me', 400, { method: 'PATCH', token, body: { roles: ['MERCHANT'] } });
  await call('/api/v1/offers', 403, { method: 'POST', token, body: {} });
  assert.equal((await call('/api/v1/offers', 501)).error.code, 'NOT_IMPLEMENTED');
  assert.equal((await call('/api/v1/orders', 501, { token })).error.code, 'NOT_IMPLEMENTED');
  await call('/internal/reservations/test', 404, { method: 'PUT', body: {} });
  await writeFile(stateFile, JSON.stringify({ id: user.data.id, email, displayName }, null, 2));
  await writeFile(new URL('smoke.json', evidence), JSON.stringify({ timestamp: new Date().toISOString(), passed: true, checks: results }, null, 2));
  console.log(`PASS: ${results.length} live Gateway/Identity/docs/auth/skeleton checks. No tokens or passwords were recorded.`);
}
