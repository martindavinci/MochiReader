// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { setLang } from '../app/core/i18n.js';
import en from '../app/lang/en.js';
import { mountDocumentChrome } from '../app/ui/document-chrome.js';

function fakeTranslation() {
  const changes = [];
  return {
    current: null,
    main() { return this.current; },
    progress: () => null,
    onChange: (callback) => changes.push(callback),
    onProgress: () => {},
    change(next) { this.current = next; changes.forEach((callback) => callback(next)); },
  };
}

function mount() {
  setLang('en');
  const { document, window } = parseHTML('<!doctype html><html><body><section class="pane"><article><p>x</p></article></section></body></html>');
  globalThis.document = document;
  const pane = document.querySelector('.pane');
  const translation = fakeTranslation();
  const chosen = [];
  const chrome = mountDocumentChrome(pane, translation, { onTranslate: (main) => chosen.push(main) });
  const click = (element) => element.dispatchEvent(new window.Event('click'));
  return { pane, translation, chrome, chosen, click };
}

test('a document that can be translated has Originale and Tradotto above its text, taking no room from it', () => {
  const { pane, translation, chosen, click } = mount();
  assert.equal(pane.firstElementChild.className, 'doc-translate-bar');
  const [original, translated] = pane.querySelectorAll('.doc-translate .book-translate button');
  assert.equal(original.textContent, en['translate.original']);
  assert.equal(original.getAttribute('aria-pressed'), 'true');
  click(translated);
  assert.deepEqual(chosen, ['translated']);
  translation.change('translated');
  assert.equal(translated.getAttribute('aria-pressed'), 'true');
});

test('the offer of a model download covers the document until it is answered, and the chrome leaves with the tab', () => {
  const { pane, chrome } = mount();
  const offer = pane.querySelector('.doc-offer');
  assert.equal(offer.hidden, true);
  let accepted = 0;
  chrome.offerDownload({ text: 'Needs a model', onAccept: () => { accepted += 1; } });
  assert.equal(offer.hidden, false);
  chrome.showStatus('Downloading 40%');
  assert.equal(pane.querySelector('.book-translate-status').textContent, 'Downloading 40%');
  chrome.destroy();
  assert.equal(pane.querySelector('.doc-translate-bar'), null);
  assert.equal(pane.querySelector('.doc-offer'), null);
  assert.equal(accepted, 0);
});
