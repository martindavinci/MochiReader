// SPDX-License-Identifier: GPL-3.0-or-later
// Where the address of a page or of a file is typed. Loads with the first one.
import { t } from '../core/i18n.js';
import { elementIn, panelHead } from './panel-parts.js';

/**
 * @param {HTMLElement} host
 * @param {{onOpen: (address: string, form: {fail: (message: string) => void, isOpen: () => boolean}) => void,
 *   address?: string}} options `onOpen` hears what was typed, and says with `fail` why it did not open. An `address`
 *   given here is opened at once, as if typed.
 * @returns {{focus: () => void}}
 */
export function renderUrlPanel(host, { onOpen, address = '' }) {
  const element = elementIn(host);
  const form = element('form', 'url-form');
  const field = element('input', 'url-input');
  field.setAttribute('type', 'text');
  field.setAttribute('inputmode', 'url');
  field.setAttribute('spellcheck', 'false');
  field.setAttribute('autocomplete', 'off');
  field.setAttribute('placeholder', 'https://');
  field.setAttribute('aria-label', t('url.address'));
  const open = element('button', 'btn btn-primary', t('url.go'));
  open.setAttribute('type', 'submit');
  const row = element('div', 'url-row');
  row.append(field, open);
  const note = element('p', 'url-note', t('url.hint'));
  note.setAttribute('role', 'status');
  form.append(row, note);

  let busy = false;
  const show = (isBusy, text, failed = false) => {
    busy = isBusy;
    open.disabled = isBusy;
    field.toggleAttribute('readonly', isBusy);
    note.textContent = text;
    note.classList.toggle('failed', failed);
  };
  const submit = () => {
    if (busy || !field.value.trim()) return;
    show(true, t('url.working'));
    onOpen(field.value, {
      fail: (message) => {
        show(false, message, true);
        field.focus();
      },
      isOpen: () => form.isConnected,
    });
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit();
  });
  host.replaceChildren(panelHead(host, { glyph: 'link', title: t('url.title') }), form);
  field.value = address;
  submit();
  return { focus: () => field.focus() };
}
