import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const EVIDENCE_DIR = path.join(process.cwd(), 'tests', 'evidence');
const REPORT_PATH = path.join(EVIDENCE_DIR, 'postman-report.json');

function redactTokens(text) {
  return text
    .replace(/Bearer\s+[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/gi, 'Bearer [REDACTED]')
    .replace(/"accessToken"\s*:\s*"[^"]+"/gi, '"accessToken":"[REDACTED]"')
    .replace(/("key"\s*:\s*"(?:buyerToken|merchantToken)"\s*,\s*"value"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"')
    .replace(/eyJ[A-Za-z0-9\-_]+\.eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/g, '[REDACTED_JWT]');
}

async function main() {
  const gwCheck = await fetch('http://127.0.0.1:8080/health').catch(() => null);
  if (!gwCheck?.ok) {
    console.error('Precondition failed: Gateway is not reachable at http://127.0.0.1:8080. Start Docker Compose first.');
    process.exit(1);
  }

  await mkdir(EVIDENCE_DIR, { recursive: true });
  const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const result = spawnSync(
    npxCmd,
    [
      '--yes',
      'newman',
      'run',
      'postman/FoodRescue-Campus.postman_collection.json',
      '-e',
      'postman/FoodRescue-Campus.postman_environment.json',
      '--reporters',
      'cli,json',
      '--reporter-json-export',
      REPORT_PATH,
    ],
    {
      stdio: 'inherit',
      shell: process.platform === 'win32',
    },
  );

  try {
    const raw = await readFile(REPORT_PATH, 'utf8');
    await writeFile(REPORT_PATH, redactTokens(raw), 'utf8');
  } catch {
    // Report file may not exist if newman failed before exporting
  }

  process.exit(result.status ?? 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
