import { describe, expect, it } from 'vitest';
import request from 'supertest';
import YAML from 'yaml';
import { createTokenService, isRecord } from '@frc/common';
import { createGatewayApp } from '../src/app.js';

describe('Catalog documentation after merge', () => {
  it('serves a usable offer example with fresh pickup times when Swagger reloads', async () => {
    const app = createGatewayApp({
      identityUrl: 'http://127.0.0.1:1', catalogUrl: 'http://127.0.0.1:1', orderUrl: 'http://127.0.0.1:1',
      tokens: createTokenService('catalog-docs-test-secret-at-least-32-bytes'), logger: () => {},
    });
    const before = Date.now();
    const response = await request(app).get('/openapi/catalog.yaml').expect(200);
    const spec: unknown = YAML.parse(response.text);
    if (!isRecord(spec) || !isRecord(spec.components) || !isRecord(spec.components.schemas) || !isRecord(spec.components.schemas.OfferInput)) throw new Error('Missing OfferInput schema.');
    const example = spec.components.schemas.OfferInput.example;
    expect(isRecord(example)).toBe(true);
    if (!isRecord(example)) return;
    expect(Number(example.price)).toBeGreaterThan(0);
    expect(Number(example.price)).toBeLessThan(Number(example.originalPrice));
    expect(Date.parse(String(example.saleStartAt))).toBeLessThan(before);
    expect(Date.parse(String(example.pickupStartAt))).toBeGreaterThan(before);
    expect(Date.parse(String(example.pickupEndAt))).toBeGreaterThan(Date.parse(String(example.pickupStartAt)));
    // A static distant-future example does not help a merchant demo today's offer.
    expect(Date.parse(String(example.pickupEndAt)) - before).toBeLessThan(24 * 60 * 60 * 1000);
    expect(response.headers['cache-control']).toContain('no-store');
  });
});
