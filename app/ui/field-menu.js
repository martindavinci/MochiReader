// SPDX-License-Identifier: GPL-3.0-or-later
// The right click menu of a text field, which WebView2 no longer shows on its own (native.rs). Loads with the first one.
import { t } from '../core/i18n.js';
import { openMenu } from './menu.js';

// The fields that have a selection to cut and copy: an email or a number field has none a page can read.
const TEXT_TYPES = new Set(['', 'text', 'search', 'url', 'tel']);
const LINE_BREAKS = /[\r\n]+/g;

/** @returns {HTMLInputElement|HTMLTextAreaElement|null} The text field `target` is, or null. */
export function textFieldOf(target) {
  const field = target?.closest?.('input, textarea');
  if (!field) return null;
  if (field.localName === 'textarea') return field;
  return TEXT_TYPES.has((field.getAttribute('type') ?? '').toLowerCase()) ? field : null;
}

/**
 * Cut, copy, paste and select all, for `field`. What is written goes in as if typed, so Ctrl+Z takes it back.
 * @param {HTMLInputElement|HTMLTextAreaElement} field
 * @param {{x: number, y: number}} at
 * @param {{readText: () => Promise<string>, writeText: (text: string) => Promise<void>}} [clipboard]
 * @returns {HTMLElement}
 */
export function openFieldMenu(field, at, clipboard = navigator.clipboard) {
  const page = field.ownerDocument;
  const { selectionStart: start, selectionEnd: end, value } = field;
  const selected = value.slice(start, end);
  const writable = !field.readOnly && !field.disabled;
  // The menu took the focus: the field gets it back, with the selection it had.
  const back = () => {
    field.focus();
    field.setSelectionRange(start, end);
  };
  const write = (text) => {
    back();
    if (page.execCommand?.(text ? 'insertText' : 'delete', false, text)) return;
    field.setRangeText(text, start, end, 'end');
    field.dispatchEvent(new page.defaultView.Event('input', { bubbles: true }));
  };
  return openMenu(page, at, [
    {
      label: t('menu.cut'),
      glyph: 'cut',
      keys: 'Ctrl+X',
      disabled: !selected || !writable,
      run: () => {
        clipboard.writeText(selected);
        write('');
      },
    },
    {
      label: t('menu.copy'),
      glyph: 'copy',
      keys: 'Ctrl+C',
      disabled: !selected,
      run: () => {
        back();
        clipboard.writeText(selected);
      },
    },
    {
      label: t('menu.paste'),
      glyph: 'paste',
      keys: 'Ctrl+V',
      disabled: !writable,
      run: async () => {
        const copied = await clipboard.readText().catch(() => '');
        // One line holds no line break: a field pasted into by the keys gets spaces for them too.
        const text = field.localName === 'textarea' ? copied : copied.replace(LINE_BREAKS, ' ');
        if (text) write(text);
        else back();
      },
    },
    {
      label: t('menu.selectAll'),
      glyph: 'blank',
      keys: 'Ctrl+A',
      disabled: !value,
      run: () => {
        field.focus();
        field.select();
      },
    },
  ]);
}
