import { fileURLToPath } from 'node:url';
import swaggerUi from 'swagger-ui-express';
import { ApiError, createServiceApp, finishApp, isApiFailure, isRecord, jsonLogger, requestHttp, requireAuth, TransportError, type Logger, type Role, type TokenService } from '@frc/common';
import type { RequestHandler } from 'express';
import { catalogDocument } from './catalog-document.js';

export interface GatewayDependencies { identityUrl: string; catalogUrl: string; orderUrl: string; tokens: TokenService; logger?: Logger; timeoutMs?: number; retryDelayMs?: number }
export function createGatewayApp(deps: GatewayDependencies) {
  const logger = deps.logger ?? jsonLogger;
  const app = createServiceApp({ serviceName: 'gateway', logger });
  app.use((req, _res, next) => {
    const invalid = () => new ApiError(400, 'INVALID_REQUEST_TARGET', 'Use an unambiguous origin-form request path.');
    if (!req.originalUrl.startsWith('/') || req.originalUrl.startsWith('//') || req.originalUrl.includes('\\')) throw invalid();
    let parsed: URL;
    try { parsed = new URL(req.originalUrl, 'http://gateway.invalid'); decodeURI(req.path); }
    catch { throw invalid(); }
    if (parsed.origin !== 'http://gateway.invalid' || parsed.pathname !== req.path || parsed.hash) throw invalid();
    next();
  });
  const urls = [
    { url: '/openapi/identity.yaml', name: 'Identity — authentication and profile' },
    { url: '/openapi/catalog.yaml', name: 'Catalog — offers and inventory' },
    { url: '/openapi/order.yaml', name: 'Order — placement, cancellation and pickup' },
  ];
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(undefined, { explorer: true, swaggerOptions: { urls } }));
  for (const name of ['identity', 'catalog', 'order']) {
    app.get(`/openapi/${name}.yaml`, async (_req, res) => {
      if (name === 'catalog') {
        res.setHeader('Cache-Control', 'no-store');
        res.type('application/yaml').send(await catalogDocument());
        return;
      }
      res.sendFile(fileURLToPath(new URL(`../../services/${name}/openapi.yaml`, import.meta.url)));
    });
  }
  const routes: { method: 'get' | 'post' | 'patch' | 'put'; path: string; target: string; role?: Role | 'authenticated' }[] = [
    { method: 'post', path: '/api/v1/auth/register', target: deps.identityUrl },
    { method: 'post', path: '/api/v1/auth/login', target: deps.identityUrl },
    { method: 'get', path: '/api/v1/users/me', target: deps.identityUrl, role: 'authenticated' },
    { method: 'patch', path: '/api/v1/users/me', target: deps.identityUrl, role: 'authenticated' },
    { method: 'get', path: '/api/v1/offers', target: deps.catalogUrl },
    { method: 'get', path: '/api/v1/offers/:id', target: deps.catalogUrl },
    { method: 'post', path: '/api/v1/offers', target: deps.catalogUrl, role: 'MERCHANT' },
    { method: 'patch', path: '/api/v1/offers/:id', target: deps.catalogUrl, role: 'MERCHANT' },
    { method: 'put', path: '/api/v1/offers/:id/publication', target: deps.catalogUrl, role: 'MERCHANT' },
    { method: 'post', path: '/api/v1/orders', target: deps.orderUrl, role: 'BUYER' },
    { method: 'get', path: '/api/v1/orders', target: deps.orderUrl, role: 'BUYER' },
    { method: 'get', path: '/api/v1/orders/:id', target: deps.orderUrl, role: 'BUYER' },
    { method: 'put', path: '/api/v1/orders/:id/cancellation', target: deps.orderUrl, role: 'BUYER' },
    { method: 'put', path: '/api/v1/orders/:id/pickup', target: deps.orderUrl, role: 'BUYER' },
  ];
  for (const route of routes) {
    const proxy: RequestHandler = async (req, res) => {
      const headers: Record<string, string> = { Accept: 'application/json', 'X-Request-Id': String(res.locals.requestId) };
      for (const name of ['Authorization', 'Idempotency-Key']) { const value = req.get(name); if (value) headers[name] = value; }
      const body: unknown = req.body;
      const serialized = req.method === 'GET' || body === undefined ? undefined : JSON.stringify(body);
      if (serialized !== undefined) headers['Content-Type'] = 'application/json';
      try {
        const source = new URL(req.originalUrl, 'http://gateway.invalid');
        const destination = new URL(new URL(route.target).origin);
        destination.pathname = source.pathname;
        destination.search = source.search;
        const result = await requestHttp({ url: destination.toString(), method: req.method, headers, ...(serialized === undefined ? {} : { body: serialized }) }, {
          timeoutMs: deps.timeoutMs ?? (req.method === 'GET' ? 2000 : 6000),
          totalTimeoutMs: 6000,
          maxAttempts: req.method === 'GET' ? 2 : 1,
          retryDelayMs: deps.retryDelayMs ?? 200,
        }, logger);
        let payload: unknown;
        try { payload = JSON.parse(result.body); }
        catch { throw new ApiError(503, 'UPSTREAM_INVALID_RESPONSE', 'Upstream did not return valid JSON.'); }
        const matchingRequest = isRecord(payload) && isRecord(payload.meta) && payload.meta.requestId === res.locals.requestId;
        const validSuccess = result.status >= 200 && result.status < 300 && isRecord(payload) && 'data' in payload && !('error' in payload);
        const validFailure = result.status >= 400 && result.status < 600 && isApiFailure(payload) && !('data' in payload);
        if (!matchingRequest || (!validSuccess && !validFailure)) throw new ApiError(503, 'UPSTREAM_INVALID_RESPONSE', 'Upstream response does not match the shared API envelope.');
        for (const name of ['location', 'retry-after']) { const value = result.headers[name]; if (value) res.setHeader(name, value); }
        res.status(result.status).json(payload);
      } catch (error) {
        if (error instanceof TransportError) throw new ApiError(error.kind === 'timeout' ? 504 : 503, error.kind === 'timeout' ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE', error.kind === 'timeout' ? 'Upstream response timed out.' : 'Upstream is unavailable.');
        throw error;
      }
    };
    const guards = route.role ? [requireAuth(deps.tokens, route.role === 'authenticated' ? undefined : route.role)] : [];
    app[route.method](route.path, ...guards, proxy);
  }
  return finishApp(app, logger);
}
