// SPDX-License-Identifier: GPL-3.0-or-later
// Loads with the first address opened. What makes a document of the app from a page of the web.
import { htmlToText, markdownLine } from './html-text.js';

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const WEB = new Set(['http:', 'https:']);
const LOCAL = 'localhost';
const READABLE = /[\p{L}\p{N}]/u;
const LANGUAGE = /^[a-z]{2,3}(?:-[a-z0-9]+)*$/i;
const HEAD_BYTES = 4096;
const DECLARED_CHARSET = /<meta[^>]+charset\s*=\s*["']?\s*([\w:.-]+)/i;
const MARKS = [['utf-8', [0xef, 0xbb, 0xbf]], ['utf-16le', [0xff, 0xfe]], ['utf-16be', [0xfe, 0xff]]];
const TITLE_LINE = /^# \S/m;
// What goes around the text of a page: its menus, its head and foot, what it offers beside.
const AROUND_ROLES = new Set([
  'alertdialog', 'banner', 'complementary', 'contentinfo', 'dialog', 'menu', 'menubar', 'navigation', 'search', 'toolbar',
]);
const AROUND = new Set(['aside', 'footer', 'header']);
const THE_TEXT = 'article, main, [role="main"]';

/**
 * @param {string} typed
 * @returns {string|null} The address as the web writes it, `https` unless it says otherwise; null if it is not one.
 */
export function webAddress(typed) {
  const text = typed.trim();
  if (!text) return null;
  try {
    const url = new URL(SCHEME.test(text) ? text : `https://${text}`);
    const isPlace = url.hostname === LOCAL || /[.:]/.test(url.hostname);
    if (!WEB.has(url.protocol) || !isPlace) return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

/**
 * @param {Uint8Array} bytes
 * @param {string|null} charset The encoding the server declared.
 * @returns {string} The page as text: by its mark, what its server says, what it says itself, or what it looks like.
 */
export function decodePage(bytes, charset) {
  const marked = MARKS.find(([, mark]) => mark.every((byte, at) => bytes[at] === byte))?.[0];
  const declared = () => DECLARED_CHARSET.exec(new TextDecoder('latin1').decode(bytes.subarray(0, HEAD_BYTES)))?.[1];
  for (const label of [marked, charset, declared()]) {
    try {
      if (label) return new TextDecoder(label).decode(bytes);
    } catch {
      // Not the name of an encoding: the next one may be.
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

const isAround = (element) => AROUND_ROLES.has(element.getAttribute('role'))
  || (AROUND.has(element.localName) && !element.closest(THE_TEXT));

const oneLine = (text) => (text ?? '').replace(/\s+/g, ' ').trim();

/**
 * @param {Document} page
 * @param {string} url Where the page is.
 * @returns {{title: string, text: string}|null} The Markdown document of its text, under the title its tab would have;
 *   null if the page has no text, as one that writes it with a script.
 */
export function pageDocument(page, url) {
  const inside = htmlToText(page.body, { base: url, skip: isAround });
  const body = READABLE.test(inside) ? inside : htmlToText(page.body, { base: url });
  if (!READABLE.test(body)) return null;
  const title = oneLine(page.querySelector('title')?.textContent)
    || oneLine(page.querySelector('meta[property="og:title"]')?.getAttribute('content'))
    || oneLine(page.querySelector('h1')?.textContent)
    || new URL(url).hostname;
  const lang = page.documentElement.getAttribute('lang')?.trim() ?? '';
  const front = ['---', ...(LANGUAGE.test(lang) ? [`lang: ${lang}`] : []), `source: ${url}`, '---'].join('\n');
  const heading = TITLE_LINE.test(body) ? [] : [`# ${markdownLine(title)}`];
  return { title, text: `${[front, ...heading, body].join('\n\n')}\n`.toWellFormed() };
}
