import { spawn } from 'node:child_process';

const child = spawn('docker', ['compose', '--profile', 'test', 'run', '--build', '--rm', 'test-runner'], { stdio: 'inherit', cwd: new URL('..', import.meta.url) });
child.on('error', () => { console.error('Docker could not start. Ensure Docker Desktop/Engine is running.'); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
