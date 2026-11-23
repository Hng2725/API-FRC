import SwaggerParser from '@apidevtools/swagger-parser';
import { readFile } from 'node:fs/promises';
import YAML from 'yaml';

const expected = { identity: 4, catalog: 5, order: 5 };
for (const [service, count] of Object.entries(expected)) {
  const file = new URL(`../services/${service}/openapi.yaml`, import.meta.url);
  const doc = YAML.parse(await readFile(file, 'utf8'));
  if (doc.openapi !== '3.0.3') throw new Error(`${service}: expected OpenAPI 3.0.3`);
  await SwaggerParser.validate(doc);
  const business = Object.entries(doc.paths).filter(([route]) => route !== '/health' && !route.startsWith('/internal/')).flatMap(([, item]) => Object.keys(item).filter(method => ['get','post','patch','put','delete'].includes(method)));
  if (business.length !== count) throw new Error(`${service}: expected ${count} business endpoints, got ${business.length}`);
  console.log(`${service}: valid OpenAPI 3.0.3, ${count} public business operations`);
}
