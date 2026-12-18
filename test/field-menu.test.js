// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { setLang } from '../app/core/i18n.js';
import { openFieldMenu, textFieldOf } from '../app/ui/field-menu.js';

const flush = () => new Promise((resolve) => {
  setTimeout(resolve, 0);
});

function setup(html = '<input type="text">') {
  const { document, window } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  window.HTMLElement.prototype.focus = function focus() {};
  return { document, window };
}

/** linkedom has no selection in a field: this one keeps its own, as a browser does. */
function selectable(field, value, start, end = start) {
  const typed = [];
  Object.assign(field, {
    value,
    selectionStart: start,
    selectionEnd: end,
    readOnly: false,
    disabled: false,
    setSelectionRange(from, to) {
      this.selectionStart = from;
      this.selectionEnd = to;
    },
    setRangeText(text, from, to) {
      this.value = this.value.slice(0, from) + text + this.value.slice(to);
      this.selectionStart = from + text.length;
      this.selectionEnd = this.selectionStart;
    },
    select() {
      this.setSelectionRange(0, this.value.length);
    },
  });
  field.addEventListener('input', () => typed.push(field.value));
  return typed;
}

function fakeClipboard(text = '') {
  return {
    text,
    readText: async function readText() {
      return this.text;
    },
    writeText: async function writeText(value) {
      this.text = value;
    },
  };
}

const items = (document) => [...document.querySelectorAll('.text-menu button')];
const choose = (document, window, label) => {
  const button = items(document).find((item) => item.textContent.startsWith(label));
  assert.equal(button.hasAttribute('disabled'), false, label);
  button.dispatchEvent(new window.Event('click'));
};

test('only a field that holds a line of text, or a text area, has the menu', () => {
  const { document } = setup('<input><input type="search"><input type="url"><textarea></textarea><input type="range"><input type="checkbox"><input type="email">');
  const [plain, search, url, area, range, box, email] = document.querySelectorAll('input, textarea');
  for (const field of [plain, search, url, area]) assert.equal(textFieldOf(field), field);
  for (const field of [range, box, email]) assert.equal(textFieldOf(field), null);
  assert.equal(textFieldOf(document.body), null);
});

test('paste puts the clipboard where the selection was, as one line, and says so to the field', async () => {
  setLang('en');
  const { document, window } = setup();
  const field = document.querySelector('input');
  const typed = selectable(field, 'https://old', 8, 11);
  openFieldMenu(field, { x: 1, y: 2 }, fakeClipboard('e.org/a\r\nb'));
  choose(document, window, 'Paste');
  await flush();
  assert.equal(field.value, 'https://e.org/a b');
  assert.deepEqual(typed, ['https://e.org/a b']);
  assert.equal(document.querySelector('.text-menu'), null);
});

test('cut and copy take the selection, and select all takes everything', async () => {
  setLang('en');
  const { document, window } = setup();
  const field = document.querySelector('input');
  selectable(field, 'one two', 4, 7);
  const clipboard = fakeClipboard();
  openFieldMenu(field, { x: 1, y: 2 }, clipboard);
  choose(document, window, 'Copy');
  assert.equal(clipboard.text, 'two');
  assert.equal(field.value, 'one two');
  openFieldMenu(field, { x: 1, y: 2 }, clipboard);
  choose(document, window, 'Cut');
  assert.equal(clipboard.text, 'two');
  assert.equal(field.value, 'one ');
  openFieldMenu(field, { x: 1, y: 2 }, clipboard);
  choose(document, window, 'Select all');
  assert.deepEqual([field.selectionStart, field.selectionEnd], [0, 4]);
});

test('with nothing selected there is nothing to cut or copy, and a read-only field takes no paste', () => {
  setLang('en');
  const { document } = setup();
  const field = document.querySelector('input');
  selectable(field, 'abc', 1);
  field.readOnly = true;
  openFieldMenu(field, { x: 1, y: 2 }, fakeClipboard('x'));
  const disabled = items(document).map((item) => item.hasAttribute('disabled'));
  assert.deepEqual(disabled, [true, true, true, false]);
});
