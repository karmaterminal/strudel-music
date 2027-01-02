// Both renderers play superdough's filters, distortion, delay and reverb, and name the controls
// they don't play (#68). Each measurement compares parts of one render, because chunked-render
// normalizes its output. Levels stay under offline-render-v2's master compressor, which starts
// to act about 17 dB below full scale.
// Run with: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeWav, measureRms, readLeftChannel } from './wav-helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const renderers = ['src/runtime/offline-render-v2.mjs', 'src/runtime/chunked-render.mjs'];

// A 20 ms blip at 880 Hz that falls away in a straight line, as a sample.
const sampleRate = 44100;
const blip = Float32Array.from({ length: 0.02 * sampleRate },
  (_, i) => Math.sin(2 * Math.PI * 880 * i / sampleRate) * (1 - i / (0.02 * sampleRate)));

// Renders `code` for `cycles` cycles, with a samples folder holding only the blip (s("blip")).
function render(renderer, code, { cycles = 1, flags = [] } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'strudel-effects-'));
  try {
    mkdirSync(path.join(dir, 'samples', 'blip'), { recursive: true });
    writeFileSync(path.join(dir, 'samples', 'blip', '0.wav'), encodeWav([blip], sampleRate));
    const composition = path.join(dir, 'piece.js');
    const wav = path.join(dir, 'piece.wav');
    writeFileSync(composition, code);
    const run = spawnSync(process.execPath,
      [path.join(root, renderer), composition, wav, String(cycles), `--samples=${path.join(dir, 'samples')}`, ...flags],
      { cwd: root, encoding: 'utf8', timeout: 120_000 });
    const output = `${run.stdout}\n${run.stderr}`;
    const audio = run.status === 0 || run.status === 2 ? readLeftChannel(wav) : null;
    return { status: run.status, output, audio };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const dB = (ratio) => 20 * Math.log10(ratio);

function peak(samples, sampleRate, from, to) {
  let max = 0;
  for (let i = Math.round(from * sampleRate); i < Math.round(to * sampleRate); i++) max = Math.max(max, Math.abs(samples[i]));
  return max;
}

// The level of one frequency between two times (a Goertzel filter), as an amplitude.
function toneLevel(samples, sampleRate, from, to, hz) {
  const [a, b] = [Math.round(from * sampleRate), Math.round(to * sampleRate)];
  const w = 2 * Math.PI * hz / sampleRate;
  let s1 = 0, s2 = 0;
  for (let i = a; i < b; i++) {
    const s0 = samples[i] + 2 * Math.cos(w) * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return 2 * Math.sqrt(s1 * s1 + s2 * s2 - 2 * Math.cos(w) * s1 * s2) / (b - a);
}

// 15 cycles a minute: four seconds a cycle. A synth blip as short as the sample's.
const BLIP = 'note("a5").s("sine").gain(0.1).attack(0.001).decay(0.02).sustain(0).release(0.001)';

for (const renderer of renderers) {
  const name = path.basename(renderer);

  test(`${name} names a control it doesn't play, and --strict fails the render`, () => {
    const code = 'setcpm(15)\nnote("a4").s("sine").gain(0.1).vowel("a").color("red")\n';
    const strict = render(renderer, code, { flags: ['--strict'] });
    assert.equal(strict.status, 2, strict.output);
    assert.match(strict.output, /Not played here: "vowel" \(1 event plays without it\)/);
    // Strudel's visuals read color; its audio engine doesn't, so nothing is lost.
    assert.doesNotMatch(strict.output, /"color"/);
    const plain = render(renderer, code);
    assert.equal(plain.status, 0, plain.output);
    assert.ok(measureRms(plain.audio.left, plain.audio.sampleRate, 0.5, 1.5) > 0.001, 'the note still plays');
  });

  test(`${name} plays hpf: a highpass at 2 kHz all but silences 110 Hz`, () => {
    const { status, output, audio } = render(renderer,
      'setcpm(15)\ncat(note("a2").s("sine").gain(0.1), note("a2").s("sine").gain(0.1).hpf(2000))\n',
      { cycles: 2, flags: ['--strict'] });
    assert.equal(status, 0, output);
    const { left, sampleRate } = audio;
    const drop = dB(measureRms(left, sampleRate, 4.5, 6.5) / measureRms(left, sampleRate, 0.5, 2.5));
    assert.ok(drop < -30, `the highpassed note is only ${drop.toFixed(1)} dB quieter`);
  });

  test(`${name} plays lpf: a lowpass at 500 Hz all but silences 4 kHz`, () => {
    const { status, output, audio } = render(renderer,
      'setcpm(15)\ncat(note("c8").s("sine").gain(0.1), note("c8").s("sine").gain(0.1).lpf(500))\n',
      { cycles: 2, flags: ['--strict'] });
    assert.equal(status, 0, output);
    const { left, sampleRate } = audio;
    const drop = dB(measureRms(left, sampleRate, 4.5, 6.5) / measureRms(left, sampleRate, 0.5, 2.5));
    assert.ok(drop < -25, `the lowpassed note is only ${drop.toFixed(1)} dB quieter`);
  });

  test(`${name} plays distort: a sine comes out with odd harmonics`, () => {
    const { status, output, audio } = render(renderer,
      'setcpm(15)\ncat(note("a4").s("sine").gain(0.1), note("a4").s("sine").gain(0.1).distort("3:0.15"))\n',
      { cycles: 2, flags: ['--strict'] });
    assert.equal(status, 0, output);
    const { left, sampleRate } = audio;
    const third = (from) => dB(toneLevel(left, sampleRate, from, from + 2, 1320) / toneLevel(left, sampleRate, from, from + 2, 440));
    assert.ok(third(0.5) < -50, `the clean note's third harmonic is at ${third(0.5).toFixed(1)} dB`);
    assert.ok(third(4.5) > -30, `the distorted note's third harmonic is only at ${third(4.5).toFixed(1)} dB`);
  });

  for (const [source, code] of [['synth', BLIP], ['sample', 's("blip").gain(0.1)']]) {
    test(`${name} plays delay on a ${source}: echoes every delaytime, each at delayfeedback of the last`, () => {
      const { status, output, audio } = render(renderer,
        `setcpm(15)\n${code}.delay(0.5).delaytime(0.25).delayfeedback(0.5)\n`, { flags: ['--strict'] });
      assert.equal(status, 0, output);
      const { left, sampleRate } = audio;
      const [dry, gap, first, second] = [[0, 0.06], [0.1, 0.2], [0.25, 0.31], [0.5, 0.56]]
        .map(([from, to]) => peak(left, sampleRate, from, to));
      // Without a pan, superdough sends the event at its full level and plays it through a
      // centered panner, at 0.707 a side: the first echo, at delay 0.5, is 3 dB under the note.
      assert.ok(Math.abs(dB(first / dry) + 3) < 0.5, `first echo at ${dB(first / dry).toFixed(2)} dB`);
      assert.ok(Math.abs(dB(second / first) + 6) < 0.5, `second echo at ${dB(second / first).toFixed(2)} dB`);
      assert.ok(dB(gap / dry) < -40, `between them: ${dB(gap / dry).toFixed(1)} dB`);
    });
  }

  test(`${name} plays room: a tail that falls away over roomsize and ends at 1.5 times it`, () => {
    const { status, output, audio } = render(renderer,
      `setcpm(15)\ncat(${BLIP}, ${BLIP}.room(0.5).roomsize(1))\n`, { cycles: 2, flags: ['--strict'] });
    assert.equal(status, 0, output);
    const { left, sampleRate } = audio;
    const dry = peak(left, sampleRate, 0, 0.06);
    const tail = (from, to) => dB(measureRms(left, sampleRate, from, to) / dry);
    assert.ok(tail(0.05, 0.3) < -200 || measureRms(left, sampleRate, 0.05, 0.3) === 0, 'no tail without room');
    assert.ok(tail(4.05, 4.3) > -50, `the tail starts at ${tail(4.05, 4.3).toFixed(1)} dB`);
    assert.ok(tail(4.8, 5) < tail(4.05, 4.3) - 25, `by 0.8 s it is still at ${tail(4.8, 5).toFixed(1)} dB`);
    assert.equal(measureRms(left, sampleRate, 5.6, 5.9), 0, 'and nothing is left after 1.5 s');
  });

  test(`${name} holds a synth note for clip, as superdough does`, () => {
    const { status, output, audio } = render(renderer,
      'setcpm(15)\nnote("a4").s("sine").gain(0.1).clip(0.5)\n', { flags: ['--strict'] });
    assert.equal(status, 0, output);
    const { left, sampleRate } = audio;
    assert.ok(measureRms(left, sampleRate, 0.5, 1.5) > 0.001, 'the note plays');
    assert.equal(measureRms(left, sampleRate, 2.2, 3.5), 0, 'and stops at half the event');
  });
}
