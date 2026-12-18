import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const REDACTED = '[REDACTED]';
const sensitive = (key) => /token|password|passwd|secret|authorization|cookie|apikey|credential/i.test(key.replace(/[^a-z0-9]/gi, ''));
const jwt = /eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
const containsJwt = (text) => new RegExp(jwt.source).test(text);

// Newman embeds JSON in raw request strings, escaped bodies, and response Buffers.
// Collect known secret values first so copies in logs/scripts are scrubbed too.
export function sanitizeReport(report) {
  const secrets = new Set();
  function remember(value) {
    if (typeof value === 'string' && value && value !== REDACTED) secrets.add(value);
    else if (Array.isArray(value)) value.forEach(remember);
    else if (value && typeof value === 'object') Object.values(value).forEach(remember);
  }
  function walk(value, collect, depth = 0) {
    if (depth > 100) throw new Error('Evidence nesting exceeds safety limit');
    if (typeof value === 'string') {
      try {
        const decoded = JSON.parse(value);
        return JSON.stringify(walk(decoded, collect, depth + 1));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      if (collect) return value;
      let text = value;
      for (const secret of secrets) text = text.split(secret).join(REDACTED);
      return text.replace(/Bearer\s+[^\s"'\\,;]+/gi, `Bearer ${REDACTED}`).replace(jwt, REDACTED);
    }
    if (Array.isArray(value)) return value.map((entry) => walk(entry, collect, depth + 1));
    if (!value || typeof value !== 'object') return value;
    if (value.type === 'Buffer' && Array.isArray(value.data)) {
      return walk(Buffer.from(value.data).toString('utf8'), collect, depth + 1);
    }
    const secretEntry = sensitive(String(value.key ?? value.name ?? ''));
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
      if (sensitive(key) || (secretEntry && key === 'value')) {
        if (collect) remember(entry);
        return [key, REDACTED];
      }
      return [key, walk(entry, collect, depth + 1)];
    }));
  }
  walk(report, true);
  const result = walk(report, false);
  if (containsJwt(JSON.stringify(result))) throw new Error('JWT remains in sanitized evidence');
  return result;
}

function validateReport(report) {
  if (!report || typeof report !== 'object' || !report.collection || !report.run ||
      !report.run.stats || !Array.isArray(report.run.executions)) {
    throw new Error('Missing or invalid Newman report structure');
  }
}

// Only sanitized JSON reaches the public evidence directory. Cleanup is part of
// success, and the old artifact is removed even when preflight/Newman fails.
export async function publishNewmanEvidence({ reportPath, runNewman, preflight = async () => {}, sanitize = sanitizeReport, io = {} }) {
  const disk = { ...fs, ...io };
  await disk.rm(reportPath, { force: true });
  await preflight();
  const privateDirectory = await disk.mkdtemp(path.join(os.tmpdir(), 'frc-newman-'));
  let safeJson;
  let status;
  try {
    const rawPath = path.join(privateDirectory, 'raw-report.json');
    status = await runNewman(rawPath);
    const report = JSON.parse(await disk.readFile(rawPath, 'utf8'));
    validateReport(report);
    const safeReport = sanitize(report);
    validateReport(safeReport);
    safeJson = JSON.stringify(safeReport, null, 2);
    if (containsJwt(safeJson)) throw new Error('JWT remains in sanitized evidence');
  } finally {
    await disk.rm(privateDirectory, { recursive: true, force: true });
  }
  await disk.mkdir(path.dirname(reportPath), { recursive: true });
  const stagingPath = `${reportPath}.${randomUUID()}.tmp`;
  try {
    await disk.writeFile(stagingPath, safeJson, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await disk.rename(stagingPath, reportPath);
  } finally {
    await disk.rm(stagingPath, { force: true });
  }
  return Number.isInteger(status) && status >= 0 ? status : 1;
}

