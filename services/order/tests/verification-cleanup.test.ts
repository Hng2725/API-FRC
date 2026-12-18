import { expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

it('restores demo services and stops test DBs when Compose startup fails partway', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'frc-verify-cleanup-'));
  try {
    await mkdir(path.join(dir, 'scripts'));
    const script = path.join(dir, 'scripts', 'verify-hung.mjs');
    await writeFile(script, await readFile(new URL('../../../scripts/verify-hung.mjs', import.meta.url)));
    const preload = path.join(dir, 'fake-processes.mjs');
    await writeFile(preload, [
      "import cp from 'node:child_process';",
      "import { syncBuiltinESMExports } from 'node:module';",
      "import { EventEmitter } from 'node:events';",
      "cp.spawn = (command,args) => {",
      " const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter();",
      " const fails = command === 'docker' && args.includes('--build');",
      " process.nextTick(() => p.emit('close', fails ? 1 : 0)); return p;",
      "}; syncBuiltinESMExports();",
    ].join('\n'));
    await expect(promisify(execFile)(process.execPath, ['--import', pathToFileURL(preload).href, script], {
      cwd: dir, env: { ...process.env, npm_execpath: path.join(dir, 'mock-npm-cli.js') }, timeout: 15000,
    })).rejects.toMatchObject({ code: 1 });
    const summary = JSON.parse(await readFile(path.join(dir, 'tests/evidence/hung-g1/verification.json'), 'utf8')) as {
      passed: boolean; checks: { name: string; exitCode: number }[];
    };
    expect(summary.passed).toBe(false);
    expect(summary.checks).toContainEqual(expect.objectContaining({ name: 'compose-start', exitCode: 1 }));
    expect(summary.checks).toContainEqual(expect.objectContaining({ name: 'restore-demo', exitCode: 0 }));
    expect(summary.checks).toContainEqual(expect.objectContaining({ name: 'stop-test-databases', exitCode: 0 }));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
