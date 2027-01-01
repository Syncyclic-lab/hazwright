// Runs the tests that drive the real program, several at a time, and prints how long each took.
//
//   node tests/run-app-tests.mjs                     every test this system can run
//   node tests/run-app-tests.mjs lopa-app report-app just these
//
// JOBS=2 changes how many run at once. SHOTS=folder keeps screenshots, one folder per test.
import { execFileSync, spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';

const windows = process.platform === 'win32';
// Longest first, so that no long one is left running alone at the end.
const EVERYWHERE = ['acceptance-app', 'acceptance-report-app', 'audit3-app', 'audit4-app'];
// These answer Linux file boxes with xdotool, or read PDFs with poppler.
const LINUX_ONLY = ['revalidation-app', 'report-app', 'lopa-app', 'new-screens-app', 'import-app'];
const all = windows ? EVERYWHERE : ['app', 'subrows-app', ...EVERYWHERE, ...LINUX_ONLY];
const chosen = process.argv.slice(2);
const queue = chosen.length ? [...chosen] : all;
const jobs = Math.min(queue.length, Number(process.env.JOBS) || (windows ? 3 : availableParallelism()));

// Built once here, so that the tests do not queue for cargo's lock, and in the same
// optimised build as the program, so that its libraries are not compiled twice.
execFileSync('cargo', ['build', '-q', '--release', '-p', 'hazwright-core', '--examples'], { stdio: 'inherit' });

const run = (name, display) =>
  new Promise((done) => {
    const began = Date.now();
    const node = [process.execPath, `tests/${name}.mjs`];
    // Each Linux test gets a screen of its own, so that they cannot take each other's keyboard,
    // and a new number each time, because the last screen may still be closing. Without -noreset
    // a screen restarts when its last window closes, and a program opened just then cannot start.
    const [command, ...args] = windows
      ? node
      : ['xvfb-run', '-n', String(display), '-s', '-screen 0 1400x900x24 -noreset', ...node];
    const env = { ...process.env, EXAMPLES_BUILT: '1' };
    if (env.SHOTS) env.SHOTS = join(env.SHOTS, name);
    const child = spawn(command, args, { env });
    let output = '';
    child.stdout.on('data', (text) => (output += text));
    child.stderr.on('data', (text) => (output += text));
    child.on('error', (error) => (output += error));
    child.on('close', (code) => {
      const seconds = Math.round((Date.now() - began) / 1000);
      console.log(`\n${code === 0 ? 'PASSED' : 'FAILED'} ${name} in ${seconds} s\n${output.trimEnd()}`);
      done({ name, seconds, ok: code === 0 });
    });
  });

const began = Date.now();
const results = [];
let display = 90;
await Promise.all(
  Array.from({ length: jobs }, async () => {
    while (queue.length) results.push(await run(queue.shift(), display++));
  }),
);
const failed = results.filter((r) => !r.ok).map((r) => r.name);
console.log(`\n${results.length} app tests, ${jobs} at a time, in ${Math.round((Date.now() - began) / 1000)} s`);
if (failed.length) {
  console.error(`FAILED: ${failed.join(', ')}`);
  process.exitCode = 1;
}
