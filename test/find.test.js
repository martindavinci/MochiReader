// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { createFoundMarks, findIn, foldQuery, FOUND_HIGHLIGHT, FOUND_NOW_HIGHLIGHT, rangeOf } from '../app/core/find.js';
import { withHighlights } from './speech-fakes.js';

function page(html) {
  const { document } = parseHTML(`<!doctype html><html><head><title>casa</title></head><body>${html}</body></html>`);
  withHighlights(document);
  return document;
}
const words = (html, query, options) => findIn(page(html).body, query, options).map(({ excerpt }) => excerpt.match);

test('words are found whatever their capitals, accents and quotes', () => {
  assert.deepEqual(words('<p>Perché no? PERCHE sì.</p>', 'perché'), ['Perché', 'PERCHE']);
  assert.deepEqual(words('<p>Perche\u0301 no?</p>', 'perche'), ['Perche\u0301'.slice(0, 6)]);
  assert.deepEqual(words('<p>l’amico di «Anna»</p>', 'l\'amico di "anna"'), ['l’amico di «Anna»']);
  assert.deepEqual(words('<p>an ef\ufb01cient of\u00adfice</p>', 'office'), ['office']);
  assert.deepEqual(words('<p>an ef\ufb01cient one</p>', 'efficient'), ['ef\ufb01cient']);
  assert.deepEqual(words('<p>かばん</p>', 'がばん'), [], 'two letters of Japanese, not one with an accent');
  assert.deepEqual(words('<p>𝒜 long 👍 thumb</p>', '👍 thumb'), ['👍 thumb']);
});

test('spaces count as one, and words go on across the marks of a text but not across blocks', () => {
  assert.deepEqual(words('<p>una\n   <b>bella</b>&nbsp;<i>gior</i>nata</p>', 'una bella  giornata'), ['una bella giornata']);
  assert.deepEqual(words('<p>fine</p><p>inizio</p>', 'fineinizio'), []);
  assert.deepEqual(words('<p>fine</p><p>inizio</p>', 'fine inizio'), []);
  assert.deepEqual(words('<p>fine<br>inizio</p>', 'fine inizio'), []);
});

test('what is no text, and what is left out, is not searched', () => {
  assert.deepEqual(words('<script>casa</script><style>casa</style><p>casa</p>', 'casa'), ['casa']);
  assert.deepEqual(words('<p>casa <span hidden>casa</span></p>', 'casa', { skip: '[hidden]' }), ['casa']);
  assert.deepEqual(words('<p>casa</p>', '   '), []);
  assert.equal(foldQuery('  Così \n È '), 'cosi e');
});

test('a result covers its words on the page, and tells what is around them in its block', () => {
  const doc = page(`<p>${'prima '.repeat(20)}</p><p>${'a '.repeat(60)}la <b>ca</b>sa rossa.</p>`);
  const [found] = findIn(doc.body, 'casa');
  const range = rangeOf(found);
  assert.equal(range.startContainer.data, 'ca');
  assert.equal(range.startOffset, 0);
  assert.equal(range.endOffset, 2);
  assert.equal(found.excerpt.post, ' rossa.');
  assert.match(found.excerpt.pre, /^…[a ]+la $/);
  assert.equal(findIn(doc.body, 'prima').length, 20);
  assert.equal(findIn(doc.body, 'prima', { most: 3 }).length, 3);
});

test('a page nested deeper than the stack is searched too', () => {
  const doc = page('');
  let at = doc.body;
  for (let depth = 0; depth < 20000; depth += 1) {
    const inner = doc.createElement('b');
    at.appendChild(inner);
    at = inner;
  }
  at.appendChild(doc.createTextNode('in fondo'));
  assert.equal(findIn(doc.body, 'fondo').length, 1);
});

test('the marks are in the window of each page, and go all together', () => {
  const doc = page('<p>casa e casa</p>');
  const window = doc.defaultView;
  const marks = createFoundMarks();
  const ranges = findIn(doc.body, 'casa').map(rangeOf);
  marks.show([{ window, ranges, now: ranges[1] }, { window: null, ranges: [] }]);
  assert.deepEqual(window.CSS.highlights.get(FOUND_HIGHLIGHT).ranges, ranges);
  assert.deepEqual(window.CSS.highlights.get(FOUND_NOW_HIGHLIGHT).ranges, [ranges[1]]);
  marks.clear();
  assert.equal(window.CSS.highlights.size, 0);
});
