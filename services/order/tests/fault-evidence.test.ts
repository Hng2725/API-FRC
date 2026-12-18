import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error Fault runner is intentionally a standalone Node module.
import { parseAttemptLogs, pollOrderUntil, runFaultExperiment, apiCall, readStock, writeEvidence } from '../../../tests/faults/fault-helpers.mjs';

describe('fault evidence measurements', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it('counts only correlated Order attempts and rejects missing evidence', () => {
    const logs = [
      { event: 'upstream_attempt', requestId: 'r', operationId: 'o', attempt: 1 },
      { event: 'upstream_attempt', requestId: 'r', operationId: 'o', attempt: 2 },
      { event: 'upstream_attempt', requestId: 'r', attempt: 1 },
      { event: 'upstream_attempt', requestId: 'other', operationId: 'o', attempt: 1 },
    ].map((row) => JSON.stringify(row)).join('\n');
    expect(parseAttemptLogs(logs, 'r', 'o')).toHaveLength(2);
    expect(() => parseAttemptLogs(logs, 'missing', 'o')).toThrow(/attempt/i);
  });

  it('includes restore time in recovery measurement', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(5000);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { status: 'CONFIRMED' } }))));
    const result = await pollOrderUntil('o', 'token', () => true, 10000, 1000);
    expect(result.recoveryMs).toBe(4000);
    vi.unstubAllGlobals();
  });

  it('measures response body consumption', async () => {
    let time = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => time);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 200, headers: new Headers(), text: async () => { time = 1400; return '{}'; } }));
    expect((await apiCall('/offers')).latencyMs).toBe(400);
    vi.unstubAllGlobals();
  });

  it('fails on cleanup failure and publishes explicit failure evidence', async () => {
    const publish = vi.fn().mockResolvedValue('evidence');
    await expect(runFaultExperiment({ runId: 'r', scenarioName: 'f', records: [{}], logs: [],
      execute: async () => {}, restore: async () => { throw new Error('not ready'); }, publish,
    })).rejects.toThrow(/not ready/);
    expect(publish.mock.calls[0]?.[4]).toMatchObject({ passed: false, cleanup: { passed: false }, error: expect.stringContaining('not ready') });
  });

  it('cannot publish success when no scenario completed', async () => {
    const publish = vi.fn().mockResolvedValue('evidence');
    await expect(runFaultExperiment({ runId: 'r', scenarioName: 'f', records: [], logs: [], execute: async () => {}, restore: async () => {}, publish })).rejects.toThrow(/record/i);
    expect(publish.mock.calls[0]?.[4]).toMatchObject({ passed: false, cleanup: { passed: true } });
  });
  it('uses a finite HTTP deadline and reads stock from the response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { remainingQuantity: 7 } })));
    vi.stubGlobal('fetch', fetchMock);
    expect(await readStock('offer')).toBe(7);
    const options = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(options.headers).toMatchObject({ Connection: 'close' });
    fetchMock.mockResolvedValue(new Response('{}', { status: 503 }));
    await expect(readStock('offer')).rejects.toThrow(/stock/i);
  });

  it('restores services even when execution or evidence publication fails', async () => {
    const restore = vi.fn().mockResolvedValue(undefined);
    await expect(runFaultExperiment({ runId: 'r', scenarioName: 'f', records: [], logs: [],
      execute: async () => { throw new Error('experiment failed'); }, restore,
      publish: async () => { throw new Error('disk full'); },
    })).rejects.toThrow('disk full');
    expect(restore).toHaveBeenCalledOnce();
  });

  it.each([false, true])('leaves no success summary after a later artifact fails (existing summary: %s)', async (existing) => {
    const runId = 'fault-publication-unit-' + randomUUID();
    const directory = path.join(process.cwd(), 'tests', 'evidence', runId);
    const summary = path.join(directory, 'fault.summary.json');
    try {
      await mkdir(path.join(directory, 'fault.log'), { recursive: true });
      if (existing) await writeFile(summary, JSON.stringify({ passed: true }));
      await expect(writeEvidence(runId, 'fault', [{ scenario: 'measured' }], [], { passed: true })).rejects.toThrow();
      await expect(access(summary)).rejects.toThrow();
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('publishes a compatible records array and final outcome after all artifacts succeed', async () => {
    const runId = 'fault-publication-unit-' + randomUUID();
    const directory = path.join(process.cwd(), 'tests', 'evidence', runId);
    try {
      await writeEvidence(runId, 'fault', [{ scenario: 'measured' }], ['ready'], { passed: true });
      expect(JSON.parse(await readFile(path.join(directory, 'fault.json'), 'utf8'))).toEqual([{ scenario: 'measured' }]);
      expect(JSON.parse(await readFile(path.join(directory, 'fault.summary.json'), 'utf8'))).toEqual({ passed: true });
      expect(await readFile(path.join(directory, 'fault.log'), 'utf8')).toBe('ready');
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

});
