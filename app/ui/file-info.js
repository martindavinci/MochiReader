// SPDX-License-Identifier: GPL-3.0-or-later
// The information of a file: how much text it has, how big it is, and how much of it is selected. Loads when asked.
import { getLocale, t } from '../core/i18n.js';
import { elementIn, panelHead } from './panel-parts.js';

const BYTES_PER_UNIT = 1024;
const UNITS = ['kilobyte', 'megabyte', 'gigabyte'];
const UNIT_DIGITS = 1;
/** Still being found out. */
const WAITING = '…';
/** Nothing to say: the file did not answer, or the tab has no text. */
const UNKNOWN = '—';

/**
 * @param {number} bytes
 * @param {string} locale
 * @returns {string} The bytes, and beside them the size in the largest unit that has at least one.
 */
export function sizeText(bytes, locale) {
  const exact = new Intl.NumberFormat(locale, { style: 'unit', unit: 'byte', unitDisplay: 'long' }).format(bytes);
  let size = bytes;
  let unit = -1;
  while (unit < UNITS.length - 1 && size >= BYTES_PER_UNIT) {
    size /= BYTES_PER_UNIT;
    unit += 1;
  }
  if (unit < 0) return exact;
  const short = new Intl.NumberFormat(locale, { style: 'unit', unit: UNITS[unit], maximumFractionDigits: UNIT_DIGITS }).format(size);
  return `${short} (${exact})`;
}

/**
 * Each value is `undefined` while it is being found out, `null` when there is nothing to say.
 * @typedef {{characters: number, words: number, lines: number}} Stats
 * @param {HTMLElement} host
 * @param {{path: string, stats?: Stats|null, size?: number|null, selected: Stats|null}} info `selected` is null when
 *   no text is.
 */
export function renderFileInfo(host, { path, stats, size, selected }) {
  const element = elementIn(host);
  const locale = getLocale();
  const number = new Intl.NumberFormat(locale);
  const valueOf = (value, write) => {
    if (value === undefined) return WAITING;
    return value === null ? UNKNOWN : write(value);
  };
  const count = (key) => valueOf(stats, (found) => number.format(found[key]));
  const rows = [
    ['info.characters', count('characters')],
    ['info.words', count('words')],
    ['info.lines', count('lines')],
    ['info.size', valueOf(size, (bytes) => sizeText(bytes, locale))],
    ['info.selected', selected
      ? t('info.selection', { characters: number.format(selected.characters), words: number.format(selected.words) })
      : t('info.noSelection')],
  ];
  const list = element('dl', 'file-info');
  list.append(...rows.flatMap(([label, value]) => [element('dt', undefined, t(label)), element('dd', undefined, value)]));
  const body = element('div', 'panel-body');
  body.append(element('p', 'file-info-path', path), list, element('p', 'panel-message', t('info.note')));
  host.replaceChildren(panelHead(host, { glyph: 'info', title: t('info.title') }), body);
}
