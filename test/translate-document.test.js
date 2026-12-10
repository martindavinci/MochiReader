// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { createDocumentTranslation, fingerprint, groupBlocks } from '../app/translate/document-translation.js';
import { MissingModelsError } from '../app/translate/models.js';
import { ORIG_ATTR, TR_ATTR } from '../app/translate/marks.js';

const PAIRS = [{ id: 'en-it', from: 'en', to: 'it', installed: '2.1' }];

function page(html) {
  const { document } = parseHTML(`<!doctype html><html><head></head><body><article>${html}</article></body></html>`);
  return document.querySelector('article');
}

/** The commands of the app a translation calls, with the cache and the state kept here. */
function fakes({ saved = null, pairs = PAIRS } = {}) {
  const state = new Map(saved ? [['doc', saved]] : []);
  const cache = new Map();
  const calls = [];
  const invoke = async (command, args) => {
    calls.push([command, args]);
    switch (command) {
      case 'tr_catalog': return { pairs };
      case 'state_get_translation': return state.get(args.key) ?? null;
      case 'state_set_translation': state.set(args.key, args.main); return null;
      case 'tr_cache_get': return cache.get(`${args.key}/${args.section}`) ?? null;
      case 'tr_cache_put': cache.set(`${args.key}/${args.section}`, args.texts); return null;
      case 'tr_cache_sections': return [];
      default: return null;
    }
  };
  const translated = [];
  const makeEngine = () => ({
    translate: async (from, to, htmls) => {
      translated.push(htmls);
      return htmls.map((html) => `[${to}] ${html}`);
    },
    close: async () => {},
  });
  return { invoke, makeEngine, state, cache, calls, translated };
}

function translationOf(article, made, options = {}) {
  return createDocumentTranslation({
    key: 'doc', cacheKey: 'doc#1', lang: 'en', target: 'it', layout: 'single', article, filled: Promise.resolve(),
    currentBlock: () => null, invoke: made.invoke, makeEngine: made.makeEngine, ...options,
  });
}

const settled = () => new Promise((resolve) => { setTimeout(resolve, 10); });

test('the blocks of a document go in groups of about a page, in order, none empty', () => {
  const article = page('<p>aaaa</p><p>bbbb</p><p>cccc</p><p>dd</p>');
  const groups = groupBlocks([...article.children], 8);
  assert.deepEqual(groups.map((group) => group.map((block) => block.textContent)), [['aaaa', 'bbbb'], ['cccc', 'dd']]);
  assert.deepEqual(groupBlocks([]), []);
});

test('the fingerprint of a text is the same each time and differs for another text', () => {
  assert.equal(fingerprint('<p>One.</p>'), fingerprint('<p>One.</p>'));
  assert.notEqual(fingerprint('<p>One.</p>'), fingerprint('<p>Two.</p>'));
});

test('a document in the language it would be translated into, or in none known, cannot be translated', () => {
  const made = fakes();
  assert.equal(translationOf(page('<p>Ciao.</p>'), made, { lang: 'it' }).available, false);
  assert.equal(translationOf(page('<p>x</p>'), made, { lang: null }).available, false);
  assert.equal(translationOf(page('<p>x</p>'), made).available, true);
});

test('a document that does not say its language is in the language of its text', () => {
  const text = 'The house is on the hill and the road goes down to the river where the children play in the water.';
  const translation = translationOf(page(`<p>${text}</p><p>${text}</p>`), fakes(), { lang: null });
  assert.equal(translation.available, true);
});

test('Tradotto translates the document, keeps it under the text it was made from, and reads it in the target', async () => {
  const article = page('<h1 data-sourcepos="1:1-1:1">Title</h1><p data-sourcepos="2:1-2:1">One <em>two</em>.</p>');
  const made = fakes();
  const translation = translationOf(article, made);
  const changes = [];
  translation.onChange((main) => changes.push(main));
  await translation.setMain('translated');
  await translation.speechReady();
  assert.equal(translation.main(), 'translated');
  assert.equal(translation.lang(), 'it');
  assert.deepEqual(changes, ['translated']);
  assert.equal(made.state.get('doc'), 'translated');
  assert.deepEqual(made.cache.get('doc#1/0'), ['[it] Title', '[it] One <em>two</em>.']);
  const paragraph = article.querySelector('p');
  assert.equal(paragraph.getAttribute('data-sourcepos'), '2:1-2:1');
  assert.equal(paragraph.querySelector(`[${ORIG_ATTR}]`).hasAttribute('data-noread'), true);
  assert.equal(paragraph.querySelector(`[${TR_ATTR}]`).innerHTML, '[it] One <em>two</em>.');
  assert.equal(article.getAttribute('data-mochi-main'), 'translated');
  assert.ok(article.ownerDocument.getElementById('mochi-document-translation'));
  translation.close();
});

test('Originale reads the document in its language again, with the translation kept but not read', async () => {
  const article = page('<p data-sourcepos="1:1-1:1">One.</p>');
  const translation = translationOf(article, fakes(), { layout: 'columns' });
  await translation.setMain('translated');
  await translation.speechReady();
  await translation.setMain('original');
  assert.equal(translation.lang(), null);
  assert.equal(article.getAttribute('data-mochi-layout'), 'columns');
  assert.equal(article.querySelector(`[${ORIG_ATTR}]`).hasAttribute('data-noread'), false);
  assert.equal(article.querySelector(`[${TR_ATTR}]`).hasAttribute('data-noread'), true);
  translation.close();
});

test('the language chosen for a document comes back when it opens again', async () => {
  const article = page('<p data-sourcepos="1:1-1:1">One.</p>');
  const translation = translationOf(article, fakes({ saved: 'translated' }));
  await translation.restore();
  assert.equal(translation.main(), 'translated');
  await settled();
  assert.ok(article.querySelector(`[${TR_ATTR}]`));
  translation.close();
});

test('Tradotto without its models says which ones are missing and changes nothing', async () => {
  const made = fakes({ pairs: [{ id: 'en-it', from: 'en', to: 'it', installed: null }] });
  const translation = translationOf(page('<p>One.</p>'), made);
  await assert.rejects(translation.setMain('translated'), (error) => error instanceof MissingModelsError);
  assert.equal(translation.main(), null);
  assert.equal(made.state.has('doc'), false);
});

test('the voice waits for the text from the place on screen to the end, the place first', async () => {
  const blocks = Array.from({ length: 6 }, (_, i) => `<p data-sourcepos="${i + 1}:1-${i + 1}:1">${'x'.repeat(3000)}${i}</p>`);
  const article = page(blocks.join(''));
  const made = fakes();
  const here = () => article.children[4];
  const translation = translationOf(article, made, { currentBlock: here });
  await translation.setMain('translated');
  await translation.speechReady();
  const sections = made.calls.filter(([command]) => command === 'tr_cache_put').map(([, args]) => args.section);
  assert.equal(sections[0], 2);
  for (const block of [...article.children].slice(4)) assert.ok(block.querySelector(`[${TR_ATTR}]`));
  translation.close();
});
