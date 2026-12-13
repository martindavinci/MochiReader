// SPDX-License-Identifier: GPL-3.0-or-later
// Finds words in a page, whatever their capitals and accents. Loads with the first search or the first book.

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_NODE = 4;
const CONTEXT_CHARS = 48;
/** One search of a page never gives more: past that nobody goes through them. */
const MOST_IN_PAGE = 5000;
const CUT = '…';
const SPACE = ' ';
/** Between two blocks, which no search goes across. It is in no text: there it would be a space. */
const BREAK = '\n';
const NOT_TEXT = new Set(['script', 'style', 'template', 'noscript', 'head', 'title']);
const BLOCKS = new Set(['address', 'article', 'aside', 'blockquote', 'body', 'br', 'caption', 'dd', 'details', 'div', 'dl',
  'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li',
  'main', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul']);

const WHITESPACE = /\s/;
// Marks written apart from their letter, and what shows nothing: soft hyphens, joiners.
const UNSEEN = /[\u0300-\u036f\p{Cf}]/u;
// Where a letter with an accent is the same letter to whoever looks for it. In Japanese か and が are not.
const ACCENTED = /[\p{Script=Latin}\p{Script=Greek}]/u;
const MARKS = /\p{M}/gu;
const ALIKE = new Map([...'’‘ʼ‛'].map((quote) => [quote, "'"])
  .concat([...'“”„«»'].map((quote) => [quote, '"']), [...'‐‑‒–—'].map((dash) => [dash, '-'])));

const folded = new Map();

/** @returns {string} What a character counts as: more than one for a ligature, none for what cannot be seen. */
function fold(character) {
  let known = folded.get(character);
  if (known === undefined) {
    if (WHITESPACE.test(character)) known = SPACE;
    else if (UNSEEN.test(character)) known = '';
    else if (ALIKE.has(character)) known = ALIKE.get(character);
    else if (ACCENTED.test(character)) known = character.normalize('NFKD').replace(MARKS, '').toLowerCase();
    else known = character.normalize('NFKC').toLowerCase();
    folded.set(character, known);
  }
  return known;
}

/** @param {string} query @returns {string} What is looked for; empty if there is nothing to look for. */
export function foldQuery(query) {
  return [...query].map(fold).join('').replace(/ +/g, SPACE).trim();
}

/** The text of a page as it is searched, where each unit remembers the character it comes from. */
class PageText {
  units = [];
  nodes = [];
  starts = [];
  ends = [];
  /** The character as written, on its first unit. */
  shown = [];

  breakHere() {
    // A space before the end of a block is not part of its text.
    if (this.units.at(-1) === SPACE) [this.units, this.nodes, this.starts, this.ends, this.shown].forEach((list) => list.pop());
    if (this.units.length === 0 || this.units.at(-1) === BREAK) return;
    this.#push(BREAK, null, 0, 0, '');
  }

  add(node) {
    let offset = 0;
    for (const character of node.data) {
      const end = offset + character.length;
      const text = fold(character);
      const last = this.units.at(-1);
      if (text !== SPACE || (last !== SPACE && last !== BREAK && last !== undefined)) {
        for (let at = 0; at < text.length; at += 1) {
          this.#push(text[at], node, offset, end, at > 0 ? '' : text === SPACE ? SPACE : character);
        }
      }
      offset = end;
    }
  }

  #push(unit, node, start, end, shown) {
    this.units.push(unit);
    this.nodes.push(node);
    this.starts.push(start);
    this.ends.push(end);
    this.shown.push(shown);
  }
}

function readPage(root, skip) {
  const text = new PageText();
  const isOut = (element) => NOT_TEXT.has(element.localName) || Boolean(skip && element.matches(skip));
  const isBlock = (node) => node.nodeType === ELEMENT_NODE && BLOCKS.has(node.localName);
  // By hand and not by recursion: a page can be nested deeper than the stack.
  let node = root;
  while (node) {
    let goIn = false;
    if (node.nodeType === TEXT_NODE || node.nodeType === CDATA_NODE) text.add(node);
    else if (node.nodeType === ELEMENT_NODE && (node === root || !isOut(node))) {
      if (isBlock(node)) text.breakHere();
      goIn = Boolean(node.firstChild);
    }
    if (goIn) {
      node = node.firstChild;
      continue;
    }
    while (node !== root && !node.nextSibling) {
      node = node.parentNode;
      if (isBlock(node)) text.breakHere();
    }
    node = node === root ? null : node.nextSibling;
  }
  return text;
}

/**
 * @param {Element} root
 * @param {{skip?: string|null}} [options]
 * @returns {string} Its text as it is written, with its spaces as they show: a block on each line.
 */
export function textOf(root, { skip = null } = {}) {
  const { units, shown } = readPage(root, skip);
  return units.map((unit, index) => (unit === BREAK ? BREAK : shown[index])).join('').trim();
}

/**
 * @param {Element} root
 * @param {string[]} passages From `textOf`: each can go across blocks.
 * @param {{skip?: string|null}} [options]
 * @returns {{start: Point, end: Point}[][]} Where each one is in the page, every time it comes.
 */
export function findPassages(root, passages, { skip = null } = {}) {
  const { units, nodes, starts, ends } = readPage(root, skip);
  const text = units.join('');
  return passages.map((passage) => {
    const needle = passage.split(BREAK).map(foldQuery).filter(Boolean).join(BREAK);
    const found = [];
    if (!needle) return found;
    for (let at = text.indexOf(needle); at >= 0 && found.length < MOST_IN_PAGE; at = text.indexOf(needle, at + needle.length)) {
      const last = at + needle.length - 1;
      found.push({ start: { node: nodes[at], offset: starts[at] }, end: { node: nodes[last], offset: ends[last] } });
    }
    return found;
  });
}

/**
 * @typedef {{node: Node, offset: number}} Point
 * @typedef {{start: Point, end: Point, excerpt: {pre: string, match: string, post: string}}} Found
 *
 * @param {Element} root
 * @param {string} query
 * @param {{skip?: string|null, most?: number}} [options] `skip` is a selector of what is not searched.
 * @returns {Found[]} In the order of the page, none over another.
 */
export function findIn(root, query, { skip = null, most = MOST_IN_PAGE } = {}) {
  const needle = foldQuery(query);
  if (!needle) return [];
  const { units, nodes, starts, ends, shown } = readPage(root, skip);
  const text = units.join('');
  const found = [];
  for (let at = text.indexOf(needle); at >= 0 && found.length < most; at = text.indexOf(needle, at + needle.length)) {
    const last = at + needle.length - 1;
    const blockStart = text.lastIndexOf(BREAK, at) + 1;
    const nextBreak = text.indexOf(BREAK, last);
    const blockEnd = nextBreak < 0 ? text.length : nextBreak;
    const from = Math.max(blockStart, at - CONTEXT_CHARS);
    const to = Math.min(blockEnd, last + 1 + CONTEXT_CHARS);
    const words = (start, end) => shown.slice(start, end).join('');
    found.push({
      start: { node: nodes[at], offset: starts[at] },
      end: { node: nodes[last], offset: ends[last] },
      excerpt: {
        pre: `${from > blockStart ? CUT : ''}${words(from, at)}`,
        match: words(at, last + 1),
        post: `${words(last + 1, to)}${to < blockEnd ? CUT : ''}`,
      },
    });
  }
  return found;
}

/** @param {Found} found @returns {Range} */
export function rangeOf({ start, end }) {
  const range = start.node.ownerDocument.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

/** The names the style sheets of the app and of a book draw. */
export const FOUND_HIGHLIGHT = 'mochi-find';
export const FOUND_NOW_HIGHLIGHT = 'mochi-find-now';
// Over the sentence and the word of the voice.
const PRIORITY = 1;
const NOW_PRIORITY = 2;

/** What a search found, marked in the windows of its documents: a section of a book has a window of its own. */
export function createFoundMarks() {
  let windows = [];
  const clear = () => {
    for (const window of windows) {
      try {
        window.CSS.highlights.delete(FOUND_HIGHLIGHT);
        window.CSS.highlights.delete(FOUND_NOW_HIGHLIGHT);
      } catch (error) {
        // Its frame may have been closed by now, and took the marks with it.
        console.warn(error);
      }
    }
    windows = [];
  };
  return {
    /** @param {{window: Window|null, ranges: Range[], now?: Range|null}[]} pages In place of what was marked before. */
    show(pages) {
      clear();
      for (const { window, ranges, now = null } of pages) {
        if (!window) continue;
        windows.push(window);
        const mark = (name, priority, marked) => {
          const highlight = new window.Highlight(...marked);
          highlight.priority = priority;
          window.CSS.highlights.set(name, highlight);
        };
        if (ranges.length > 0) mark(FOUND_HIGHLIGHT, PRIORITY, ranges);
        if (now) mark(FOUND_NOW_HIGHLIGHT, NOW_PRIORITY, [now]);
      }
    },
    clear,
  };
}
