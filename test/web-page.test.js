// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { decodePage, pageDocument, webAddress } from '../app/core/web-page.js';

const page = (html) => parseHTML(`<!doctype html>${html}`).document;
const URL_OF_PAGE = 'https://e.org/story/1';

test('an address can be typed without its scheme, and only the web is one', () => {
  for (const [typed, url] of [
    [' e.org/a b ', 'https://e.org/a%20b'], ['http://e.org/x#part', 'http://e.org/x'], ['localhost:8080/a', 'https://localhost:8080/a'],
    ['https://e.org/è', 'https://e.org/%C3%A8'], ['ftp://e.org', null], ['file:///C:/a.pdf', null], ['hello', null],
    ['two words', null], ['', null],
  ]) assert.equal(webAddress(typed), url, typed);
});

test('a page is read in the encoding it declares, or in the one it looks like', () => {
  const bytes = (text) => Uint8Array.from(text, (character) => character.charCodeAt(0));
  assert.equal(decodePage(bytes('caff\xe8'), 'ISO-8859-1'), 'caffè');
  assert.equal(decodePage(bytes('<meta charset="shift_jis">\x82\xa0'), null), '<meta charset="shift_jis">あ');
  assert.equal(decodePage(bytes('caff\xe8'), null), 'caffè');
  assert.equal(decodePage(new TextEncoder().encode('perché'), 'no-such-thing'), 'perché');
  assert.equal(decodePage(Uint8Array.of(0xef, 0xbb, 0xbf, 0xc3, 0xa8), 'latin1'), 'è');
});

test('a page becomes a document with the title of its tab, its language and the text without what is around it', () => {
  const made = pageDocument(page(`<html lang="en-GB"><head><title> A story:
    part | Site </title></head><body><header>Menu</header><div role="navigation">Links</div>
    <main><header><h2>Part one</h2></header><p>Once <a href="../2">upon</a>.</p></main><footer>Foot</footer></body></html>`), URL_OF_PAGE);
  assert.equal(made.title, 'A story: part | Site');
  assert.equal(made.text, '---\nlang: en-GB\nsource: https://e.org/story/1\n---\n\n# A story: part | Site\n\n## Part one\n\nOnce [upon](https://e.org/2).\n');
});

test('a page with a main heading does not get another one, and one all in its foot still gives its text', () => {
  const headed = pageDocument(page('<html><head><title>T</title></head><body><h1>H</h1><p>x</p></body></html>'), URL_OF_PAGE);
  assert.equal(headed.text, `---\nsource: ${URL_OF_PAGE}\n---\n\n# H\n\nx\n`);
  const foot = pageDocument(page('<html><body><footer>Only this</footer></body></html>'), URL_OF_PAGE);
  assert.equal(foot.title, 'e.org');
  assert.match(foot.text, /Only this/);
});

test('a page that needs its scripts has no text to make a document of', () => {
  assert.equal(pageDocument(page('<html><head><title>App</title></head><body><div id="root"></div><script>x</script></body></html>'), URL_OF_PAGE), null);
});
