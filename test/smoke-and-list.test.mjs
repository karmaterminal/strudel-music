// Two portability fixes from #72: `npm test` passes without the optional Discord voice package,
// and `dispatch.sh list` reads composition tags without grep -P, which macOS grep lacks.
// Run with: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the smoke test notes a missing @discordjs/voice without failing on it', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'strudel-smoke-'));
  try {
    // A module hook that makes @discordjs/voice impossible to import, as if it weren't installed.
    writeFileSync(path.join(dir, 'hooks.mjs'), `export async function resolve(specifier, context, next) {
  if (specifier === '@discordjs/voice') throw Object.assign(new Error('not installed'), { code: 'ERR_MODULE_NOT_FOUND' });
  return next(specifier, context);
}
`);
    writeFileSync(path.join(dir, 'register.mjs'),
      `import { register } from 'node:module';\nregister(${JSON.stringify(pathToFileURL(path.join(dir, 'hooks.mjs')).href)});\n`);
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(path.join(dir, 'register.mjs')).href, 'src/runtime/smoke-test.mjs'],
      { cwd: root, encoding: 'utf8' });
    assert.match(run.stdout, /⚠️ @discordjs\/voice is not installed/, run.stdout + run.stderr);
    assert.doesNotMatch(run.stdout, /❌ @discordjs\/voice/);
    // Whatever else fails here (samples not downloaded, say), the voice check isn't counted.
    const failures = (run.stdout.match(/❌/g) ?? []).length;
    assert.match(run.stdout, new RegExp(`\\b${failures} failed`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dispatch.sh list reads @title, @mood and @tempo without grep -P', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'strudel-list-'));
  try {
    // A grep that refuses -P, as macOS grep does
    const bin = path.join(dir, 'bin');
    mkdirSync(bin);
    const realGrep = spawnSync('sh', ['-c', 'command -v grep'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(path.join(bin, 'grep'), `#!/bin/sh
for arg in "$@"; do
  case "$arg" in -*P*) echo "grep: invalid option -- P" >&2; exit 2 ;; esac
done
exec "${realGrep}" "$@"
`);
    chmodSync(path.join(bin, 'grep'), 0o755);
    const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, STRUDEL_TMP: path.join(dir, 'renders') };
    const run = spawnSync('bash', [path.join(root, 'scripts', 'dispatch.sh'), 'list'], { cwd: root, env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const line = run.stdout.split('\n').find((l) => l.trim().startsWith('cael-theme'));
    assert.match(line, /Cael — The Dandelion Cult .* \(mood: mystery\/tension, tempo: 108\)/, run.stdout);
    // A tag the file doesn't have falls back, as before.
    const agent = run.stdout.split('\n').find((l) => l.trim().startsWith('agent-parameterized'));
    assert.match(agent, /Agent-Parameterized Composition \(mood: —, tempo: —\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
