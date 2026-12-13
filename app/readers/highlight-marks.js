// SPDX-License-Identifier: GPL-3.0-or-later
import { textOf } from '../core/find.js';
import { NOT_SEARCHED, originalPoint } from '../translate/bilingual.js';

/** The names the style sheets of the app and of a book draw, one for each colour: `::highlight(mochi-mark-yellow)`. */
const MARK_PREFIX = 'mochi-mark-';
/** Over those with a note. */
const NOTED = `${MARK_PREFIX}noted`;
// Under the sentence of the voice and what a search finds.
const PRIORITY = -2;
const NOTED_PRIORITY = -1;

/** @param {Range} range @returns {boolean} Whether an end is in a translation, which is nowhere in the document. */
export function isTranslated(range) {
  return [range.startContainer, range.endContainer].some((node) => originalPoint(node, 0).node !== node);
}

/** @param {Range} range @returns {string} Its text in the language of the document, a block on each line. */
export function passageOf(range) {
  const holder = range.startContainer.ownerDocument.createElement('div');
  holder.append(range.cloneContents());
  return textOf(holder, { skip: NOT_SEARCHED.original });
}

/**
 * The passages marked by the reader, in the windows of their documents: a section of a book has a window of its own.
 * @typedef {{id: string, color: string, noted: boolean, range: Range}} Mark
 */
export function createHighlightMarks() {
  /** @type {{window: Window, marks: Mark[]}[]} */
  let shown = [];
  const clear = () => {
    for (const { window } of shown) {
      try {
        const { highlights } = window.CSS;
        [...highlights.keys()].filter((name) => name.startsWith(MARK_PREFIX)).forEach((name) => highlights.delete(name));
      } catch (error) {
        // Its frame may have been closed by now, and took the marks with it.
        console.warn(error);
      }
    }
    shown = [];
  };
  return {
    /** @param {{window: Window|null, marks: Mark[]}[]} pages In place of what was marked before. */
    show(pages) {
      clear();
      shown = pages.filter(({ window, marks }) => window && marks.length > 0);
      for (const { window, marks } of shown) {
        const draw = (name, priority, drawn) => {
          if (drawn.length === 0) return;
          const highlight = new window.Highlight(...drawn.map(({ range }) => range));
          highlight.priority = priority;
          window.CSS.highlights.set(name, highlight);
        };
        for (const color of new Set(marks.map((mark) => mark.color))) {
          draw(`${MARK_PREFIX}${color}`, PRIORITY, marks.filter((mark) => mark.color === color));
        }
        draw(NOTED, NOTED_PRIORITY, marks.filter(({ noted }) => noted));
      }
    },
    /** @returns {string|null} The passage marked at a point; of two, the last in the text. */
    at(node, offset) {
      const marks = shown.flatMap((page) => page.marks);
      return marks.findLast(({ range }) => range.isPointInRange(node, offset))?.id ?? null;
    },
    clear,
  };
}
