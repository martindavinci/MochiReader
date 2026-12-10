// SPDX-License-Identifier: GPL-3.0-or-later
// Originale | Tradotto, and how far the translation has gone: in the head of a book, or over a document.
import { t } from '../core/i18n.js';
import { elementIn } from './panel-parts.js';
import { statePage } from './states.js';

/**
 * @param {(tag: string, className?: string, text?: string) => HTMLElement} element From `elementIn`.
 * @param {{main: () => string|null, progress: () => {done: number, total: number}|null,
 *   onChange: (callback: () => void) => void, onProgress: (callback: () => void) => void}} translation
 * @param {(main: 'original'|'translated') => void} onTranslate The other language was chosen.
 * @returns {{switcher: HTMLElement, status: HTMLElement, showStatus: (text: string|null) => void,
 *   showProgress: () => void}} `showStatus` puts a status of the shell's own, a download for instance, in place of the
 *   progress; null gives it back.
 */
export function translateSwitch(element, translation, onTranslate) {
  const status = element('span', 'book-translate-status');
  status.hidden = true;
  let statusByHand = null;
  const showProgress = () => {
    const progress = translation.progress();
    const text = statusByHand
      ?? (progress && progress.done < progress.total ? t('translate.progress', progress) : null);
    status.hidden = !text;
    status.textContent = text ?? '';
  };
  const switcher = element('div', 'book-translate');
  switcher.setAttribute('role', 'group');
  switcher.setAttribute('aria-label', t('translate.switch'));
  const choices = ['original', 'translated'].map((main) => {
    const button = element('button', 'book-translate-choice', t(`translate.${main}`));
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => {
      if ((translation.main() ?? 'original') !== main) onTranslate(main);
    });
    return { main, button };
  });
  const pressed = () => choices.forEach(({ main, button }) => {
    button.setAttribute('aria-pressed', String((translation.main() ?? 'original') === main));
  });
  switcher.append(...choices.map(({ button }) => button));
  pressed();
  translation.onChange(() => {
    pressed();
    showProgress();
  });
  translation.onProgress(showProgress);
  return {
    switcher,
    status,
    showProgress,
    showStatus(text) {
      statusByHand = text;
      showProgress();
    },
  };
}

/**
 * Where the models a translation needs are offered for download, hidden until then.
 * @param {HTMLElement} pane
 * @param {string} className
 * @returns {{box: HTMLElement, show: (offer: {text: string, onAccept: () => void}) => void}}
 */
export function downloadOffer(pane, className) {
  const box = elementIn(pane)('div', className);
  box.hidden = true;
  const close = () => {
    box.hidden = true;
    box.replaceChildren();
  };
  return {
    box,
    /** Asks once whether to download the models a translation needs. */
    show({ text, onAccept }) {
      box.replaceChildren(statePage(pane, {
        glyph: 'down',
        title: t('translate.offerTitle'),
        text,
        actions: [
          { label: t('translate.later'), run: close },
          { label: t('translate.get'), primary: true, run: () => { close(); onAccept(); } },
        ],
      }));
      box.hidden = false;
    },
  };
}
