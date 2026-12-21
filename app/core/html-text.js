// SPDX-License-Identifier: GPL-3.0-or-later
// The text of an HTML page as a Markdown document, or as plain text: its headings, paragraphs, lists, quotes and
// tables, without its pictures and its controls. Loads with the first page or translation that becomes a file.

const ELEMENT = 1;
const TEXT = 3;
const HEADING = /^h([1-6])$/;
const BLOCKS = [
  'address', 'article', 'aside', 'blockquote', 'body', 'center', 'dd', 'details', 'div', 'dl', 'dt', 'fieldset',
  'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'ol', 'p',
  'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
];
const IS_BLOCK = new Set(BLOCKS);
const ANY_BLOCK = BLOCKS.join(', ');
// Nothing to read in them, or only something to press.
const LEFT_OUT = new Set([
  'audio', 'button', 'canvas', 'datalist', 'dialog', 'embed', 'iframe', 'input', 'nav', 'noscript', 'object', 'option',
  'rp', 'rt', 'script', 'select', 'style', 'svg', 'template', 'textarea', 'title', 'video',
]);
const HIDDEN_STYLE = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i;
const STRONG = new Set(['b', 'strong']);
const EMPHASIS = new Set(['em', 'i', 'cite', 'dfn', 'var']);
const CODE = new Set(['code', 'kbd', 'samp', 'tt']);
const LINKED = new Set(['http:', 'https:', 'mailto:']);

// Where emphasis starts and ends, until the whole line tells how to write it. The private characters of a page are the
// pictures of an icon font: they are taken out first, so these are the only ones.
const PRIVATE = /[\uE000-\uF8FF]/g;
const INVISIBLE = /[\u00AD\u200B\u2060\uFEFF]/g;
const STRONG_START = '\uE001';
const STRONG_END = '\uE002';
const EM_START = '\uE003';
const EM_END = '\uE004';
const MARKS = new Map([
  [STRONG_START, { mark: '**', tag: 'strong' }],
  [EM_START, { mark: '*', tag: 'em' }],
]);
const ENDS = new Set([STRONG_END, EM_END]);

const SPACES = /[ \t\r\n\f]+/g;
const EDGES = /^(\s*)(.*?)(\s*)$/s;
const SPACE = /^\s$/u;
const PUNCTUATION = /^[\p{P}\p{S}\uE001-\uE004]$/u;
const PARAGRAPH_BREAK = /\n(?:[^\S\n]*\n)+/;
const BARE_ADDRESS = /(https?:\/\/[^\s<>]+)/;

/** What Markdown, and the notes of Obsidian the app reads too, would take for a mark. */
const escaped = (text) => text
  .split(BARE_ADDRESS)
  .map((part, index) => (index % 2 === 1 ? part : part
    .replace(/[\\`*<[\]~#]/g, '\\$&')
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .replace(/%(?=%)|(?<=%)%/g, '\\%')
    .replace(/&(?=#?\w+;)/g, '\\&')))
  .join('');

/** What only at the start of a line is a mark: a list, a quote, a rule, the line under a title. */
const escapedStart = (line) => line
  .replace(/^[-+=>|:]/, '\\$&')
  .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2');

/**
 * Emphasis with asterisks where Markdown takes them for that, which depends on the characters around them, and with tags
 * elsewhere (a quoted word in bold, stuck to the next one).
 */
function withEmphasis(line) {
  const characters = [...line];
  const written = [...characters];
  const open = [];
  const free = (outside) => SPACE.test(outside) || PUNCTUATION.test(outside);
  characters.forEach((character, end) => {
    if (MARKS.has(character)) open.push(end);
    if (!ENDS.has(character)) return;
    const start = open.pop();
    const { mark, tag } = MARKS.get(characters[start]);
    const [before, first, last, after] = [start - 1, start + 1, end - 1, end + 1].map((at) => characters[at] ?? ' ');
    const opens = !PUNCTUATION.test(first) || free(before);
    const closes = !PUNCTUATION.test(last) || free(after);
    const besideAnother = [before, first, last, after].some((beside) => MARKS.has(beside) || ENDS.has(beside));
    const asterisks = opens && closes && !besideAnother;
    written[start] = asterisks ? mark : `<${tag}>`;
    written[end] = asterisks ? mark : `</${tag}>`;
  });
  return written.join('');
}

/** @param {string} text @returns {string} The text as Markdown shows it as it is, for a title. */
export const markdownLine = (text) => escaped(text.replace(PRIVATE, '').replace(SPACES, ' ').trim());

const isHidden = (element) => element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true'
  || HIDDEN_STYLE.test(element.getAttribute('style') ?? '');

const indented = (text, first, rest) => text.split('\n')
  .map((line, index) => (index === 0 ? first : line && rest) + line)
  .join('\n');

/**
 * The words of a page and nothing else: no marks of a list or a rule, as `htmlToText` writes even when plain. What
 * the information of a file counts.
 * @param {Element} root
 * @param {{skip?: (element: Element) => boolean}} [options] `skip` leaves out more than what is never read.
 * @returns {string} A block on each line; a line break in a block starts another line.
 */
export function blockLines(root, { skip = () => false } = {}) {
  const lines = [];
  let line = '';
  const endLine = () => {
    const text = line.replace(/ {2,}/g, ' ').trim();
    if (text) lines.push(text);
    line = '';
  };
  const walk = (node) => {
    if (node.nodeType === TEXT) {
      line += node.nodeValue.replace(PRIVATE, '').replace(INVISIBLE, '').replace(SPACES, ' ');
      return;
    }
    if (node.nodeType !== ELEMENT || LEFT_OUT.has(node.localName) || isHidden(node) || skip(node)) return;
    const name = node.localName;
    if (name === 'br') {
      endLine();
      return;
    }
    const isBlock = IS_BLOCK.has(name);
    if (isBlock) endLine();
    if (name === 'pre') {
      // Its spaces are part of it.
      node.textContent.replace(PRIVATE, '').replace(INVISIBLE, '').split(/\r\n?|\n/).forEach((text) => {
        if (text.trim()) lines.push(text.trimEnd());
      });
    } else {
      node.childNodes.forEach(walk);
    }
    if (isBlock) endLine();
  };
  walk(root);
  endLine();
  return lines.join('\n');
}

/**
 * @param {Element} root What holds the text, for instance the body of a page.
 * @param {{plain?: boolean, base?: string|null, skip?: (element: Element) => boolean}} [options] `plain` writes no marks.
 *   With `base`, the address of the page, its links are kept. `skip` leaves out more than what is never read.
 * @returns {string} The document, empty if there is nothing to read.
 */
export function htmlToText(root, { plain = false, base = null, skip = () => false } = {}) {
  const leftOut = (element) => LEFT_OUT.has(element.localName) || isHidden(element) || skip(element);

  const textOf = (value) => {
    const text = value.replace(PRIVATE, '').replace(INVISIBLE, '').replace(SPACES, ' ');
    return plain ? text : escaped(text);
  };

  const emphasized = (text, start, end) => text.split('\n').map((line) => {
    const [, before, inside, after] = EDGES.exec(line);
    return inside ? before + start + inside + end + after : line;
  }).join('\n');

  const linkTo = (element) => {
    if (base === null) return null;
    try {
      const url = new URL(element.getAttribute('href') ?? '', base);
      const isHere = url.href.split('#')[0] === base.split('#')[0];
      return LINKED.has(url.protocol) && !isHere ? url.href.replace(/[()]/g, (mark) => (mark === '(' ? '%28' : '%29')) : null;
    } catch {
      return null;
    }
  };

  const codeOf = (element) => {
    const text = element.textContent.replace(PRIVATE, '').replace(SPACES, ' ').trim();
    if (!text) return '';
    if (!text.includes('`')) return `\`${text}\``;
    const longest = Math.max(...text.match(/`+/g).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    return `${fence} ${text} ${fence}`;
  };

  /** Text in a line: a line break is a `\n`, and every other space is one space. */
  const inline = (node) => {
    if (node.nodeType === TEXT) return textOf(node.nodeValue);
    if (node.nodeType !== ELEMENT || leftOut(node)) return '';
    const name = node.localName;
    if (name === 'br') return '\n';
    if (!plain && CODE.has(name)) return codeOf(node);
    const text = [...node.childNodes].map(inline).join('');
    if (plain) return text;
    if (STRONG.has(name)) return emphasized(text, STRONG_START, STRONG_END);
    if (EMPHASIS.has(name)) return emphasized(text, EM_START, EM_END);
    if (name !== 'a') return text;
    const url = linkTo(node);
    const [, before, label, after] = EDGES.exec(text.replace(/\n/g, ' '));
    return url && label ? `${before}[${withEmphasis(label)}](${url})${after}` : text;
  };

  const lineOf = (text) => {
    const line = text.replace(/ {2,}/g, ' ').trim();
    return plain ? line : withEmphasis(line).replace(/!(?=\[)/g, '\\!');
  };

  /** A run of text between two blocks: an empty line in it, made with line breaks, parts two paragraphs. */
  const paragraphs = (run) => run.split(PARAGRAPH_BREAK).map((paragraph) => paragraph
    .split('\n')
    .map(lineOf)
    .filter(Boolean)
    .map((line) => (plain ? line : escapedStart(line)))
    .join(plain ? '\n' : '\\\n')).filter(Boolean);

  const oneLine = (element) => lineOf([...element.childNodes]
    .map((node) => (IS_BLOCK.has(node.localName) ? ` ${inline(node)} ` : inline(node)))
    .join('')
    .replace(/\n/g, ' '));

  const list = (element) => {
    const ordered = element.localName === 'ol';
    let number = Number.parseInt(element.getAttribute('start') ?? '1', 10) || 1;
    const items = [...element.children].filter((child) => !leftOut(child)).flatMap((child) => {
      const text = blocksOf(child).join('\n\n');
      if (!text) return [];
      const mark = ordered ? `${number}. ` : '- ';
      number += 1;
      return [indented(text, mark, ' '.repeat(mark.length))];
    });
    if (items.length === 0) return [];
    return [items.join(items.some((item) => item.includes('\n\n')) ? '\n\n' : '\n')];
  };

  const preformatted = (element) => {
    const text = element.textContent.replace(/\r\n?/g, '\n').replace(/^\n|\s+$/g, '');
    if (!text.trim()) return [];
    if (plain) return [text];
    // Without code in it, it is prose that keeps its line breaks.
    if (!element.querySelector('code') && !/lang|code|highlight/i.test(element.className)) {
      return paragraphs(escaped(text.replace(PRIVATE, '').replace(INVISIBLE, '').replace(/[ \t]+/g, ' ')));
    }
    const longest = Math.max(2, ...(text.match(/`{3,}/g) ?? []).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    return [`${fence}\n${text}\n${fence}`];
  };

  /** Only a table of data stays one: many pages lay out their text with the others. */
  const table = (element) => {
    const rows = [...element.querySelectorAll('tr')].filter((row) => row.closest('table') === element && !leftOut(row));
    const cells = rows.map((row) => [...row.children].filter((cell) => !leftOut(cell)));
    const columns = Math.max(0, ...cells.map((row) => row.length));
    const isData = !plain && columns > 1 && element.querySelector('th') && !element.querySelector('table, ul, ol, pre, blockquote');
    if (!isData) return blocksOf(element);
    const line = (row) => `| ${Array.from({ length: columns }, (_, at) => (row[at] ? oneLine(row[at]).replace(/\|/g, '\\|') : '')).join(' | ')} |`;
    const [head, ...body] = cells;
    const caption = element.querySelector('caption');
    const title = caption ? paragraphs(oneLine(caption)) : [];
    return [...title, [line(head), `|${' --- |'.repeat(columns)}`, ...body.map(line)].join('\n')];
  };

  const block = (element) => {
    const name = element.localName;
    const heading = HEADING.exec(name);
    if (heading) {
      const text = oneLine(element);
      if (!text) return [];
      return [plain ? text : `${'#'.repeat(Number(heading[1]))} ${text}`];
    }
    if (name === 'hr') return [plain ? '* * *' : '***'];
    if (name === 'ul' || name === 'ol') return list(element);
    if (name === 'pre') return preformatted(element);
    if (name === 'table') return table(element);
    const inside = blocksOf(element);
    if (name !== 'blockquote' || plain || inside.length === 0) return inside;
    return [inside.join('\n\n').split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')];
  };

  function blocksOf(parent) {
    const found = [];
    let run = '';
    const endRun = () => {
      found.push(...paragraphs(run));
      run = '';
    };
    for (const node of parent.childNodes) {
      if (node.nodeType !== ELEMENT || leftOut(node)) {
        run += inline(node);
      } else if (IS_BLOCK.has(node.localName)) {
        endRun();
        found.push(...block(node));
      } else if (node.querySelector(ANY_BLOCK)) {
        endRun();
        found.push(...blocksOf(node));
      } else {
        run += inline(node);
      }
    }
    endRun();
    return found;
  }

  return blocksOf(root).join('\n\n');
}
