import { readFile } from 'node:fs/promises';
import YAML from 'yaml';
import { isRecord } from '@frc/common';

/** Documentation only: keep the editable Swagger sample usable on the day it is loaded. */
export async function catalogDocument(): Promise<string> {
  const spec: unknown = YAML.parse(await readFile(new URL('../../services/catalog/openapi.yaml', import.meta.url), 'utf8'));
  if (!isRecord(spec) || !isRecord(spec.components) || !isRecord(spec.components.schemas)
    || !isRecord(spec.components.schemas.OfferInput) || !isRecord(spec.components.schemas.OfferInput.example)) {
    throw new Error('Catalog documentation is missing the OfferInput example.');
  }
  const now = Date.now();
  const hour = 60 * 60 * 1000;
  Object.assign(spec.components.schemas.OfferInput.example, {
    saleStartAt: new Date(now - 60000).toISOString(),
    pickupStartAt: new Date(now + 2 * hour).toISOString(),
    pickupEndAt: new Date(now + 3 * hour).toISOString(),
  });
  return YAML.stringify(spec, { lineWidth: 120 });
}
