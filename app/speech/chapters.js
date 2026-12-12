// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Where a chapter ends, for a reading that stops there. A book says it with its contents; a document, or a book
 * without contents, with its headings.
 *
 * @typedef {{entry: object|null, top: object|null}} ChapterPlace The entry of the contents a place is under, and the
 *   entry at the top of the contents that holds it. From `chapterAt` of a reader.
 */

const isHeading = (block) => block?.kind === 'heading';
const isReadable = ({ sentences }) => sentences.length > 0;

/**
 * The headings of the chapters are the highest ones that come more than once: the title of a document is alone above
 * them.
 * @returns {number} Their level, 0 if no heading comes twice.
 */
function chapterLevel(blocks) {
  const seen = new Set();
  const repeated = new Set();
  for (const { level } of blocks.filter(isHeading)) (seen.has(level) ? repeated : seen).add(level);
  return repeated.size > 0 ? Math.min(...repeated) : 0;
}

/**
 * @param {import('./extract.js').SpeechBlock[]} blocks
 * @param {number} at The block about to be read, after the one before it was read to its end.
 * @param {{from?: ChapterPlace|null, to?: ChapterPlace|null}} [places] Of what was read and of what comes, in a book
 *   with contents. Inside one file only the top of the contents counts: what is under it are parts of a chapter.
 * @returns {boolean} Whether a chapter starts there. Right after a heading none does: a title and the heading under it
 *   open one chapter together.
 */
export function startsChapter(blocks, at, { from = null, to = null } = {}) {
  if (isHeading(blocks.slice(0, at).findLast(isReadable))) return false;
  if (from && to) return from.top !== to.top;
  return isHeading(blocks[at]) && blocks[at].level <= chapterLevel(blocks);
}

/**
 * The same from one section of a book to another. A long chapter can be cut in more than one file: the next one is then
 * under the same entry of the contents, and opens with no heading.
 * @param {import('./extract.js').SpeechBlock[]} blocks Of the section that comes.
 * @param {{afterHeading: boolean, from: ChapterPlace|null, to: ChapterPlace|null}} places `afterHeading` says the
 *   section before ended on a heading, as a page with only a title does.
 * @returns {boolean}
 */
export function sectionStartsChapter(blocks, { afterHeading, from, to }) {
  if (afterHeading) return false;
  if (!from || !to) return true;
  return isHeading(blocks.find(isReadable)) || from.entry !== to.entry;
}
