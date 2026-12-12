// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { sectionStartsChapter, startsChapter } from '../app/speech/chapters.js';

const heading = (level) => ({ kind: 'heading', level, sentences: [{}] });
const para = { kind: 'para', sentences: [{}] };
const silent = { kind: 'para', sentences: [] };
const starts = (blocks) => blocks.map((block, at) => at).filter((at) => at > 0 && startsChapter(blocks, at));

test('the chapters of a document are its highest headings that come more than once', () => {
  assert.deepEqual(starts([heading(1), para, heading(2), para, heading(3), para, heading(2), para]), [2, 6]);
  assert.deepEqual(starts([heading(1), para, heading(1), para]), [2]);
  assert.deepEqual(starts([heading(1), para, heading(2), para]), []);
  assert.deepEqual(starts([para, para]), []);
});

test('a heading right under another opens no chapter of its own', () => {
  assert.deepEqual(starts([para, heading(1), silent, heading(2), para, heading(1), heading(2), para]), [1, 5]);
});

test('inside a file of a book only the top of the contents counts, whatever the headings', () => {
  const one = {};
  const two = {};
  const blocks = [heading(2), para, heading(2), para];
  assert.equal(startsChapter(blocks, 2, { from: { entry: {}, top: one }, to: { entry: {}, top: one } }), false);
  assert.equal(startsChapter(blocks, 2, { from: { entry: one, top: one }, to: { entry: two, top: two } }), true);
});

test('a section opens a chapter by its entry of the contents, its heading, or with no contents at all', () => {
  const one = { entry: {}, top: null };
  const two = { entry: {}, top: null };
  const at = (blocks, places) => sectionStartsChapter(blocks, { afterHeading: false, ...places });
  assert.equal(at([para], { from: one, to: one }), false);
  assert.equal(at([para], { from: one, to: two }), true);
  assert.equal(at([silent, heading(1)], { from: one, to: one }), true);
  assert.equal(at([para], { from: null, to: null }), true);
  assert.equal(at([heading(1)], { afterHeading: true, from: one, to: two }), false);
});
