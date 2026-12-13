// SPDX-License-Identifier: GPL-3.0-or-later
// The passages marked in the document in front: what the menu of the text offers on them, and their panel with the
// notes. Loads with the first of them, or the first menu.
import { exportName, highlightsToMarkdown, MARK_COLORS, MOST_PASSAGE_CHARS } from '../core/highlights.js';
import { getLang, t } from '../core/i18n.js';
import { fileName } from '../core/paths.js';
import { comparePlaces } from '../core/places.js';
import { icon, named } from './icons.js';
import { elementIn, panelEmpty, panelFoot, panelHead } from './panel-parts.js';
import { keepFocus } from './panels.js';

const NOTE_SAVE_MS = 400;
const REMOVE_MARK = '×';
const NOTE_ROWS = '3';

const isThisYear = (date) => date.getFullYear() === new Date().getFullYear();
const dayOf = (ms) => {
  const date = new Date(ms);
  return date.toLocaleDateString(getLang(), { day: 'numeric', month: 'short', year: isThisYear(date) ? undefined : 'numeric' });
};
const isSamePlace = (a, b) => comparePlaces(a, b) === 0 && (a.nth ?? 0) === (b.nth ?? 0);

/**
 * @param {HTMLElement} host The panel.
 * @param {{invoke: (command: string, args?: object) => Promise<*>, activeEntry: () => object|null, isShown: () => boolean,
 *   showPanel: () => Promise<void>, showToast: (text: string, options?: object) => void, focusText: () => void,
 *   onOpen: (highlight: object) => void, guardRemoval: (action: Function) => Function, color?: string|null}} parts
 *   `color` is the one used last.
 */
export function createHighlights(host, {
  invoke, activeEntry, isShown, showPanel, showToast, focusText, onOpen, guardRemoval, color: lastColor = null,
}) {
  const document = host.ownerDocument;
  const element = elementIn(host);
  let color = MARK_COLORS.includes(lastColor) ? lastColor : MARK_COLORS[0];
  /** What each tab has, in the order of its text, and which of it is no longer in its file. */
  const known = new WeakMap();
  /** The one whose note is being written. */
  let editing = null;
  /** Writes the note being typed, while it is not written yet. */
  let writeNote = null;

  const listOf = (entry) => known.get(entry)?.list ?? [];

  const keep = async (entry, highlights) => {
    const { reader } = entry;
    const list = [...highlights].sort((a, b) => comparePlaces(a.position, b.position));
    known.set(entry, { list, missing: new Set() });
    const missing = await reader.showHighlights(list);
    // A file read again has a new reader, which marks its own.
    if (entry.reader === reader && listOf(entry) === list) known.set(entry, { list, missing: new Set(missing) });
  };

  const reload = async (entry) => {
    await keep(entry, await invoke('state_highlights', { key: entry.key }) ?? []);
    if (isShown() && activeEntry() === entry) draw();
  };

  const save = async (entry, highlight) => {
    await invoke('state_save_highlight', { highlight });
    await reload(entry);
  };

  const useColor = (next) => {
    if (next === color) return;
    color = next;
    invoke('state_set_option', { name: 'highlightColor', value: next });
  };

  const flushNote = async () => {
    await writeNote?.();
  };

  const editNote = async (id) => {
    await flushNote();
    if (isShown()) {
      editing = id;
      draw();
    } else {
      // What was open says it left on the way, and that ends the writing of a note.
      const opened = showPanel();
      editing = id;
      await opened;
      draw();
    }
    const field = host.querySelector('.highlight-note-field');
    field?.scrollIntoView?.({ block: 'nearest' });
    field?.focus();
  };

  /** @param {import('../readers/reader.js').Selected} selected */
  const add = async (entry, selected, { chosen = color, annotate = false } = {}) => {
    if (!selected.position) {
      showToast(t('highlights.translated'));
      return;
    }
    if (selected.text.length > MOST_PASSAGE_CHARS) {
      showToast(t('highlights.tooLong'));
      return;
    }
    useColor(chosen);
    const { position, text, label } = selected;
    // The same passage again is the one there is, in the colour chosen now.
    const before = listOf(entry).find((one) => one.text === text && isSamePlace(one.position, position));
    const highlight = before ? { ...before, color: chosen } : {
      id: crypto.randomUUID(),
      key: entry.key,
      path: entry.path,
      title: entry.title,
      position,
      text,
      note: '',
      color: chosen,
      chapter: label,
      createdAt: Date.now(),
    };
    await save(entry, highlight);
    // Its colour would stay under that of the selection.
    entry.reader?.unselect();
    if (annotate) await editNote(highlight.id);
    else showToast(t('highlights.added'), { glyph: 'check', action: { label: t('highlights.note'), run: () => editNote(highlight.id) } });
  };

  const remove = async (entry, highlight) => {
    if (editing === highlight.id) {
      await flushNote();
      editing = null;
    }
    await invoke('state_remove_highlight', { id: highlight.id });
    await reload(entry);
    showToast(t('highlights.removed'), { action: { label: t('action.undo'), run: () => save(entry, highlight) } });
  };

  const exportAll = async (entry) => {
    await flushNote();
    try {
      const path = await invoke('save_markdown_as', {
        name: `${exportName(entry.title, t('highlights.title'))}.md`, text: highlightsToMarkdown(entry.title, listOf(entry)),
      });
      if (path) showToast(t('highlights.exported', { name: fileName(path) }), { glyph: 'check' });
    } catch (error) {
      console.warn(error);
      showToast(t('highlights.exportFailed'), { glyph: 'alert' });
    }
  };

  const colorChoices = (current, run) => MARK_COLORS.map((name) => ({
    color: name, label: t(`highlights.${name}`), current: name === current, run: () => run(name),
  }));

  const editorOf = (entry, highlight) => {
    const editor = element('div', 'highlight-editor');
    const field = element('textarea', 'highlight-note-field');
    field.value = highlight.note;
    field.setAttribute('rows', NOTE_ROWS);
    field.setAttribute('aria-label', t('highlights.note'));
    field.setAttribute('placeholder', t('highlights.placeholder'));
    let timer = 0;
    field.addEventListener('input', () => {
      // Into the list too: from there the field is drawn again.
      highlight.note = field.value;
      clearTimeout(timer);
      writeNote = () => {
        clearTimeout(timer);
        writeNote = null;
        return invoke('state_save_highlight', { highlight: { ...highlight } });
      };
      timer = setTimeout(() => writeNote?.(), NOTE_SAVE_MS);
    });
    const finish = async () => {
      await flushNote();
      editing = null;
      await reload(entry);
    };
    field.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || !event.ctrlKey) return;
      event.preventDefault();
      finish();
    });
    const changeColor = async (chosen) => {
      await flushNote();
      useColor(chosen);
      await save(entry, { ...highlight, color: chosen });
    };
    const colors = element('div', 'highlight-colors');
    colors.append(...colorChoices(highlight.color, changeColor).map(({ color: name, label, current, run }) => {
      const dot = element('button', 'mark-dot');
      dot.setAttribute('data-color', name);
      dot.setAttribute('aria-pressed', String(current));
      named(dot, label);
      dot.addEventListener('click', run);
      return dot;
    }));
    const done = element('button', 'btn btn-secondary highlight-done', t('highlights.done'));
    done.addEventListener('click', finish);
    const actions = element('div', 'highlight-actions');
    actions.append(colors, done);
    editor.append(field, actions);
    return editor;
  };

  const rowOf = (entry, highlight, isMissing) => {
    const isEdited = editing === highlight.id;
    const row = element('li', 'highlight');
    row.setAttribute('data-color', highlight.color);
    const open = element('button', 'highlight-open');
    open.append(element('span', 'highlight-text', highlight.text));
    if (highlight.note && !isEdited) open.append(element('span', 'highlight-note', highlight.note));
    const about = [isMissing ? t('highlights.missing') : highlight.chapter, dayOf(highlight.createdAt)].filter(Boolean);
    open.append(element('span', 'highlight-about', about.join(' · ')));
    open.addEventListener('click', async () => {
      await flushNote();
      onOpen(highlight);
    });
    const edit = element('button', 'highlight-button');
    edit.append(icon(document, 'pencil', 14));
    named(edit, t('highlights.editNote'));
    edit.addEventListener('click', () => editNote(highlight.id));
    const away = element('button', 'highlight-button', REMOVE_MARK);
    named(away, t('highlights.remove'));
    away.addEventListener('click', guardRemoval(() => remove(entry, highlight)));
    row.append(open, edit, away);
    if (isEdited) row.append(editorOf(entry, highlight));
    return row;
  };

  function draw() {
    const entry = activeEntry();
    const { list, missing } = known.get(entry) ?? { list: [], missing: new Set() };
    const refocus = keepFocus(host);
    const head = panelHead(host, { glyph: 'marker', title: t('highlights.title'), count: list.length || '' });
    if (list.length === 0) {
      host.replaceChildren(head, panelEmpty(host, { glyph: 'marker', title: t('highlights.none'), text: t('highlights.noneText') }));
      return;
    }
    const rows = element('ul', 'panel-list');
    rows.append(...list.map((highlight) => rowOf(entry, highlight, missing.has(highlight.id))));
    const body = element('div', 'panel-body');
    body.append(rows);
    const out = element('button', 'link-button highlight-export', t('highlights.export'));
    out.addEventListener('click', () => exportAll(entry));
    host.replaceChildren(head, body, panelFoot(host, out));
    refocus();
  }

  return {
    keep,
    add,
    draw,
    /** The panel has left: what was typed stays, and a passage that got a note is marked as such. */
    async closed() {
      const edited = editing !== null;
      const entry = activeEntry();
      editing = null;
      await flushNote();
      if (edited && entry?.reader) await reload(entry);
    },
    /**
     * @param {object} entry
     * @param {import('../readers/reader.js').Selected|null} selected
     * @param {string|null} id The passage marked where the menu opens.
     * @returns {object[]} What the menu of the text offers there, for `openMenu`.
     */
    menuItems(entry, selected, id) {
      const backInText = (action) => (...args) => {
        focusText();
        return action(...args);
      };
      if (selected) {
        return [
          { label: t('highlights.add'), choices: colorChoices(null, backInText((chosen) => add(entry, selected, { chosen }))) },
          { label: t('highlights.add'), glyph: 'marker', keys: 'Ctrl+H', run: backInText(() => add(entry, selected)) },
          { label: t('highlights.addNote'), glyph: 'pencil', run: () => add(entry, selected, { annotate: true }) },
        ];
      }
      const there = listOf(entry).find((highlight) => highlight.id === id);
      if (!there) return [];
      const changeColor = (chosen) => {
        useColor(chosen);
        return save(entry, { ...there, color: chosen });
      };
      return [
        { label: t('highlights.title'), choices: colorChoices(there.color, backInText(changeColor)) },
        { label: t('highlights.editNote'), glyph: 'pencil', run: () => editNote(there.id) },
        { label: t('highlights.remove'), glyph: 'close', run: backInText(() => remove(entry, there)) },
      ];
    },
  };
}
