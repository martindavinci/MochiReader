// SPDX-License-Identifier: GPL-3.0-or-later
// Finding words in a document of one page. Loads with the first search.
import { createFoundMarks, findIn, rangeOf } from '../core/find.js';
import { NOT_SEARCHED } from '../translate/bilingual.js';

/**
 * @param {{article: Element, roots: () => Element[], side: () => string, headings: {text: string, line: number}[],
 *   lineOf: (block: Element|null) => number}} page `roots` are the parts of the article, `side` a name of `NOT_SEARCHED`.
 */
export function createDocumentSearch({ article, roots, side, headings, lineOf }) {
  const marks = createFoundMarks();
  const foundIn = (root, query) => findIn(root, query, { skip: NOT_SEARCHED[side()] });
  const blockOf = (node) => node.parentElement.closest('[data-sourcepos]');

  return {
    /** @returns {Generator<import('./reader.js').FoundMatch[]>} The matches of each part. */
    * search(query) {
      for (const [section, root] of roots().entries()) {
        yield foundIn(root, query).map(({ start, excerpt }, nth) => {
          const line = lineOf(blockOf(start.node));
          const label = headings.findLast((heading) => heading.line <= line)?.text ?? '';
          return { section, nth, at: line, excerpt, label };
        });
      }
    },
    /** @returns {{range: Range, block: Element|null}|null} The place of `match`, if it is still there. */
    mark(query, match = null) {
      const ranges = roots().map((root) => foundIn(root, query).map(rangeOf));
      const now = (match && ranges[match.section]?.[match.nth]) ?? null;
      marks.show([{ window: article.ownerDocument.defaultView, ranges: ranges.flat(), now }]);
      return now && { range: now, block: blockOf(now.startContainer) };
    },
    clear: marks.clear,
  };
}
