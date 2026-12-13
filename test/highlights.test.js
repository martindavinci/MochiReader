// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { findPassages, rangeOf, textOf } from '../app/core/find.js';
import { exportName, highlightsToMarkdown, MOST_PASSAGE_CHARS } from '../app/core/highlights.js';
import { setLang } from '../app/core/i18n.js';
import en from '../app/lang/en.js';
import { createDocumentHighlights } from '../app/readers/document-highlights.js';
import { createHighlights } from '../app/ui/highlights.js';
import { withHighlights } from './speech-fakes.js';

const after = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

function page(html) {
  const { document } = parseHTML(`<!doctype html><html><body><article>${html}</article></body></html>`);
  withHighlights(document);
  return document;
}

test('a text is told as it is written, a block on each line, and found again across its blocks', () => {
  const document = page('<p>Primo  <b>bra</b>no.\n</p><ul><li>Uno\n<ul><li>Due</li></ul></li></ul><p hidden>no</p>');
  const article = document.querySelector('article');
  assert.equal(textOf(article, { skip: '[hidden]' }), 'Primo brano.\nUno\nDue');
  const [[across], none, twice] = findPassages(article, ['brano.\nUno', 'brano. Uno', 'o'], { skip: '[hidden]' });
  const range = rangeOf(across);
  assert.equal(range.startContainer.data, 'bra');
  assert.equal(range.endContainer.data, 'Uno\n');
  assert.equal(range.endOffset, 3);
  assert.deepEqual(none, []);
  assert.equal(twice.length, 3);
});

test('the passages leave as quotes under their chapters, as they are written', () => {
  const passage = (text, note, chapter) => ({ text, note, chapter });
  assert.equal(highlightsToMarkdown('Libro *bello*', [
    passage('Uno\n# due', '', 'Capitolo 1'),
    passage('1. tre', ' **mia** nota\n', 'Capitolo 1'),
    passage('quattro_', '', 'Capitolo 2'),
  ]), [
    '# Libro \\*bello\\*', '## Capitolo 1', '> Uno\n>\n> \\# due', '> 1\\. tre', '**mia** nota', '## Capitolo 2', '> quattro\\_\n',
  ].join('\n\n'));
});

test('the file they leave in never has the name of the document', () => {
  assert.equal(exportName('appunti.md', 'Highlights'), 'appunti - Highlights');
  assert.equal(exportName('Che fare? Parte 1/2', 'Note'), 'Che fare Parte 1 2 - Note');
  assert.ok(exportName('x'.repeat(400), 'Note').endsWith('- Note'));
});

const HTML = '<h2 data-sourcepos="1:1-1:3">Cap</h2><p data-sourcepos="3:1-3:9">la casa e la casa</p><p data-sourcepos="5:1-5:9">la casa</p>';

function documentHighlights(html = HTML) {
  const document = page(html);
  const article = document.querySelector('article');
  const marks = createDocumentHighlights({
    article,
    headings: [{ text: 'Cap', line: 1 }],
    lineOf: (block) => (block ? Number.parseInt(block.getAttribute('data-sourcepos'), 10) : 0),
  });
  return { document, marks, highlights: document.defaultView.CSS.highlights };
}

/** The range of a selection: linkedom can neither copy what is in one nor compare a point with it. */
function selection(node, from, to) {
  const document = node.ownerDocument;
  const range = document.createRange();
  range.setStart(node, from);
  range.setEnd(node, to);
  range.cloneContents = () => document.createTextNode(node.data.slice(from, to));
  range.comparePoint = (other, offset) => {
    if (other === node) return offset < from ? -1 : offset > to ? 1 : 0;
    return node.compareDocumentPosition(other) & 4 ? 1 : -1;
  };
  return range;
}

test('a passage is kept with its line, its heading, and which one of the line it is', () => {
  const { document, marks } = documentHighlights();
  const text = document.querySelector('p').firstChild;
  assert.deepEqual(marks.selected(selection(text, 10, 17)), {
    position: { kind: 'md', line: 3, sentence: 0, nth: 1 }, text: 'la casa', label: 'Cap',
  });
  assert.equal(marks.selected(selection(text, 2, 3)), null, 'a space is nothing to mark');
});

test('a passage is marked again where it was, or where its text has gone, and one that is gone is told', () => {
  const { document, marks, highlights } = documentHighlights();
  const one = (id, line, nth, text = 'la casa', more = {}) => ({ id, color: 'green', note: '', position: { line, nth }, text, ...more });
  assert.deepEqual(marks.show([one('a', 3, 1), one('b', 40, 0, 'la casa', { color: 'pink', note: 'x' }), one('c', 3, 0, 'il mare')]), ['c']);
  const [first] = highlights.get('mochi-mark-green').ranges;
  assert.equal(first.startOffset, 10);
  const [moved] = highlights.get('mochi-mark-pink').ranges;
  assert.ok(moved.startContainer === document.querySelectorAll('p')[1].firstChild);
  assert.deepEqual(highlights.get('mochi-mark-noted').ranges, [moved]);
  assert.ok(highlights.get('mochi-mark-green').priority < 0, 'under the voice');
  marks.show([]);
  assert.equal(highlights.size, 0);
});

test('a translation is not in the document: nothing of it can be marked', () => {
  const { document, marks } = documentHighlights('<p data-sourcepos="1:1-1:2"><span data-mochi-orig>The house</span><span data-mochi-tr>La casa</span></p>');
  assert.deepEqual(marks.selected(selection(document.querySelector('[data-mochi-tr]').firstChild, 0, 2)), { position: null });
  assert.equal(marks.selected(selection(document.querySelector('[data-mochi-orig]').firstChild, 0, 3)).text, 'The');
});

function setup({ kept = [], missing = [] } = {}) {
  setLang('en');
  const { document, window } = parseHTML('<!doctype html><html><body><aside id="panel"></aside></body></html>');
  window.HTMLElement.prototype.focus = function focus() {
    window.focused = this;
  };
  const host = document.getElementById('panel');
  const log = [];
  const toasts = [];
  let stored = kept;
  let open = false;
  const invoke = async (command, args) => {
    log.push([command, args]);
    if (command === 'state_highlights') return structuredClone(stored);
    if (command === 'state_remove_highlight') stored = stored.filter(({ id }) => id !== args.id);
    if (command === 'state_save_highlight') {
      stored = [...stored.filter(({ id }) => id !== args.highlight.id), structuredClone(args.highlight)];
    }
    return command === 'save_markdown_as' ? `C:\\x\\${args.name}` : undefined;
  };
  const entry = {
    key: 'md:a',
    path: 'C:/x/a.md',
    title: 'a.md',
    reader: {
      shown: [],
      unselected: 0,
      showHighlights: async (list) => {
        entry.reader.shown = list;
        return missing;
      },
      unselect: () => {
        entry.reader.unselected += 1;
      },
    },
  };
  const opened = [];
  const highlights = createHighlights(host, {
    invoke,
    activeEntry: () => entry,
    isShown: () => open,
    showPanel: async () => {
      open = true;
      highlights.draw();
    },
    showToast: (text, options) => toasts.push({ text, ...options }),
    focusText: () => {},
    onOpen: (highlight) => opened.push(highlight.id),
    guardRemoval: (action) => action,
    color: 'green',
  });
  const click = (selector, at = 0) => host.querySelectorAll(selector)[at].dispatchEvent(new window.Event('click'));
  return { host, window, entry, highlights, log, toasts, opened, click, stored: () => stored, show: () => { open = true; highlights.draw(); }, hide: () => { open = false; return highlights.closed(); } };
}

const selected = (line, text = 'brano') => ({ position: { kind: 'md', line, sentence: 0, nth: 0 }, text, label: 'Cap' });
const one = (id, line, more = {}) => ({ id, key: 'md:a', path: 'C:/x/a.md', title: 'a.md', position: { kind: 'md', line, sentence: 0, nth: 0 }, text: `testo ${id}`, note: '', color: 'yellow', chapter: 'Cap', createdAt: 5, ...more });

test('a passage marked is kept in the colour used last, and the same one again only changes colour', async () => {
  const { entry, highlights, stored, toasts } = setup();
  await highlights.add(entry, selected(3));
  const [{ id, ...kept }] = stored();
  assert.ok(id);
  assert.deepEqual({ ...kept, createdAt: 0 }, {
    key: 'md:a', path: 'C:/x/a.md', title: 'a.md', position: selected(3).position, text: 'brano', note: '', color: 'green', chapter: 'Cap', createdAt: 0,
  });
  assert.equal(entry.reader.shown.length, 1);
  assert.equal(entry.reader.unselected, 1, 'the selection would hide the colour');
  assert.equal(toasts.at(-1).text, en['highlights.added']);
  await highlights.add(entry, selected(3), { chosen: 'pink' });
  assert.deepEqual(stored().map((highlight) => [highlight.id, highlight.color]), [[id, 'pink']]);
  await highlights.add(entry, selected(9));
  assert.equal(stored().at(-1).color, 'pink');
});

test('a translation, or a text too long, is not marked, and the reader is told why', async () => {
  const { entry, highlights, stored, toasts } = setup();
  await highlights.add(entry, { position: null });
  await highlights.add(entry, selected(3, 'x'.repeat(MOST_PASSAGE_CHARS + 1)));
  assert.deepEqual(toasts.map(({ text }) => text), [en['highlights.translated'], en['highlights.tooLong']]);
  assert.deepEqual(stored(), []);
});

test('the panel lists the passages in the order of the text, and says which are gone from it', async () => {
  const { host, entry, highlights, show, click, opened } = setup({ missing: ['b'] });
  await highlights.keep(entry, [one('b', 9), one('a', 2, { note: 'mia' })]);
  show();
  assert.deepEqual([...host.querySelectorAll('.highlight-text')].map((text) => text.textContent), ['testo a', 'testo b']);
  assert.equal(host.querySelector('.highlight-note').textContent, 'mia');
  assert.ok(host.querySelectorAll('.highlight-about')[1].textContent.startsWith(en['highlights.missing']));
  click('.highlight-open', 1);
  await after(5);
  assert.deepEqual(opened, ['b']);
});

test('a note is kept as it is typed, and nothing typed is lost when the panel goes', async () => {
  const { host, window, entry, highlights, show, click, stored, hide } = setup({ kept: [one('a', 2)] });
  await highlights.keep(entry, structuredClone(stored()));
  show();
  click('.highlight-button');
  await after(5);
  const field = host.querySelector('.highlight-note-field');
  assert.ok(window.focused === field);
  field.value = 'una nota';
  field.dispatchEvent(new window.Event('input'));
  assert.equal(stored()[0].note, '');
  await hide();
  assert.equal(stored()[0].note, 'una nota');
  assert.equal(entry.reader.shown[0].note, 'una nota', 'and the passage shows it has one');
  show();
  assert.equal(host.querySelector('.highlight-note-field'), null);
});

test('a passage taken away can be put back, note and all', async () => {
  const { entry, highlights, show, click, stored, toasts } = setup({ kept: [one('a', 2, { note: 'mia' })] });
  await highlights.keep(entry, stored());
  show();
  click('.highlight-button', 1);
  await after(5);
  assert.deepEqual(stored(), []);
  await toasts.at(-1).action.run();
  assert.equal(stored()[0].note, 'mia');
});

test('all of them leave in one file, and a file that cannot be saved is told', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { entry, highlights, show, click, stored, log, toasts } = setup({ kept: [one('a', 2)] });
  await highlights.keep(entry, stored());
  show();
  click('.highlight-export');
  await after(5);
  const [, { name, text }] = log.find(([command]) => command === 'save_markdown_as');
  assert.equal(name, `a - ${en['highlights.title']}.md`);
  assert.match(text, /^# a\.md\n\n## Cap\n\n> testo a\n$/);
  assert.ok(toasts.at(-1).text.includes(name));
});

test('the menu of the text marks what is selected, and changes or removes what is marked', async () => {
  const { entry, highlights, stored } = setup({ kept: [one('a', 2)] });
  await highlights.keep(entry, stored());
  assert.deepEqual(highlights.menuItems(entry, null, null), []);
  const [colors, add, addNote] = highlights.menuItems(entry, selected(7), 'a');
  assert.deepEqual(colors.choices.map(({ color }) => color), ['yellow', 'green', 'blue', 'pink']);
  assert.deepEqual([add.label, addNote.label], [en['highlights.add'], en['highlights.addNote']]);
  await colors.choices[2].run();
  assert.equal(stored().at(-1).color, 'blue');
  const [change, , remove] = highlights.menuItems(entry, null, 'a');
  assert.deepEqual(change.choices.map(({ current }) => current), [true, false, false, false]);
  await remove.run();
  assert.equal(stored().some(({ id }) => id === 'a'), false);
});
