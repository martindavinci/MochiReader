// SPDX-License-Identifier: GPL-3.0-or-later
// Finding words in the document in front. Loads with the first search.
import { t } from '../core/i18n.js';
import { foldQuery } from '../core/find.js';
import { icon, named } from './icons.js';
import { elementIn } from './panel-parts.js';

const TYPING_MS = 200;
// Past these the list is longer than anyone reads, and a word more finds better.
const MOST_RESULTS = 1000;
// A letter alone is in every word; in these scripts it can be a word.
const FEWEST_CHARS = 2;
const ONE_IS_A_WORD = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const COMPACT = 'compact';

const isEnough = (query) => {
  const wanted = foldQuery(query);
  return [...wanted].length >= FEWEST_CHARS || ONE_IS_A_WORD.test(wanted);
};

const nextTurn = () => new Promise((resolve) => {
  setTimeout(resolve);
});

/**
 * The panel stays open while the results are gone through, as a bar with the list folded: it comes back with the arrow
 * beside the count, or by typing.
 * @param {HTMLElement} host The panel, which this draws in from `open` to `closed`.
 * @param {{onGo: (entry: object, match: object, query: string) => Promise<void>}} handlers Takes a tab to a result.
 */
export function createSearch(host, { onGo }) {
  const element = elementIn(host);
  let parts = null;
  /** The tab searched, and what its text was then: another reader or language has other results. */
  let entry = null;
  let reader = null;
  let side = null;
  let query = '';
  let matches = [];
  let at = -1;
  let running = false;
  let capped = false;
  /** A step asked for before the results were there. */
  let waiting = 0;
  let run = 0;
  let typing = null;
  let going = false;
  let wanted = -1;
  let lastLabel = null;

  const sideOf = (of) => of?.translation?.side?.() ?? null;
  const isStale = () => entry?.reader !== reader || sideOf(entry?.reader) !== side;

  const drawCount = () => {
    if (!parts) return;
    const { count, prev, next, unfold, box } = parts;
    const none = !running && matches.length === 0 && isEnough(query);
    const total = `${matches.length}${capped ? '+' : ''}`;
    count.textContent = none ? t('find.none') : matches.length === 0 ? '' : at >= 0 ? `${at + 1}/${total}` : total;
    count.classList.toggle('searching', running);
    [prev, next, unfold].forEach((button) => button.toggleAttribute('disabled', matches.length === 0));
    unfold.setAttribute('aria-expanded', String(!box.classList.contains(COMPACT)));
    parts.most.hidden = !capped;
  };

  const fold = (compact) => {
    parts?.box.classList.toggle(COMPACT, compact);
    drawCount();
  };

  const addRows = (from) => {
    if (!parts) return;
    matches.slice(from).forEach((match, index) => {
      if (match.label !== lastLabel || !parts.list) {
        lastLabel = match.label;
        if (match.label) parts.results.append(element('h2', 'option-group', match.label));
        parts.list = element('ul', 'panel-list');
        parts.results.append(parts.list);
      }
      const { pre, match: words, post } = match.excerpt;
      const open = element('button', 'toc-entry find-result');
      const text = element('span', 'find-text');
      text.append(pre, element('mark', undefined, words), post);
      open.append(text);
      open.addEventListener('click', () => go(from + index));
      const row = element('li');
      row.append(open);
      parts.list.append(row);
      parts.rows.push(open);
    });
  };

  const markRow = () => {
    parts?.rows.forEach((row, place) => {
      if (place === at) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
    });
  };

  const clearRows = () => {
    lastLabel = null;
    if (!parts) return;
    parts.list = null;
    parts.rows = [];
    parts.results.replaceChildren();
  };

  /** One move at a time: of the steps asked for meanwhile only the last counts. */
  async function go(index) {
    wanted = index;
    if (going) return;
    going = true;
    try {
      while (wanted >= 0) {
        at = wanted;
        wanted = -1;
        markRow();
        fold(true);
        if (parts && parts.input.ownerDocument.activeElement !== parts.input) parts.input.focus();
        await onGo(entry, matches[at], query);
      }
    } catch (error) {
      console.warn(error);
    } finally {
      going = false;
    }
  }

  /** The first step goes from the place on screen, not from the top of the book. */
  const firstStep = (delta) => {
    const here = reader.searchAt();
    if (delta > 0) return Math.max(matches.findIndex((match) => match.at >= here), 0);
    const before = matches.findLastIndex((match) => match.at < here);
    return before < 0 ? matches.length - 1 : before;
  };

  const step = (delta) => {
    if (typing !== null || isStale()) {
      waiting = delta;
      search();
    } else if (running) waiting = delta;
    else if (matches.length > 0) go(at < 0 ? firstStep(delta) : (at + delta + matches.length) % matches.length);
  };

  async function search() {
    clearTimeout(typing);
    typing = null;
    run += 1;
    const mine = run;
    reader?.clearFound?.();
    reader = entry.reader;
    side = sideOf(reader);
    matches = [];
    at = -1;
    wanted = -1;
    capped = false;
    clearRows();
    running = Boolean(reader?.search) && isEnough(query);
    drawCount();
    if (!running) {
      waiting = 0;
      return;
    }
    try {
      reader.markFound(query);
      for await (const found of reader.search(query)) {
        if (mine !== run) return;
        const from = matches.length;
        matches.push(...found.slice(0, MOST_RESULTS - from));
        capped = matches.length >= MOST_RESULTS;
        if (found.length > 0) {
          addRows(from);
          drawCount();
        }
        if (capped) break;
        await nextTurn();
        if (mine !== run) return;
      }
    } catch (error) {
      console.warn(error);
    } finally {
      if (mine === run) {
        running = false;
        drawCount();
      }
    }
    if (mine !== run) return;
    const delta = waiting;
    waiting = 0;
    if (delta) step(delta);
  }

  const draw = () => {
    const doc = host.ownerDocument;
    const button = (className, glyph, label, keys, action) => {
      const made = element('button', className);
      named(made, label, keys);
      made.append(icon(doc, glyph, 14));
      // The words stay under the cursor while the results are gone through with the mouse.
      made.addEventListener('mousedown', (event) => event.preventDefault());
      made.addEventListener('click', () => action());
      return made;
    };
    const box = element('div', 'find');
    const head = element('div', 'find-bar');
    const input = element('input', 'find-input');
    input.setAttribute('type', 'text');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('placeholder', t('find.title'));
    input.setAttribute('aria-label', t('find.title'));
    input.value = query;
    const count = element('output', 'find-count');
    const prev = button('find-step find-prev', 'up', t('find.prev'), 'Shift+F3', () => step(-1));
    const next = button('find-step find-next', 'down', t('find.next'), 'F3', () => step(1));
    const unfold = button('find-step find-unfold', 'contents', t('find.list'), null, () => fold(!box.classList.contains(COMPACT)));
    // Answered by `createPanels`, as in the head of any panel.
    const close = element('button', 'panel-close');
    named(close, t('panel.close'), 'Esc');
    close.append(icon(doc, 'close', 12));
    head.append(icon(doc, 'search'), input, count, prev, next, unfold, close);
    const results = element('div', 'find-results');
    const most = element('p', 'find-most', t('find.most', { n: MOST_RESULTS }));
    const body = element('div', 'panel-body');
    body.append(results, most);
    box.append(head, body);

    input.addEventListener('input', () => {
      query = input.value;
      waiting = 0;
      // What is under way looks for other words.
      run += 1;
      fold(false);
      clearTimeout(typing);
      typing = setTimeout(search, TYPING_MS);
    });
    input.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        step(event.shiftKey ? -1 : 1);
      } else if (event.key === 'ArrowDown' && !box.classList.contains(COMPACT) && parts.rows.length > 0) {
        event.preventDefault();
        parts.rows[0].focus();
      }
    });
    parts = { box, input, count, prev, next, unfold, results, most, list: null, rows: [] };
    host.setAttribute('aria-label', t('find.title'));
    host.replaceChildren(box);
  };

  return {
    /** Draws the panel for a tab, with the words looked for last. `compact` leaves the list folded. */
    open(of, { compact = false } = {}) {
      const same = entry === of;
      entry = of;
      lastLabel = null;
      draw();
      fold(compact);
      if (same && matches.length > 0 && !isStale()) {
        addRows(0);
        markRow();
        reader.markFound(query, matches[at]);
        drawCount();
      } else search();
    },
    /** The words are selected, so that typing looks for others. */
    focus() {
      parts?.input.focus();
      parts?.input.select?.();
    },
    step,
    /** The panel has left: the marks go, and the words and the results stay for the next time. */
    closed() {
      clearTimeout(typing);
      // A search not over has only part of the results.
      if (running || typing !== null) matches = [];
      typing = null;
      run += 1;
      running = false;
      waiting = 0;
      parts = null;
      reader?.clearFound?.();
    },
    /** Whether there are words to go on looking for. */
    hasQuery: () => isEnough(query),
  };
}
