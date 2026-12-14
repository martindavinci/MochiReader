// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser, parseHTML } from 'linkedom';
import { translatedPages, translatedText } from '../app/translate/export.js';

globalThis.DOMParser = DOMParser;

const section = (id, body, texts, inOrder = true) => ({
  id, inOrder, texts, doc: parseHTML(`<!doctype html><html lang="en"><head></head><body>${body}</body></html>`).document,
});

const translation = (...sections) => ({
  target: () => 'it',
  async* parts() {
    yield* sections;
  },
});

const book = () => translation(
  section('cover.xhtml', '<img src="a.png">', []),
  section('one.xhtml', '<h1>One</h1><p>Hello <img src="b.png"> you</p><p>Same</p>', ['Uno', 'Ciao <img src="x"> <b>tu</b>', null]),
  section('two.xhtml', '<p>Two</p>', null),
  section('notes.xhtml', '<p>Note</p>', ['Nota'], false),
);

const serializer = { serializeToString: (doc) => doc.toString() };

test('the pages of an EPUB are the translated ones alone, with their own pictures and language', async () => {
  const { pages, done, total } = await translatedPages(book(), { serializer });
  assert.deepEqual(Object.keys(pages), ['one.xhtml', 'notes.xhtml']);
  assert.match(pages['one.xhtml'], /<h1>Uno<\/h1><p>Ciao <img src="b\.png"> <b>tu<\/b><\/p><p>Same<\/p>/);
  assert.match(pages['one.xhtml'], /lang="it"/);
  assert.deepEqual([done, total], [2, 3]);
});

test('the text of a book goes in the order it is read, with what is not translated yet in its own language', async () => {
  const markdown = await translatedText(book(), { title: 'A book', plain: false });
  assert.equal(markdown.text, '---\nlang: it\n---\n\n# A book\n\n# Uno\n\nCiao **tu**\n\nSame\n\nTwo\n');
  const plain = await translatedText(book(), { title: 'A book', plain: true });
  assert.equal(plain.text, 'A book\n\nUno\n\nCiao tu\n\nSame\n\nTwo\n');
  assert.deepEqual([plain.done, plain.total], [2, 3]);
});

test('texts made for another page are not put in this one', async () => {
  const { pages, done } = await translatedPages(translation(section('a.xhtml', '<p>A</p><p>B</p>', ['X'])), { serializer });
  assert.deepEqual(pages, {});
  assert.equal(done, 0);
});

test('a page that declared another encoding says it is in the one it is written in', async () => {
  const old = { serializeToString: () => '<?xml version="1.0" encoding=\'ISO-8859-1\'?><html/>' };
  const { pages } = await translatedPages(translation(section('a.xhtml', '<p>A</p>', ['X'])), { serializer: old });
  assert.equal(pages['a.xhtml'], '<?xml version="1.0" encoding="UTF-8"?><html/>');
});
