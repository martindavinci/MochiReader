// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { setLang } from '../app/core/i18n.js';
import en from '../app/lang/en.js';
import { createSearch } from '../app/ui/search-panel.js';

const TYPED_MS = 320;
const after = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});
const match = (section, nth, label = `Chapter ${section}`) => ({ section, at: section, nth, label, excerpt: { pre: 'the ', match: 'word', post: ' here' } });

function setup(parts = [[match(0, 0), match(0, 1)], [], [match(2, 0)]], here = 0) {
  setLang('en');
  const { document, window } = parseHTML('<!doctype html><html><body><aside id="panel"></aside></body></html>');
  window.HTMLElement.prototype.focus = function focus() {};
  const host = document.getElementById('panel');
  const went = [];
  const reader = {
    asked: [],
    marked: [],
    cleared: 0,
    async* search(query) {
      reader.asked.push(query);
      yield* parts;
    },
    searchAt: () => here,
    markFound: (query, at) => reader.marked.push([query, at]),
    clearFound: () => {
      reader.cleared += 1;
    },
  };
  const entry = { reader };
  const search = createSearch(host, { onGo: async (of, found) => went.push(found) });
  const input = () => host.querySelector('.find-input');
  const type = async (text) => {
    input().value = text;
    input().dispatchEvent(new window.Event('input'));
    await after(TYPED_MS);
  };
  const press = async (key, shiftKey = false) => {
    const event = new window.Event('keydown', { cancelable: true });
    Object.assign(event, { key, shiftKey });
    input().dispatchEvent(event);
    await after(20);
  };
  return { host, window, entry, reader, search, went, type, press, count: () => host.querySelector('.find-count').textContent };
}

test('what is typed is looked for, and the results are listed under their chapters', async () => {
  const { host, entry, reader, search, type, count } = setup();
  search.open(entry);
  await type('w');
  assert.deepEqual(reader.asked, [], 'one letter is in every word');
  await type('word');
  assert.deepEqual(reader.asked, ['word']);
  assert.equal(count(), '3');
  assert.deepEqual([...host.querySelectorAll('.option-group')].map((title) => title.textContent), ['Chapter 0', 'Chapter 2']);
  const rows = host.querySelectorAll('.find-result');
  assert.equal(rows.length, 3);
  assert.equal(rows[0].textContent, 'the word here');
  assert.equal(rows[0].querySelector('mark').textContent, 'word');
});

test('a character of Chinese is enough, and with nothing found the panel says so', async () => {
  const { entry, reader, search, type, count } = setup([[]]);
  search.open(entry);
  await type('水');
  assert.deepEqual(reader.asked, ['水']);
  assert.equal(count(), en['find.none']);
});

test('Enter goes to the first result from the place on screen, then to the next, around the end, and back', async () => {
  const { host, entry, search, went, type, press, count } = setup(undefined, 1);
  search.open(entry);
  await type('word');
  await press('Enter');
  assert.deepEqual([went.at(-1).section, count()], [2, '3/3']);
  assert.ok(host.querySelector('.find').classList.contains('compact'), 'the list makes room for the text');
  await press('Enter');
  assert.equal(count(), '1/3');
  await press('Enter', true);
  assert.equal(count(), '3/3');
  assert.equal(host.querySelectorAll('[aria-current="true"]').length, 1);
});

test('a step asked for before the results are there waits for them', async () => {
  const { entry, host, window, search, went } = setup();
  search.open(entry);
  const input = host.querySelector('.find-input');
  input.value = 'word';
  input.dispatchEvent(new window.Event('input'));
  search.step(1);
  await after(50);
  assert.equal(went.length, 1);
});

test('a result pressed is gone to, and the words and the results are there when the panel comes back', async () => {
  const { host, window, entry, reader, search, went, type, count } = setup();
  search.open(entry);
  await type('word');
  host.querySelectorAll('.find-result')[1].dispatchEvent(new window.Event('click'));
  await after(20);
  assert.equal(went.at(-1).nth, 1);
  const cleared = reader.cleared;
  search.closed();
  assert.equal(reader.cleared, cleared + 1);
  assert.equal(search.hasQuery(), true);
  search.open(entry, { compact: true });
  assert.equal(count(), '2/3');
  assert.equal(reader.asked.length, 1, 'not searched again');
  assert.equal(reader.marked.at(-1)[1], went.at(-1));
  const other = { reader: { ...reader, asked: [] } };
  search.closed();
  search.open(other);
  await after(50);
  assert.equal(reader.asked.length, 2, 'another document is');
});

test('a text read again, or in the other language, is searched again before a step', async () => {
  const { entry, reader, search, type, went } = setup();
  let side = 'original';
  reader.translation = { side: () => side };
  search.open(entry);
  await type('word');
  side = 'translated';
  search.step(1);
  await after(50);
  assert.equal(reader.asked.length, 2);
  assert.equal(went.length, 1);
});

test('past the most results the list stops and says so', async () => {
  const { host, entry, search, type, count } = setup([Array.from({ length: 1200 }, (_, nth) => match(0, nth)), [match(1, 0)]]);
  search.open(entry);
  await type('word');
  assert.equal(host.querySelectorAll('.find-result').length, 1000);
  assert.equal(count(), '1000+');
  assert.equal(host.querySelector('.find-most').hidden, false);
});
