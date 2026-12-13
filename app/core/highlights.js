// SPDX-License-Identifier: GPL-3.0-or-later
// The passages a reader marks: their colours, and how they leave the app as Markdown.
import { OPENABLE_EXTENSIONS } from './paths.js';

export const MARK_COLORS = ['yellow', 'green', 'blue', 'pink'];
/** A document finds a passage again by its text, so it is kept whole: past this it is no longer a passage. */
export const MOST_PASSAGE_CHARS = 10_000;

const FORBIDDEN_IN_NAMES = /[\\/:*?"<>|\p{Cc}]+/gu;
const MOST_TITLE_CHARS = 80;
const DOCUMENT_EXTENSION = new RegExp(`\\.(?:${OPENABLE_EXTENSIONS.join('|')})$`, 'i');
const INLINE_MARKS = /[\\`*_[\]<]/g;
// What makes a heading, a list or a quote of a line, at its start.
const LINE_MARK = /^[#>+-]/;
const NUMBER_MARK = /^(\d+)(?=[.)])/;

/** Text as it is, and not what Markdown would make of it. */
const plain = (line) => line.replace(INLINE_MARKS, '\\$&').replace(LINE_MARK, '\\$&').replace(NUMBER_MARK, '$1\\');

/**
 * @param {string} title
 * @param {{text: string, note: string, chapter: string}[]} highlights In the order of the text.
 * @returns {string} Each passage as a quote under its chapter, with the note after it.
 */
export function highlightsToMarkdown(title, highlights) {
  const parts = [`# ${plain(title)}`];
  let under = '';
  for (const { text, note, chapter } of highlights) {
    if (chapter && chapter !== under) {
      under = chapter;
      parts.push(`## ${plain(chapter)}`);
    }
    parts.push(text.split('\n').map((line) => `> ${plain(line)}`).join('\n>\n'));
    // The note is the reader's own writing, and may be Markdown already.
    if (note.trim()) parts.push(note.trim());
  }
  return `${parts.join('\n\n')}\n`;
}

/**
 * @param {string} title Of the document; the name of its file, if it has no title.
 * @param {string} what What the file holds: without it, it would have the name of the document itself.
 * @returns {string} A file name for the passages of a document, without its extension.
 */
export function exportName(title, what) {
  const short = title.replace(DOCUMENT_EXTENSION, '').slice(0, MOST_TITLE_CHARS);
  return `${short} - ${what}`.replace(FORBIDDEN_IN_NAMES, ' ').replace(/\s+/g, ' ').trim();
}
