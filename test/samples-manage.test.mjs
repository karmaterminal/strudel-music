// `samples-manage.sh add <url>` checks every entry of an archive before it extracts anything
// (#72): it refuses absolute paths, `..` components, and entries that aren't files or folders,
// such as symlinks. A zip entry stored without a file type, as Python's zipfile writes it, passes
// as a file, and after extracting the script checks that only files and folders came out. The
// archives come from a server on 127.0.0.1, and the script runs from a copy in a temporary
// folder, so it adds to that folder's samples/ and never to the repo's.
// Run with: npm run test:unit
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const has = (tool, ...args) => spawnSync(tool, args, { stdio: 'ignore' }).status === 0;
const missing = ['curl', 'file', 'zip', 'unzip', 'tar'].filter((tool) => !has('sh', '-c', `command -v ${tool}`));
const skip = missing.length ? `needs ${missing.join(', ')}` : false;

let dir, served, server, base;

function sh(cwd, command) {
  const run = spawnSync('sh', ['-c', command], { cwd, encoding: 'utf8' });
  assert.equal(run.status, 0, `${command}\n${run.stdout}${run.stderr}`);
}

// A zip entry renamed in place: zip won't store an absolute path, so the test writes one over
// a name of the same length, in the local header and the central directory.
function renameInZip(file, from, to) {
  assert.equal(from.length, to.length);
  const bytes = readFileSync(file);
  let at = 0, count = 0;
  while ((at = bytes.indexOf(from, at)) !== -1) {
    bytes.write(to, at);
    at += from.length;
    count++;
  }
  assert.equal(count, 2, `${from} appears ${count} times in ${file}`);
  writeFileSync(file, bytes);
}

// Python's zipfile.writestr() stores a file's mode as 0o600 << 16, with no file type, so zipinfo
// lists the entry as type ?. This writes the same into a zip that zip made, for every file entry.
function dropFileTypes(file) {
  const bytes = readFileSync(file);
  let at = 0, count = 0;
  while ((at = bytes.indexOf('PK\x01\x02', at, 'latin1')) !== -1) {
    const nameLength = bytes.readUInt16LE(at + 28);
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength);
    if (!name.endsWith('/')) {
      bytes.writeUInt32LE((0o600 << 16) >>> 0, at + 38);
      count++;
    }
    at += 46;
  }
  assert.ok(count > 0, `no file entries in ${file}`);
  writeFileSync(file, bytes);
}

before(() => {
  if (skip) return;
  dir = mkdtempSync(path.join(tmpdir(), 'strudel-samples-manage-'));
  served = path.join(dir, 'served');
  const work = path.join(dir, 'work');
  mkdirSync(served);
  mkdirSync(path.join(work, 'pack'), { recursive: true });
  mkdirSync(path.join(work, 'deep', 'x'), { recursive: true });
  writeFileSync(path.join(work, 'pack', 'a b.wav'), 'RIFF one');
  writeFileSync(path.join(work, 'pack', 'c.wav'), 'RIFF two');
  writeFileSync(path.join(work, 'secret.txt'), 'not a sample');
  writeFileSync(path.join(work, 'deep', 'x', 'e.wav'), 'RIFF deep');
  symlinkSync(path.join(work, 'secret.txt'), path.join(work, 'link.wav'));
  const out = (name) => path.join(served, name);
  sh(work, `zip -q ${out('good.zip')} "pack/a b.wav" pack/c.wav`);
  sh(work, `tar -czf ${out('good.tar.gz')} pack`);
  // A symlink to a file outside the samples: extracting it, then copying *.wav, copies the file.
  sh(work, `mkdir linked && cp pack/c.wav linked/ && mv link.wav linked/ && zip -q -y ${out('link.zip')} linked/c.wav linked/link.wav`);
  sh(work, `tar -czf ${out('link.tar.gz')} linked`);
  sh(path.join(work, 'deep', 'x'), `zip -q ${out('up.zip')} ../x/e.wav && tar -cPf ${out('up.tar')} ../x/e.wav`);
  sh(work, `zip -q ${out('abs.zip')} pack/c.wav`);
  renameInZip(out('abs.zip'), 'pack/c.wav', '/ack/c.wav');
  sh(work, `tar -cPf ${out('abs.tar')} ${path.join(work, 'pack', 'c.wav')}`);
  sh(work, `zip -q ${out('python.zip')} "pack/a b.wav" pack/c.wav`);
  dropFileTypes(out('python.zip'));
  server = createServer((req, res) => {
    const file = path.join(served, path.basename(req.url));
    if (!existsSync(file)) return res.writeHead(404).end();
    const bytes = readFileSync(file);
    res.writeHead(200, { 'Content-Length': bytes.length });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve();
  }));
});

after(() => {
  server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// Runs `samples-manage.sh add <archive's url>` from a fresh copy of the script, with unzip and
// tar on PATH behind stand-ins that log each call. With `plant`, the unzip stand-in also puts a
// symlink to a file outside the samples into the folder it extracted to, as if the archive had
// held one that its listing didn't show. Resolves with the exit status, the output, the calls and
// what landed in samples/.
function add(archive, { plant = false } = {}) {
  const copy = mkdtempSync(path.join(dir, 'copy-'));
  mkdirSync(path.join(copy, 'scripts'));
  copyFileSync(path.join(root, 'scripts', 'samples-manage.sh'), path.join(copy, 'scripts', 'samples-manage.sh'));
  const bin = path.join(copy, 'bin');
  mkdirSync(bin);
  for (const tool of ['unzip', 'tar']) {
    const real = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
    const planting = plant && tool === 'unzip'
      ? `if [ "$1" = -q ]; then mkdir -p "$4/pack" && ln -s "${path.join(dir, 'work', 'secret.txt')}" "$4/pack/planted.wav"; fi\n`
      : '';
    writeFileSync(path.join(bin, tool), `#!/bin/sh\necho "${tool} $*" >> "${path.join(copy, 'calls')}"\n"${real}" "$@" || exit $?\n${planting}`);
    chmodSync(path.join(bin, tool), 0o755);
  }
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' };
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) delete env[key];
  return new Promise((resolve) => {
    const child = spawn('bash', [path.join(copy, 'scripts', 'samples-manage.sh'), 'add', `${base}/${archive}`], { env });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('close', (status) => {
      const samples = path.join(copy, 'samples');
      const landed = readdirSync(samples, { recursive: true }).map(String).sort();
      const contents = landed.filter((f) => f.endsWith('.wav')).map((f) => readFileSync(path.join(samples, f), 'utf8'));
      const calls = existsSync(path.join(copy, 'calls')) ? readFileSync(path.join(copy, 'calls'), 'utf8').trim().split('\n') : [];
      resolve({ status, output, calls, landed, contents });
    });
  });
}

// Extracting runs `unzip -q …` or `tar -x…`; listing runs `unzip -Z…` or `tar -t…`.
const extracted = (calls) => calls.filter((call) => /^unzip -q|^tar -?x/.test(call));

test('a zip and a tar.gz of plain files are added, names with spaces included', { skip }, async () => {
  for (const archive of ['good.zip', 'good.tar.gz']) {
    const { status, output, landed } = await add(archive);
    assert.equal(status, 0, output);
    assert.deepEqual(landed.filter((f) => f.endsWith('.wav')), ['pack/a b.wav', 'pack/c.wav'], `${archive}: ${output}`);
  }
});

test('a zip whose entries have no file type, as Python writes them, is added', { skip }, async () => {
  const listing = spawnSync('unzip', ['-Z', '-s', path.join(served, 'python.zip'), '*'], { encoding: 'utf8' }).stdout;
  assert.match(listing, /^\?rw-------/m, listing);
  const { status, output, landed, contents } = await add('python.zip');
  assert.equal(status, 0, output);
  assert.deepEqual(landed.filter((f) => f.endsWith('.wav')), ['pack/a b.wav', 'pack/c.wav'], output);
  assert.deepEqual(contents, ['RIFF one', 'RIFF two']);
});

test('a link that appears only once extracted is refused before anything is copied', { skip }, async () => {
  const { status, output, calls, landed, contents } = await add('good.zip', { plant: true });
  assert.notEqual(status, 0, output);
  assert.match(output, /unpacked something that isn't a file or a folder/);
  assert.equal(extracted(calls).length, 1, calls.join('\n'));
  assert.deepEqual(landed, [], `samples/ got ${landed}`);
  assert.ok(!contents.includes('not a sample'));
});

for (const [archive, why] of [
  ['link.zip', /isn't a file or a folder \(type l\): linked\/link\.wav/],
  ['link.tar.gz', /isn't a file or a folder \(type l\): linked\/link\.wav/],
  ['up.zip', /climbs out with '\.\.': \.\.\/x\/e\.wav/],
  ['up.tar', /climbs out with '\.\.': \.\.\/x\/e\.wav/],
  ['abs.zip', /absolute path: \/ack\/c\.wav/],
  ['abs.tar', /absolute path: \//],
]) {
  test(`${archive} is refused before anything is extracted`, { skip }, async () => {
    const { status, output, calls, landed, contents } = await add(archive);
    assert.notEqual(status, 0, output);
    assert.match(output, why);
    assert.deepEqual(extracted(calls), [], `extracted before refusing:\n${calls.join('\n')}`);
    assert.deepEqual(landed, [], `samples/ got ${landed}`);
    assert.ok(!contents.includes('not a sample'));
  });
}
