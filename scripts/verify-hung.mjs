import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const directory = new URL('../tests/evidence/hung-g1/', import.meta.url);
await mkdir(directory, { recursive: true });
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('Run this command through npm run verify:hung.');
const npm = (...args) => ({ command: process.execPath, args: [npmCli, ...args] });
const docker = (...args) => ({ command: 'docker', args });
const checks = [
  ['install-from-lockfile', npm('ci', '--offline=false', '--cache', '.npm-cache', '--no-audit', '--no-fund')],
  ['typecheck', npm('run', 'typecheck')],
  ['lint', npm('run', 'lint')],
  ['build', npm('run', 'build')],
  ['unit', npm('run', 'test:unit')],
  ['openapi', npm('run', 'openapi:check')],
  ['compose-config', docker('compose', 'config', '--quiet')],
  ['compose-start', docker('compose', 'up', '--build', '-d', '--wait', '--wait-timeout', '180')],
  ['integration', npm('run', 'test:integration')],
  ['live-smoke', npm('run', 'test:smoke')],
  ['e2e', npm('run', 'test:e2e')],
  ['postman', npm('run', 'test:postman')],
  ['fault-down', npm('run', 'fault:down')],
  ['fault-delay', npm('run', 'fault:delay')],
  ['identity-restart', docker('compose', 'restart', 'identity-service')],
  ['identity-ready', docker('compose', 'up', '-d', '--no-deps', '--wait', '--wait-timeout', '60', 'identity-service')],
  ['persistence', { command: process.execPath, args: ['scripts/smoke.mjs', '--verify-persistence'] }],
];
const summary = { scope: 'Identity, Catalog, Order placement/lifecycle/reconciliation and Gateway; E2E/Postman/two fault experiments', timestamp: new Date().toISOString(), node: process.version, passed: false, checks: [] };
async function runCheck([name, { command, args }]) {
  const start = performance.now();
  const output = await new Promise(resolve => {
    let text = '';
    const child = spawn(command, args, { cwd: root, env: process.env, timeout: 300000, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', chunk => { text += chunk.toString(); });
    child.stderr.on('data', chunk => { text += chunk.toString(); });
    child.on('error', error => resolve({ code: 1, text: text + '\n' + error.message }));
    child.on('close', code => resolve({ code: code ?? 1, text }));
  });
  await writeFile(new URL(name + '.log', directory), output.text);
  summary.checks.push({ name, exitCode: output.code, durationMs: Math.round(performance.now() - start) });
  console.log((output.code === 0 ? 'PASS' : 'FAIL') + ' ' + name + ' (' + summary.checks.at(-1).durationMs + ' ms)');
  if (output.code !== 0) { console.error(output.text.slice(-8000)); throw new Error('Verification failed: ' + name); }
}
let cleanupNeeded = false;
try {
  for (const check of checks) {
    // Compose can partially create/start containers before --wait fails.
    if (check[0] === 'compose-start') cleanupNeeded = true;
    await runCheck(check);
  }
  summary.passed = true;
} catch (error) {
  console.error(error.message); process.exitCode = 1;
} finally {
  if (cleanupNeeded) {
    // Also runs after test failure: clear the fault override, keep demo volumes and stop test DBs.
    const cleanup = [
      ['restore-demo', docker('compose', '-f', 'docker-compose.yml', 'up', '-d', '--wait', '--wait-timeout', '90')],
      ['stop-test-databases', docker('compose', '--profile', 'test', 'stop', 'identity-test-db', 'catalog-test-db', 'order-test-db')],
      ['container-status', docker('compose', 'ps', '--status', 'running', '--format', 'table {{.Service}}\t{{.State}}\t{{.Status}}\t{{.Ports}}')],
    ];
    for (const check of cleanup) {
      try { await runCheck(check); }
      catch (error) { summary.passed = false; process.exitCode = 1; console.error(error.message); }
    }
  }
  await writeFile(new URL('verification.json', directory), JSON.stringify(summary, null, 2) + '\n');
}
