// SPDX-License-Identifier: GPL-3.0-or-later
// Loads with the first text pasted on the recent files.

const MOST_TITLE_CHARS = 60;
// What opens a line of Markdown before its words, and the marks around words.
const LINE_MARKS = /^(?:\s|#{1,6}\s|>|[-*+]\s|\d{1,3}[.)]\s|\[[ xX]\]\s)+/;
const LINK = /!?\[([^\]]*)\]\([^)]*\)/g;
const WORD_MARKS = /[*_`~]{1,3}(?=\S)|(?<=\S)[*_`~]{1,3}/g;
const READABLE = /[\p{L}\p{N}]/u;

// One of these is enough: nobody writes it in a plain text.
const SURE_SIGNS = [
  /^#{1,6} \S/m,
  /^(?:```|~~~)/m,
  /^\s*\|?\s*:?-{3,}:?\s*\|/m,
  /\[[^\]\n]+\]\((?:https?:|mailto:|#|\.{0,2}\/)[^)\n]*\)/,
  /\[\[[^\]\n]+\]\]/,
  /(?<![\w*])\*\*[^\s*](?:[^*\n]*[^\s*])?\*\*(?![\w*])/,
  /^\s*[-*+] \[[ xX]\] /m,
];
// These also come in a plain text (a dialogue opened by a dash, a quoted mail): only more than one says Markdown.
const LIST_LINE = /^\s*(?:[*+]|\d{1,3}\.) \S/gm;
const QUOTE_LINE = /^> \S/gm;
const ENOUGH_LINES = 2;
// The whole paste is one address of the web, with nothing around it. Tied to the start, it fails on the first letter
// that is not the start of an address.
const ONE_ADDRESS = /^(?:https?:\/\/|www\.)\S+$/i;
// Longer than any address worth opening, with room for the spaces around it.
const MOST_ADDRESS_CHARS = 4096;

const count = (text, pattern) => (text.match(pattern) ?? []).length;

/** @param {string} text @returns {boolean} Whether it is written in Markdown, as far as its marks tell. */
export function looksLikeMarkdown(text) {
  return SURE_SIGNS.some((sign) => sign.test(text))
    || count(text, LIST_LINE) >= ENOUGH_LINES
    || count(text, QUOTE_LINE) >= ENOUGH_LINES;
}

/** @param {string} text As the clipboard gives it. @returns {string|null} The address it is, which is opened, not kept. */
export function pastedAddress(text) {
  // A long paste is a text: it is not read through to find out.
  if (text.length > MOST_ADDRESS_CHARS) return null;
  const address = text.trim();
  return ONE_ADDRESS.test(address) ? address : null;
}

/** @returns {string} `line` without its marks, cut between two words if it is long. */
function titleOf(line) {
  const words = line.replace(LINE_MARKS, '').replace(LINK, '$1').replace(WORD_MARKS, '').replace(/\s+/g, ' ').trim();
  const characters = [...words];
  if (characters.length <= MOST_TITLE_CHARS) return words;
  const cut = characters.slice(0, MOST_TITLE_CHARS).join('');
  const space = cut.lastIndexOf(' ');
  return (space > 0 ? cut.slice(0, space) : cut).trim();
}

/**
 * @param {string} text As the clipboard gives it.
 * @param {string} untitled The title of a text with no word in it.
 * @returns {{title: string, markdown: boolean, text: string}} What the file of the text is made from: its title is the
 *   first line that has words.
 */
export function pastedFile(text, untitled) {
  // Half of a character cut in two cannot go to the app, which takes only whole text.
  const whole = text.toWellFormed();
  const line = whole.split(/\r\n|\r|\n/).find((candidate) => READABLE.test(candidate));
  return { title: titleOf(line ?? '') || untitled, markdown: looksLikeMarkdown(whole), text: whole };
}
