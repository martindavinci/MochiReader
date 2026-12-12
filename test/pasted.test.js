// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { looksLikeMarkdown, pastedFile } from '../app/core/pasted.js';

test('the marks of Markdown tell it from a plain text', () => {
  for (const text of [
    '# Title\n\nText.', 'Some **bold** text.', 'See [the site](https://e.org).', 'A [[note]] of the vault.',
    '```js\nx\n```', '* one\n* two', '1. one\n2. two', '| a | b |\n| --- | --- |\n| 1 | 2 |', '- [ ] to do',
  ]) assert.equal(looksLikeMarkdown(text), true, text);
  for (const text of [
    'Plain text.\n\nWith two paragraphs.', '- Come stai?\n- Bene, grazie.', 'I am #1 here, at 5 * 3 * 2.', '#hashtag',
    '1984. That was the year.', 'A price [net] (gross).', 'snake_case_name and __init__', 'One\n---\nTwo',
  ]) assert.equal(looksLikeMarkdown(text), false, text);
});

test('the file goes by the first line with words, without its marks and not too long', () => {
  const title = (text) => pastedFile(text, 'Pasted').title;
  assert.equal(title('\n\n***\n## The *first* [line](https://e.org)\nMore'), 'The first line');
  assert.equal(title('1. One thing\n2. Two'), 'One thing');
  assert.equal(title('???'), 'Pasted');
  const long = title('word '.repeat(40));
  assert.ok(long.length <= 60 && long.endsWith('word'), long);
});

test('half of a character does not reach the app, which would refuse it', () => {
  assert.equal(pastedFile('a\ud83d', 'Pasted').text, 'a\ufffd');
});
