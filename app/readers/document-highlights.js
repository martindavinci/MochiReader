// SPDX-License-Identifier: GPL-3.0-or-later
// The passages marked in a document of one page. The file can change under them: each is found again by its text, the
// closest to the line it was on. Loads with the first passage.
import { findPassages, rangeOf } from '../core/find.js';
import { NOT_SEARCHED } from '../translate/bilingual.js';
import { createHighlightMarks, isTranslated, passageOf } from './highlight-marks.js';

const FIRST_SENTENCE = 0;
const skip = NOT_SEARCHED.original;

/** @param {{article: Element, headings: {text: string, line: number}[], lineOf: (block: Element|null) => number}} page */
export function createDocumentHighlights({ article, headings, lineOf }) {
  const marks = createHighlightMarks();
  /** The same words can come more than once on a line: `nth` tells them apart. */
  const placesOf = (found) => {
    const onLine = new Map();
    return found.map((passage) => {
      const line = lineOf(passage.start.node.parentElement.closest('[data-sourcepos]'));
      const nth = onLine.get(line) ?? 0;
      onLine.set(line, nth + 1);
      return { passage, line, nth };
    });
  };

  return {
    /** @param {Range} range @returns {import('./reader.js').Selected|null} */
    selected(range) {
      if (isTranslated(range)) return { position: null };
      const text = passageOf(range);
      if (!text) return null;
      const [found] = findPassages(article, [text], { skip });
      const place = placesOf(found).find(({ passage: { start } }) => range.comparePoint(start.node, start.offset) >= 0);
      if (!place) return { position: null };
      const { line, nth } = place;
      const label = headings.findLast((heading) => heading.line <= line)?.text ?? '';
      return { position: { kind: 'md', line, sentence: FIRST_SENTENCE, nth }, text, label };
    },
    /** @param {object[]} highlights As the state keeps them. @returns {string[]} The ids of those whose text is gone. */
    show(highlights) {
      const missing = [];
      const found = findPassages(article, highlights.map(({ text }) => text), { skip });
      const placed = highlights.flatMap(({ id, color, note, position: { line, nth = 0 } }, index) => {
        const [closest] = placesOf(found[index])
          .sort((a, b) => Math.abs(a.line - line) - Math.abs(b.line - line) || Math.abs(a.nth - nth) - Math.abs(b.nth - nth));
        if (!closest) {
          missing.push(id);
          return [];
        }
        return [{ id, color, noted: Boolean(note), range: rangeOf(closest.passage) }];
      });
      marks.show([{ window: article.ownerDocument.defaultView, marks: placed }]);
      return missing;
    },
    at: marks.at,
  };
}
