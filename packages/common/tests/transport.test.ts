import { createServer, type Server, type RequestListener } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { requestHttp } from '../src/index.js';

const servers: Server[] = [];
async function upstream(handler: RequestListener) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address.');
  return `http://127.0.0.1:${address.port}`;
}
afterEach(async () => { for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); } });
const policy = { timeoutMs: 100, maxAttempts: 2, retryDelayMs: 1 };
describe('bounded HTTP transport', () => {
  it('retries a temporary failure and returns the successful response', async () => {
    let calls = 0;
    const url = await upstream((_req, res) => { calls++; res.writeHead(calls === 1 ? 503 : 200).end('result'); });
    const response = await requestHttp({ url, method: 'GET' }, policy);
    expect(response.status).toBe(200); expect(calls).toBe(2); expect(response.attempts).toBe(2);
  });
  it('does not retry a business rejection', async () => {
    let calls = 0;
    const url = await upstream((_req, res) => { calls++; res.writeHead(409).end('out of stock'); });
    expect((await requestHttp({ url, method: 'PUT' }, policy)).status).toBe(409); expect(calls).toBe(1);
  });
  it('does not retry a public write when maxAttempts is one', async () => {
    let calls = 0;
    const url = await upstream((_req, res) => { calls++; res.writeHead(503).end(); });
    await requestHttp({ url, method: 'POST' }, { ...policy, maxAttempts: 1 }); expect(calls).toBe(1);
  });
  it('times out while waiting for the response body, not only the headers', async () => {
    const url = await upstream((_req, res) => { res.writeHead(200); res.flushHeaders(); });
    await expect(requestHttp({ url, method: 'GET' }, { ...policy, maxAttempts: 1, timeoutMs: 30 })).rejects.toMatchObject({ kind: 'timeout', attempts: 1 });
  });
  it('bounds unavailable upstream attempts', async () => {
    await expect(requestHttp({ url: 'http://127.0.0.1:1', method: 'GET' }, policy)).rejects.toMatchObject({ kind: 'unavailable', attempts: 2 });
  });
});
