import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, copyFile, readdir, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';

const version = '8.30.1';
const binaries = {
  'linux-x64': ['linux_x64.tar.gz', '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb'],
  'win32-x64': ['windows_x64.zip', 'd29144deff3a68aa93ced33dddf84b7fdc26070add4aa0f4513094c8332afc4e'],
};
const childEnv = Object.fromEntries(['PATH','Path','SystemRoot','SYSTEMROOT','TEMP','TMP','HOME','USERPROFILE'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, env: childEnv, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 180000 });
  if (result.error || result.status === null) throw new Error('Secret gate process failed to run');
  return result;
}
async function install(dir) {
  const spec = binaries[process.platform + '-' + process.arch];
  if (!spec) throw new Error('Unsupported secret scanner platform');
  const [suffix, expected] = spec;
  const name = 'gitleaks_' + version + '_' + suffix;
  const response = await fetch('https://github.com/gitleaks/gitleaks/releases/download/v' + version + '/' + name, { signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error('Could not download pinned secret scanner');
  const data = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(data).digest('hex') !== expected) throw new Error('Secret scanner checksum mismatch');
  const archive = join(dir, name);
  await writeFile(archive, data);
  if (run('tar', ['-xf', archive, '-C', dir], dir).status !== 0) throw new Error('Could not extract secret scanner');
  return join(dir, process.platform === 'win32' ? 'gitleaks.exe' : 'gitleaks');
}
async function isolated(task) {
  const dir = await mkdtemp(join(tmpdir(), 'netlify-secret-gate-'));
  try { return await task(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}
async function ensureDirectory(directory) {
  if (!directory || !(await lstat(directory)).isDirectory()) throw new Error('Expected build directory missing');
}
function scan(scanner, directory) {
  const result = run(scanner, ['dir', directory, '--redact=100', '--no-banner', '--log-level=error', '--max-archive-depth=2', '--max-decode-depth=2'], directory);
  // Never emit findings, raw tool output, environment variables, or file contents.
  if (result.status !== 0) throw new Error('Secret gate blocked build (detection or scanner failure)');
}
async function collectTracked(source, destination) {
  const list = run('git', ['ls-files', '-z', '--cached'], source);
  if (list.status !== 0) throw new Error('Cannot enumerate tracked source');
  const files = list.stdout.split('\0').filter(Boolean);
  if (!files.length) throw new Error('No tracked source files');
  for (const file of files) {
    const input = join(source, file);
    if (!(await lstat(input)).isFile()) throw new Error('Unsupported tracked file');
    const output = join(destination, file);
    await mkdir(dirname(output), { recursive: true });
    await copyFile(input, output);
  }
}
export async function scanSource(source) {
  await isolated(async dir => {
    const scanner = await install(dir);
    const tracked = join(dir, 'tracked');
    await mkdir(tracked);
    await collectTracked(source, tracked);
    scan(scanner, tracked);
  });
}
export async function scanArtifacts(publish, functions) {
  await isolated(async dir => {
    const scanner = await install(dir);
    await ensureDirectory(publish);
    if (!(await readdir(publish)).length) throw new Error('Empty publish artifact');
    scan(scanner, resolve(publish));
    if (functions) {
      await ensureDirectory(functions);
      if (!(await readdir(functions)).length) throw new Error('Empty functions artifact');
      scan(scanner, resolve(functions));
    }
  });
}
export async function onPreBuild({ utils }) {
  try {
    await scanSource(process.cwd());
    console.log('Secret gate: tracked source passed');
  } catch {
    utils.build.failBuild('Secret gate: tracked source blocked (detection or scanner failure)');
  }
}
export async function onPostBuild({ constants, utils }) {
  try {
    if (constants.FUNCTIONS_SRC && !constants.FUNCTIONS_DIST) throw new Error('Functions output missing');
    await scanArtifacts(constants.PUBLISH_DIR, constants.FUNCTIONS_DIST);
    console.log('Secret gate: deploy artifacts passed');
  } catch {
    utils.build.failBuild('Secret gate: deploy artifacts blocked (detection or scanner failure)');
  }
}
