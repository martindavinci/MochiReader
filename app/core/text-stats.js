// SPDX-License-Identifier: GPL-3.0-or-later
// How much text there is: what the information of a file counts, for the whole text and for the part selected.

const LINE_BREAK = /\r\n?|\n/;
const BREAK_CHARACTERS = new Set(['\r', '\n']);

/**
 * @param {string} text A block on each line.
 * @param {string|null} [locale] The language of the text: it tells the words apart where none are written between them.
 * @returns {{characters: number, words: number, lines: number}} The characters leave the line breaks out; the lines are
 *   those with something to read.
 */
export function textStats(text, locale = null) {
  let characters = 0;
  for (const character of text) if (!BREAK_CHARACTERS.has(character)) characters += 1;
  let words = 0;
  for (const { isWordLike } of segmenterFor(locale).segment(text)) if (isWordLike) words += 1;
  const lines = text.split(LINE_BREAK).filter((line) => line.trim()).length;
  return { characters, words, lines };
}

/** A tag the browser does not know counts the words as the default language would. */
function segmenterFor(locale) {
  try {
    return new Intl.Segmenter(locale ?? undefined, { granularity: 'word' });
  } catch {
    return new Intl.Segmenter(undefined, { granularity: 'word' });
  }
}
