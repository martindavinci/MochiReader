// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser, parseHTML } from 'linkedom';
import { createNarration, parseClock, readSmil } from '../app/readers/narration.js';
import { NarrationEngine } from '../app/speech/engine-narration.js';
import { narratedBlocks } from '../app/speech/narrated.js';
import { SpeechPlayer } from '../app/speech/player.js';

const flush = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

const smil = (...pairs) => `<?xml version="1.0"?><smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body><seq>${pairs.join('')}</seq></body></smil>`;
const pair = (text, audio, begin, end) => `<par><text src="${text}"/><audio src="${audio}"${begin ? ` clipBegin="${begin}"` : ''}${end ? ` clipEnd="${end}"` : ''}/></par>`;
const xml = (text) => new DOMParser().parseFromString(text, 'application/xml');

test('the times of a recording are read in every way SMIL writes them', () => {
  const times = { '0:01:02.5': 62.5, '1:00:00': 3600, '02:30': 150, '12.25s': 12.25, '1500ms': 1.5, '2min': 120, '0.5h': 1800, 7: 7 };
  for (const [text, seconds] of Object.entries(times)) assert.equal(parseClock(text), seconds, text);
  for (const text of [null, '', 'soon', '-3s']) assert.equal(parseClock(text), null);
});

test('the clips name the files as the book does, and what has no sound is left out', () => {
  const doc = xml(smil(
    pair('../text/uno%20a.xhtml#p1', '../audio/a.mp3', '0s', '2s'),
    '<par><text src="../text/uno%20a.xhtml#p2"/></par>',
    pair('../text/uno%20a.xhtml#p3', '../audio/a.mp3', '2s', '2s'),
    pair('../text/uno%20a.xhtml#p4', '../audio/a.mp3', '2s'),
  ));
  assert.deepEqual(readSmil(doc, 'OPS/smil/one.smil'), [
    { page: 'OPS/text/uno a.xhtml', id: 'p1', audio: 'OPS/audio/a.mp3', begin: 0, end: 2 },
    { page: 'OPS/text/uno a.xhtml', id: 'p4', audio: 'OPS/audio/a.mp3', begin: 2, end: null },
  ]);
});

test('a book gives the clips of one section, with one recording for each file', async () => {
  const files = { 'OPS/a.smil': smil(pair('one.xhtml#x', 'a.mp3', '0s', '1s'), pair('two.xhtml#y', 'a.mp3', '1s', '2s'), pair('one.xhtml#z', 'a.mp3', '2s', '3s')) };
  const book = {
    sections: [{ id: 'OPS/cover.xhtml' }, { id: 'OPS/one.xhtml', mediaOverlay: { href: 'OPS/a.smil' } }],
    loadText: async (name) => files[name] ?? null,
    loadBlob: async (name) => (name === 'OPS/a.mp3' ? 'sound' : null),
  };
  const narration = createNarration(book, { parser: new DOMParser() });
  assert.deepEqual(await narration.clips(0), []);
  const clips = await narration.clips(1);
  assert.deepEqual(clips.map(({ id, begin, end }) => [id, begin, end]), [['x', 0, 1], ['z', 2, 3]]);
  assert.ok(clips[0].source === clips[1].source);
  assert.equal(await clips[0].source.load(), 'sound');
  assert.equal(createNarration({ sections: [{ id: 'a' }] }), null);
});

function page(body) {
  const { document } = parseHTML(`<!doctype html><html><body>${body}</body></html>`);
  return document;
}
const clip = (id, begin = 0, end = 1, source = { load: async () => 'sound' }) => ({ id, source, begin, end });

test('each clip is read in the place of its element, with the ones of the same block together', () => {
  const document = page('<h2 id="h">Titolo</h2><p><span id="a">Uno. Due.</span> <span id="b">Tre.</span></p><p id="c"><img src="x.png"></p>');
  const blocks = narratedBlocks(document.body, ['h', 'a', 'b', 'c', 'gone'].map((id) => clip(id)), { lang: 'it' });
  assert.deepEqual(blocks.map(({ kind, level, narrated, sentences }) => [kind, level, narrated, sentences.map(({ text }) => text)]), [
    ['heading', 2, true, ['Titolo']],
    ['para', undefined, true, ['Uno. Due.', 'Tre.']],
    ['para', undefined, true, ['']],
    ['para', undefined, true, ['']],
  ]);
  const [first] = blocks[1].sentences;
  assert.deepEqual([first.start.offset, first.end.offset], [0, 9]);
  assert.ok(first.start.node === document.getElementById('a').firstChild);
  assert.equal(blocks[2].sentences[0].start, null);
});

/** An audio whose time goes on only when the test says so, and the timers that go by it. */
function harness() {
  let timers = [];
  const audios = [];
  const makeAudio = () => {
    const listeners = {};
    const audio = {
      currentTime: 0, paused: true, playbackRate: 1, volume: 1, readyState: 1, seeks: [],
      addEventListener: (type, callback) => {
        (listeners[type] ??= []).push(callback);
      },
      emit: (type) => (listeners[type] ?? []).forEach((callback) => callback()),
      removeAttribute: () => {},
      play: async () => {
        audio.paused = false;
      },
      pause: () => {
        audio.paused = true;
      },
    };
    let time = 0;
    Object.defineProperty(audio, 'currentTime', {
      get: () => time,
      set: (value) => {
        audio.seeks.push(value);
        time = value;
      },
    });
    audio.advance = (seconds) => {
      time += seconds;
    };
    audios.push(audio);
    return audio;
  };
  const urls = { open: 0, createObjectURL: () => { urls.open += 1; return 'blob:x'; }, revokeObjectURL: () => { urls.open -= 1; } };
  const engine = new NarrationEngine({
    makeAudio,
    urls,
    timers: {
      set: (callback, ms) => {
        const timer = { callback, ms };
        timers.push(timer);
        return timer;
      },
      clear: (timer) => {
        timers = timers.filter((other) => other !== timer);
      },
    },
  });
  /** The recording goes on for `seconds`, and the timers due by then ring. */
  const pass = async (seconds) => {
    const audio = audios.at(-1);
    if (!audio.paused) audio.advance(seconds * audio.playbackRate);
    const due = timers.filter(({ ms }) => ms <= seconds * 1000 + 1);
    timers = timers.filter((timer) => !due.includes(timer));
    due.forEach(({ callback }) => callback());
    await flush();
  };
  return { engine, audios, urls, pass, waits: () => timers.map(({ ms }) => Math.round(ms)) };
}

test('clips one after the other play on without a break, and the recording stops after the last', async () => {
  const { engine, audios, urls, pass } = harness();
  const source = { load: async () => 'sound' };
  const first = engine.speak('', { clip: clip('a', 1, 3, source) });
  await flush();
  const [audio] = audios;
  assert.deepEqual([audio.paused, audio.seeks], [false, [1]]);
  await pass(2);
  assert.equal(await first, 'end');
  assert.equal(audio.paused, false);
  const second = engine.speak('', { clip: clip('b', 3.4, 4, source) });
  await flush();
  assert.deepEqual(audio.seeks, [1], 'the pause of who reads is kept');
  await pass(1);
  assert.equal(await second, 'end');
  await pass(0.1);
  assert.equal(audio.paused, true);
  assert.equal(audios.length, 1);
  engine.release();
  assert.equal(urls.open, 0);
});

test('a stop leaves the place, a resume takes it up, and the same clip asked again starts over', async () => {
  const { engine, audios, pass } = harness();
  const one = clip('a', 0, 10);
  const first = engine.speak('', { clip: one });
  await flush();
  await pass(4);
  engine.stop();
  assert.equal(await first, 'stopped');
  assert.equal(audios[0].paused, true);
  engine.speak('', { clip: one, resumed: true });
  await flush();
  assert.equal(audios[0].currentTime, 4);
  engine.stop();
  engine.speak('', { clip: one });
  await flush();
  assert.equal(audios[0].currentTime, 0);
});

test('a new speed or volume reaches the recording, and its end comes sooner', async () => {
  const { engine, audios, pass, waits } = harness();
  const said = engine.speak('', { clip: clip('a', 0, 10), volume: 0.5 });
  await flush();
  assert.equal(audios[0].volume, 0.5);
  assert.deepEqual(waits(), [10000]);
  engine.setRate(2);
  engine.setVolume(0.2);
  assert.deepEqual([audios[0].playbackRate, audios[0].volume, waits()], [2, 0.2, [5000]]);
  await pass(5);
  assert.equal(await said, 'end');
});

test('a clip without an end lasts as long as its recording, and one that cannot be played is an error', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { engine, audios, waits } = harness();
  const said = engine.speak('', { clip: clip('a', 0, null) });
  await flush();
  assert.deepEqual(waits(), []);
  audios[0].emit('ended');
  assert.equal(await said, 'end');
  const gone = { load: async () => { throw new Error('gone'); } };
  assert.equal(await engine.speak('', { clip: clip('b', 0, 1, gone) }), 'error');
  const broken = engine.speak('', { clip: clip('c', 0, 9) });
  await flush();
  audios.at(-1).emit('error');
  assert.equal(await broken, 'error');
});

test('a recording that arrives after another was asked for is not played', async () => {
  const { engine, audios } = harness();
  let arrive;
  const late = engine.speak('', { clip: clip('a', 0, 1, { load: () => new Promise((resolve) => { arrive = resolve; }) }) });
  engine.speak('', { clip: clip('b') });
  await flush();
  arrive('sound');
  await flush();
  assert.equal(await late, 'stopped');
  assert.equal(audios.length, 1);
});

test('the player gives the clip, says when it goes on after a pause, and adds no pause of its own', async () => {
  const calls = [];
  const sleeps = [];
  let finish;
  const engine = {
    speak: (text, options) => {
      calls.push(options);
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    stop: () => finish('stopped'),
  };
  const player = new SpeechPlayer({ engine, sleep: async (ms) => sleeps.push(ms) });
  const block = (id) => ({ kind: 'heading', level: 1, line: null, narrated: true, sentences: [{ text: id, start: null, end: null, clip: clip(id) }] });
  player.load([block('a'), block('b')]);
  player.play();
  await flush();
  player.pause();
  player.resume();
  await flush();
  finish('end');
  await flush();
  assert.deepEqual(calls.map(({ clip: { id }, resumed }) => [id, resumed]), [['a', false], ['a', true], ['b', false]]);
  assert.deepEqual(sleeps, []);
  player.stop();
});
