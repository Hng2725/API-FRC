import { createTokenService, logStartupFailure, readPort, requiredEnv, startHttpServer } from '@frc/common';
import { createGatewayApp } from './app.js';

function serviceUrl(name: string): string {
  const url = new URL(requiredEnv(name));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error(`${name} must be an HTTP origin without credentials or path.`);
  return url.origin;
}
try {
  const app = createGatewayApp({ tokens: createTokenService(requiredEnv('JWT_SECRET')), identityUrl: serviceUrl('IDENTITY_URL'), catalogUrl: serviceUrl('CATALOG_URL'), orderUrl: serviceUrl('ORDER_URL') });
  startHttpServer(app, readPort(), async () => {});
} catch (error) { logStartupFailure('gateway', 'configuration', error); process.exitCode = 1; }
