import { describe, expect, it } from 'vitest';
import { logStartupFailure, type LogEvent } from '../src/index.js';

describe('safe startup diagnostics', () => {
  it('reports the failing phase and SQLSTATE while hiding connection credentials', () => {
    const events: LogEvent[] = [];
    logStartupFailure('identity', 'migration', Object.assign(new Error('password=do-not-log postgres://user:secret@host/db'), { code: '28P01' }), event => events.push(event));
    expect(events[0]).toMatchObject({ service: 'identity', event: 'startup_failed', phase: 'migration', code: '28P01', reason: 'Database authentication failed.' });
    expect(JSON.stringify(events)).not.toContain('secret'); expect(JSON.stringify(events)).not.toContain('do-not-log');
  });
  it('identifies a modified migration using only its safe filename', () => {
    const events: LogEvent[] = [];
    logStartupFailure('catalog', 'migration', new Error('Applied migration changed: 001_offers.sql'), event => events.push(event));
    expect(events[0]).toMatchObject({ phase: 'migration', reason: 'Applied migration changed: 001_offers.sql' });
  });
  it('identifies a missing configuration name without logging arbitrary messages', () => {
    const events: LogEvent[] = [];
    logStartupFailure('identity', 'configuration', new Error('JWT_SECRET is required.'), event => events.push(event));
    logStartupFailure('identity', 'seed', new Error('actual-password-should-never-appear'), event => events.push(event));
    expect(events[0]).toMatchObject({ phase: 'configuration', reason: 'JWT_SECRET is required.' });
    expect(events[1]).toMatchObject({ phase: 'seed', code: 'STARTUP_FAILED' });
    expect(JSON.stringify(events)).not.toContain('actual-password');
  });
});
