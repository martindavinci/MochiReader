// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { textStats } from '../app/core/text-stats.js';
import { sizeText } from '../app/ui/file-info.js';

test('characters leave the line breaks out, and only lines with words count', () => {
  assert.deepEqual(textStats('One, two.\r\n\n  \nThree four-five'), { characters: 26, words: 5, lines: 2 });
  assert.deepEqual(textStats(''), { characters: 0, words: 0, lines: 0 });
});

test('a character outside the first plane is one, and words are found where no spaces part them', () => {
  assert.equal(textStats('a😀b').characters, 3);
  assert.ok(textStats('私は本を読みます', 'ja').words > 1);
  assert.equal(textStats('one two', 'not a tag!').words, 2);
});

test('a size is its bytes, beside the largest unit it reaches', () => {
  assert.equal(sizeText(512, 'en'), '512 bytes');
  assert.equal(sizeText(73271, 'en'), '71.6 kB (73,271 bytes)');
  assert.equal(sizeText(5 * 1024 * 1024, 'en'), '5 MB (5,242,880 bytes)');
});
