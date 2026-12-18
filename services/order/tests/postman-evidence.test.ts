import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error The integration runner is native ESM JavaScript.
import { publishNewmanEvidence, sanitizeReport } from '../../../tests/integration/postman-evidence.mjs';

const folders: string[] = [];
afterEach(async () => { await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true }))); });
async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'frc-evidence-test-'));
  folders.push(directory);
  return path.join(directory, 'postman-report.json');
}
const report = () => ({ collection: {}, run: { stats: {}, executions: [] } });

describe('safe Newman evidence', () => {
  it('redacts nested fields, Postman entries, escaped bodies, Buffer bodies and Bearer headers', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature';
    const body = JSON.stringify({ data: { refresh_token: jwt, nested: { password: 'body-password' } } });
    const result = JSON.stringify(sanitizeReport({ ...report(), details: {
      client_secret: 'client-secret', apiKey: 'api-secret', nested: [{ key: 'arbitraryServiceToken', value: 'opaque-token' }],
      raw: body, escaped: JSON.stringify(body), stream: { type: 'Buffer', data: [...Buffer.from(body)] },
      headers: [{ key: 'Authorization', value: 'Bearer opaque-bearer' }],
      log: `Bearer ${jwt}`, copied: 'opaque-token',
    } }));
    for (const secret of [jwt, 'body-password', 'client-secret', 'api-secret', 'opaque-token', 'opaque-bearer']) expect(result).not.toContain(secret);
    expect(result).toContain('REDACTED');
  });

  it.each(['missing', 'malformed', 'invalid shape'])('fails closed for %s reports and removes stale evidence', async (mode) => {
    const reportPath = await fixture();
    await writeFile(reportPath, 'stale success');
    let rawDirectory = '';
    await expect(publishNewmanEvidence({ reportPath, runNewman: async (rawPath: string) => {
      rawDirectory = path.dirname(rawPath);
      if (mode !== 'missing') await writeFile(rawPath, mode === 'malformed' ? '{bad json' : '{}');
      return 0;
    } })).rejects.toThrow();
    await expect(readFile(reportPath)).rejects.toThrow();
    await expect(readFile(path.join(rawDirectory, 'raw-report.json'))).rejects.toThrow();
  });

  it('preserves Newman failure status while publishing sanitized failure evidence', async () => {
    const reportPath = await fixture();
    let rawPath = '';
    expect(await publishNewmanEvidence({ reportPath, runNewman: async (file: string) => {
      rawPath = file;
      await writeFile(file, JSON.stringify(report()));
      return 7;
    } })).toBe(7);
    expect(JSON.parse(await readFile(reportPath, 'utf8'))).toEqual(report());
    await expect(readFile(rawPath)).rejects.toThrow();
  });

  it.each(['sanitize', 'write', 'rename', 'cleanup'])('fails closed on %s errors and cleans raw data', async (failure) => {
    const reportPath = await fixture();
    let rawPath = '';
    const error = () => { throw new Error('injected failure'); };
    const options = {
      reportPath,
      runNewman: async (file: string) => { rawPath = file; await writeFile(file, JSON.stringify(report())); return 0; },
      ...(failure === 'sanitize' ? { sanitize: error } : {}),
      ...(failure === 'write' ? { io: { writeFile: error } } : {}),
      ...(failure === 'rename' ? { io: { rename: error } } : {}),
      ...(failure === 'cleanup' ? { io: { rm: async (target: string, opts: object) => { await rm(target, opts); if (target === path.dirname(rawPath)) error(); } } } : {}),
    };
    await expect(publishNewmanEvidence(options)).rejects.toThrow();
    await expect(readFile(reportPath)).rejects.toThrow();
    await expect(readFile(rawPath)).rejects.toThrow();
  });
});

  it('invalidates stale evidence before a failed gateway precondition', async () => {
    const reportPath = await fixture();
    await writeFile(reportPath, 'stale success');
    let invoked = false;
    await expect(publishNewmanEvidence({
      reportPath,
      preflight: async () => { throw new Error('offline'); },
      runNewman: async () => { invoked = true; return 0; },
    })).rejects.toThrow();
    expect(invoked).toBe(false);
    await expect(readFile(reportPath)).rejects.toThrow();
  });

  it('independently rejects JWT leakage even if the sanitizer returns raw input', async () => {
    const reportPath = await fixture();
    await expect(publishNewmanEvidence({
      reportPath,
      sanitize: (input: unknown) => input,
      runNewman: async (rawPath: string) => {
        await writeFile(rawPath, JSON.stringify({ ...report(), leak: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature' }));
        return 0;
      },
    })).rejects.toThrow();
    await expect(readFile(reportPath)).rejects.toThrow();
  });
