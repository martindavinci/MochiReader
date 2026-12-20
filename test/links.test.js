// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { isWebLink, linkAction, linkToCopy } from '../app/core/links.js';

const token = (path) => Buffer.from(path, 'utf8').toString('base64url');

test('a document link opens a tab on the path it names', () => {
  const path = 'C:\\x\\Garden Essentials_ è, vale.md';
  assert.deepEqual(linkAction(`mochi-doc:${token(path)}`), { type: 'doc', path });
});

test('a damaged document link does nothing', () => {
  assert.equal(linkAction('mochi-doc:'), null);
  assert.equal(linkAction('mochi-doc:not base64!'), null);
  assert.equal(linkAction(`mochi-doc:${Buffer.from([0xff, 0xfe]).toString('base64url')}`), null);
});

test('web and mail links go to the system', () => {
  for (const url of ['http://e.org/x', 'https://e.org', 'HTTPS://E.ORG', 'mailto:a@e.org']) {
    assert.deepEqual(linkAction(url), { type: 'external', url });
  }
});

test('an anchor scrolls to its decoded id', () => {
  assert.deepEqual(linkAction('#fn-1'), { type: 'anchor', id: 'fn-1' });
  assert.deepEqual(linkAction('#caff%C3%A8'), { type: 'anchor', id: 'caffè' });
  assert.deepEqual(linkAction('#100%'), { type: 'anchor', id: '100%' });
});

test('everything else is ignored', () => {
  for (const href of ['javascript:x()', 'file:///C:/x.md', 'ftp://e.org', 'a/b.md', '#', '', null, undefined]) {
    assert.equal(linkAction(href), null, String(href));
  }
});

test('copying a link gives the web address, or the bare address of a mail, and nothing for a link inside the app', () => {
  assert.equal(linkToCopy(' https://e.org/a?b=1#c '), 'https://e.org/a?b=1#c');
  assert.equal(linkToCopy('mailto:a%2Bb@e.org?subject=Hi'), 'a+b@e.org');
  assert.equal(linkToCopy('MAILTO:a@e.org'), 'a@e.org');
  assert.equal(linkToCopy('#fn-1'), null);
  assert.equal(linkToCopy(`mochi-doc:${token('C:\\x.md')}`), null);
  assert.equal(linkToCopy(null), null);
});

test('only a link to a web page can also be opened in the app', () => {
  for (const url of ['http://e.org/x', 'HTTPS://E.ORG']) assert.equal(isWebLink(url), true, url);
  for (const url of ['mailto:a@e.org', 'ftp://e.org', 'e.org']) assert.equal(isWebLink(url), false, url);
});
