import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createServiceApp } from '../src/index.js';

describe('HTTP foundation', () => {
  it('reports health in the shared envelope with a request ID', async () => {
    const response = await request(createServiceApp({ serviceName: 'test', healthCheck: async () => {} })).get('/health');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ data: { status: 'ok', service: 'test' }, meta: { requestId: expect.any(String) } });
    expect(response.headers['x-request-id']).toBe(response.body.meta.requestId);
  });

  it('reports database health failure as 503 without leaking credentials', async () => {
    const response = await request(createServiceApp({ serviceName: 'test', healthCheck: async () => { throw new Error('password=secret'); } })).get('/health');
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe('DATABASE_UNAVAILABLE');
    expect(JSON.stringify(response.body)).not.toContain('secret');
  });
});
