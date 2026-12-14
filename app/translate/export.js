// SPDX-License-Identifier: GPL-3.0-or-later
// The translation of a book as a file of its own. Loads with the first one saved.
import { htmlToText, markdownLine } from '../core/html-text.js';
import { replaceWithTranslation, translatableBlocks } from './bilingual.js';

const PARSE_ERROR = 'parsererror';
// The pages are written in UTF-8, whatever the book had them in.
const DECLARED_ENCODING = /^(<\?xml[^>]*?\sencoding=)(?:"[^"]*"|'[^']*')/;

/**
 * @param {{parts: () => AsyncIterable<{id: string, inOrder: boolean, doc: Document, texts: (string|null)[]|null}>,
 *   target: () => string}} translation From `reader-translation.js`.
 * @param {(part: {id: string, inOrder: boolean, doc: Document, translated: boolean}) => void} onPart
 * @returns {Promise<{done: number, total: number}>} How many of the parts with a text are translated.
 */
async function eachPart(translation, onPart) {
  let done = 0;
  let total = 0;
  for await (const { id, inOrder, doc, texts } of translation.parts()) {
    if (!doc?.body || doc.querySelector(PARSE_ERROR)) continue;
    const hasText = translatableBlocks(doc.body).length > 0;
    const translated = hasText && Boolean(texts) && replaceWithTranslation(doc, texts, { lang: translation.target() });
    if (hasText) total += 1;
    if (translated) done += 1;
    onPart({ id, inOrder, doc, translated });
  }
  return { done, total };
}

/**
 * @param {object} translation
 * @param {{serializer?: XMLSerializer}} [options]
 * @returns {Promise<{pages: Record<string, string>, done: number, total: number}>} The translated pages of an EPUB, by
 *   their name in the book. The others are not there.
 */
export async function translatedPages(translation, { serializer = new XMLSerializer() } = {}) {
  const pages = {};
  const counts = await eachPart(translation, ({ id, doc, translated }) => {
    if (translated) pages[id] = serializer.serializeToString(doc).replace(DECLARED_ENCODING, '$1"UTF-8"');
  });
  return { pages, ...counts };
}

/**
 * @param {object} translation
 * @param {{title: string, plain: boolean}} options `plain` for a text without Markdown.
 * @returns {Promise<{text: string, done: number, total: number}>} The whole book, in the order it is read: what is not
 *   translated yet is in its own language.
 */
export async function translatedText(translation, { title, plain }) {
  const parts = plain ? [title] : [`---\nlang: ${translation.target()}\n---`, `# ${markdownLine(title)}`];
  const counts = await eachPart(translation, ({ inOrder, doc }) => {
    const text = inOrder ? htmlToText(doc.body, { plain }) : '';
    if (text) parts.push(text);
  });
  return { text: `${parts.join('\n\n')}\n`.toWellFormed(), ...counts };
}
