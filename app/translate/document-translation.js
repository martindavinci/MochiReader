// SPDX-License-Identifier: GPL-3.0-or-later
// The translation of a document open in a tab (Markdown, text, Word, OpenDocument, RTF): its blocks in groups, each
// translated and kept on disk like a chapter of a book, the group on screen first and then the rest in order. The
// document is translated only once Tradotto has been chosen for it.
import { bilingualCss, blockSources, markMain, translatableBlocks, translateBlocks } from './bilingual.js';
import { CancelledError, createBookTranslation } from './book.js';
import { catalogLanguage, modelsFor, versionFor } from './models.js';
import { detectLang } from '../speech/lang.js';

const ORIGINAL = 'original';
const TRANSLATED = 'translated';
const BOTH = 'both';
const SINGLE = 'single';
// About a page of text a group: the first one on screen comes soon, and the cache keeps few files.
const GROUP_CHARS = 4000;
const STYLE_ID = 'mochi-document-translation';
// A document changed on disk is another one: its translation is kept under the text it was made from.
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const HEX = 16;

/** @param {string} text @returns {string} A short fingerprint of `text`, the same each time. */
export function fingerprint(text) {
  let hash = FNV_OFFSET;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return `${hash.toString(HEX)}-${text.length.toString(HEX)}`;
}

/**
 * @param {Element[]} blocks
 * @param {number} [most] Characters of text a group reaches before the next one starts.
 * @returns {Element[][]} The blocks in groups, in order; none is empty.
 */
export function groupBlocks(blocks, most = GROUP_CHARS) {
  const groups = [];
  let group = [];
  let size = 0;
  for (const block of blocks) {
    group.push(block);
    size += block.textContent.length;
    if (size >= most) {
      groups.push(group);
      group = [];
      size = 0;
    }
  }
  if (group.length > 0) groups.push(group);
  return groups;
}

/** The styles of the layouts, once in the page, for the article of every document. */
function addStyles(doc) {
  if (doc.getElementById(STYLE_ID)) return;
  const sheet = doc.createElement('style');
  sheet.id = STYLE_ID;
  sheet.textContent = bilingualCss('article', '');
  doc.head.append(sheet);
}

/**
 * @param {{key: string, cacheKey: string, lang: string|null, target: string, layout: string, article: Element,
 *   filled: Promise<void>, currentBlock: () => Element|null, invoke: (command: string, args?: object) => Promise<*>,
 *   makeEngine: () => object}} options `key` keeps the language chosen, `cacheKey` the translation; `lang` is the
 *   language the document says it is in. `filled` resolves once every block of the document is in the article.
 * @returns {object} What `reader-translation.js` gives for a book, for a document.
 */
export function createDocumentTranslation({
  key, cacheKey, lang, target, layout, article, filled, currentBlock, invoke, makeEngine,
}) {
  // A document that does not say its language is in the language of its text.
  const from = catalogLanguage(lang ?? detectLang(article.textContent));
  const to = catalogLanguage(target);
  const available = Boolean(from && to && from !== to);
  const doc = article.ownerDocument;
  const changeCallbacks = [];
  const progressCallbacks = [];
  const applied = new Set();
  let groups = null;
  let main = null;
  let currentLayout = layout;
  let book = null;
  let closed = false;

  const groupsNow = () => {
    groups ??= groupBlocks(translatableBlocks(article));
    return groups;
  };
  const groupOf = (block) => {
    const all = groupsNow();
    const found = block ? all.findIndex((group) => group.some((inGroup) => inGroup === block || inGroup.contains(block)
      || block.contains(inGroup))) : -1;
    return Math.max(found, 0);
  };

  /** The text of a group alone, as the queue of a book reads a chapter: copies of its blocks, out of the page. */
  const sourceOf = async (index) => {
    const body = doc.createElement('div');
    (groupsNow()[index] ?? []).forEach((block) => body.append(block.cloneNode(true)));
    return { body };
  };

  const style = () => {
    addStyles(doc);
    markMain(article, article, main ?? ORIGINAL, currentLayout);
  };

  /** Puts in the groups translated so far that are not in yet. */
  const applyDone = async () => {
    const all = groupsNow();
    for (let index = 0; index < all.length; index += 1) {
      if (applied.has(index) || !book?.known(index)) continue;
      const texts = await book.cached(index);
      if (closed || !texts || applied.has(index)) continue;
      applied.add(index);
      translateBlocks(doc, all[index], texts, { lang: to });
    }
    style();
  };

  const ensureBook = async () => {
    if (book) return book;
    await filled;
    const { pairs } = await invoke('tr_catalog');
    const ids = modelsFor(from, to, pairs);
    if (!ids) throw new Error(`no translation from ${from} to ${to}`);
    const version = versionFor(ids, pairs);
    if (closed) throw new CancelledError(key);
    const sections = groupsNow().length;
    book = createBookTranslation({
      key: cacheKey, from, to, version, sections, sourceOf, engine: makeEngine(), invoke,
    });
    book.onProgress((progress) => {
      applyDone().catch(() => {});
      progressCallbacks.forEach((callback) => callback(progress));
    });
    return book;
  };

  /** The group on screen and the ones after it, which the voice reads from here. */
  const fromHere = () => {
    const start = groupOf(currentBlock());
    return groupsNow().map((_, index) => index).filter((index) => index >= start);
  };

  /**
   * With Tradotto, the group on screen and the next one are asked for before the rest of the document starts, which
   * goes in order; a document that cannot start its background work still translates what is asked of it.
   */
  const refresh = async () => {
    if (!book) return;
    const [first, second] = main === TRANSLATED ? fromHere() : [];
    [first, second].filter((index) => index !== undefined).forEach((index) => book.want(index));
    book.start().catch((error) => console.warn(error));
    if (first !== undefined) await book.ready(first).catch(() => {});
    await applyDone();
  };

  return {
    available,
    main: () => main,
    /** The language to read in, when it is not the document's. */
    lang: () => (main === TRANSLATED ? target : null),
    /** As saved for the document; a pair whose models were removed stays untranslated. */
    async restore() {
      if (!available) return;
      const saved = await invoke('state_get_translation', { key });
      if (saved !== ORIGINAL && saved !== TRANSLATED) return;
      try {
        await ensureBook();
      } catch {
        return;
      }
      main = saved;
      style();
      changeCallbacks.forEach((callback) => callback(main));
      refresh().catch(() => {});
    },
    /** @throws {import('./models.js').MissingModelsError} With Tradotto, when a model is not downloaded. */
    async setMain(next) {
      if (!available) throw new Error('this document cannot be translated');
      if (next === TRANSLATED) await ensureBook();
      main = next;
      await invoke('state_set_translation', { key, main });
      style();
      changeCallbacks.forEach((callback) => callback(main));
      refresh().catch(() => {});
    },
    setLayout(name) {
      currentLayout = name;
      if (book) style();
    },
    /** @returns {'original'|'translated'|'both'} What is there to read on screen: a name of `NOT_SEARCHED`. */
    side: () => (!book || !main ? ORIGINAL : currentLayout === SINGLE ? main : BOTH),
    /** Resolves once the text from the place on screen to the end has its translation, if the voice is to read it. */
    async speechReady() {
      if (main !== TRANSLATED || !book) return;
      const wanted = fromHere();
      wanted.slice(1).forEach((index) => book.want(index));
      // In order: each group asked for goes before the others, so asking for all at once would start from the last.
      for (const index of wanted) await book.ready(index);
      await applyDone();
    },
    progress: () => book?.progress() ?? null,
    onProgress: (callback) => progressCallbacks.push(callback),
    onChange: (callback) => changeCallbacks.push(callback),
    close() {
      closed = true;
      book?.close();
    },
  };
}
