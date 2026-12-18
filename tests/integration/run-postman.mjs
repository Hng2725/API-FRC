import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { publishNewmanEvidence } from './postman-evidence.mjs';

const REPORT_PATH = path.join(process.cwd(), 'tests', 'evidence', 'postman', 'postman-report.json');

async function main() {
  process.exitCode = await publishNewmanEvidence({
    reportPath: REPORT_PATH,
    preflight: async () => {
      const gateway = await fetch('http://127.0.0.1:8080/health', { signal: AbortSignal.timeout(5000) });
      if (!gateway.ok) throw new Error('Gateway precondition failed');
      await gateway.body?.cancel();
    },
    runNewman: (rawPath) => {
      const windows = process.platform === 'win32';
      const result = spawnSync(windows ? 'npx.cmd' : 'npx', [
        '--yes', 'newman', 'run', 'postman/FoodRescue-Campus.postman_collection.json',
        '-e', 'postman/FoodRescue-Campus.postman_environment.json',
        '--reporters', 'json', '--reporter-json-export', windows ? `"${rawPath}"` : rawPath,
        '--timeout', '180000', '--timeout-request', '15000', '--timeout-script', '10000',
      ], {
        // Newman console/assertion failures can contain request credentials.
        stdio: 'ignore', shell: windows, timeout: 240000, windowsHide: true,
      });
      return result.error ? 1 : result.status ?? 1;
    },
  });
  console.log(`Sanitized Newman evidence: ${REPORT_PATH} (exit ${process.exitCode})`);
}

main().catch(() => {
  // Never print parser/process errors: they may contain raw response secrets.
  console.error('Newman evidence failed: gateway/run/report validation, sanitization, publication or cleanup failed. No successful evidence is implied.');
  process.exitCode = 1;
});
