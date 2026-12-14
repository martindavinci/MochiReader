// SPDX-License-Identifier: GPL-3.0-or-later
// Around the frame of a book, never in it: the frame is the book's. Loads with the first book.
import { t } from '../core/i18n.js';
import { icon, named } from './icons.js';
import { elementIn } from './panel-parts.js';
import { statePage } from './states.js';
import { downloadOffer, translateSwitch } from './translate-switch.js';

const BOOK = 'foliate-view, .book-stage';

/**
 * @param {HTMLElement} pane Holds the view of the book.
 * @param {import('../readers/reader.js').Reader} reader
 * @param {{title: string, onChapter: (chapter: number, chapters: number) => void,
 *   onTranslate?: (main: 'original'|'translated') => void, onPrevEnd?: () => void,
 *   onSaveTranslation?: (opener: Element) => void}} options `onPrevEnd` goes to the end of the chapter before.
 * @returns {{destroy: () => void, offerDownload: (offer: {text: string, onAccept: () => void}) => void,
 *   showStatus: (text: string|null) => void}}
 */
export function mountBookChrome(pane, reader, {
  title, onChapter, onTranslate = () => {}, onPrevEnd = () => reader.goToPrevEnd(), onSaveTranslation = () => {},
}) {
  const doc = pane.ownerDocument;
  const element = elementIn(pane);

  const turn = (className, glyph, label, keys, action) => {
    const button = element('button', `book-turn ${className}`);
    named(button, label, keys);
    button.append(icon(doc, glyph, 14));
    // The keys stay with the page, however the page was turned.
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', () => action());
    return button;
  };

  const head = element('div', 'book-head');
  const heading = element('span', 'book-title', title);
  heading.setAttribute('title', title);
  head.append(heading);

  // Originale | Tradotto: which language is shown first and read aloud. Only where the book can be translated.
  const { translation } = reader;
  const controls = translation ? translateSwitch(element, translation, onTranslate) : null;
  if (controls) {
    // There from the first chapter translated: what is saved is the translation made so far.
    const save = element('button', 'book-translate-save');
    named(save, t('translate.save'));
    save.append(icon(doc, 'down', 14));
    save.addEventListener('mousedown', (event) => event.preventDefault());
    save.addEventListener('click', () => onSaveTranslation(save));
    const offerSave = () => {
      save.hidden = !translation.progress()?.done;
    };
    offerSave();
    translation.onProgress(offerSave);
    translation.onChange(offerSave);
    const tools = element('div', 'book-translate-tools');
    tools.append(save, controls.switcher);
    head.append(tools, controls.status);
  }
  const offer = downloadOffer(pane, 'book-offer');
  const prev = turn('prev', 'back', t('book.prevPage'), '←', () => reader.goLeft());
  const next = turn('next', 'forward', t('book.nextPage'), '→', () => reader.goRight());
  const bar = element('div', 'book-progress');
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  bar.setAttribute('aria-label', t('book.progress'));
  const where = element('span', 'book-where');
  const page = element('span', 'book-page');
  // Always there but in the first chapter: the voice can have gone on to this one a while ago.
  const before = element('button', 'book-before');
  named(before, t('book.prevEnd'));
  before.append(element('span', undefined, '←'), element('span', 'book-before-label', t('book.prevChapter')));
  before.hidden = true;
  before.addEventListener('mousedown', (event) => event.preventDefault());
  before.addEventListener('click', () => onPrevEnd());
  const upNext = element('button', 'book-next');
  upNext.hidden = true;
  upNext.addEventListener('mousedown', (event) => event.preventDefault());
  upNext.addEventListener('click', () => reader.moveSection(1));
  const meta = element('div', 'meta');
  meta.append(before, where, upNext, page);
  const foot = element('div', 'book-foot');
  foot.append(bar, meta);
  const damaged = element('div', 'book-damaged');
  damaged.hidden = true;
  damaged.append(statePage(pane, {
    glyph: 'doc',
    title: t('book.damagedTitle'),
    text: t('book.damagedText'),
    actions: [
      { label: t('book.prevChapter'), run: () => reader.moveSection(-1) },
      { label: t('book.nextChapter'), primary: true, run: () => reader.moveSection(1) },
    ],
  }));

  pane.querySelector(BOOK).before(head);
  pane.append(prev, next, foot, damaged, offer.box);

  let chapterShown = null;
  const draw = () => {
    const progress = reader.progress();
    const { chapter, chapters, label, page: at, pages, percent, parts, next: following, hasPrev, atStart, atEnd, scrolled } = progress;
    pane.classList.toggle('book-scrolled', scrolled);
    prev.disabled = atStart;
    next.disabled = atEnd;
    bar.setAttribute('aria-valuenow', String(percent));
    if (bar.childElementCount !== parts.length) bar.replaceChildren(...parts.map(() => element('span')));
    [...bar.children].forEach((part, index) => {
      part.style.setProperty('--weight', String(parts[index].weight));
      part.style.setProperty('--done', `${parts[index].done}%`);
    });
    const number = t('book.chapter', { n: chapter, total: chapters });
    where.textContent = label ? `${number} · ${label}` : number;
    page.textContent = progress.damaged
      ? t('book.unavailable')
      : [at ? t('book.page', { n: at, total: pages }) : null, `${percent}%`].filter(Boolean).join(' · ');
    before.hidden = !hasPrev || progress.damaged;
    upNext.hidden = !following || progress.damaged;
    upNext.textContent = following ? `${t('book.next')} ${following} →` : '';
    damaged.hidden = !progress.damaged;
    heading.textContent = progress.damaged && label ? `${title} · ${label}` : title;
    if (chapter !== chapterShown) {
      chapterShown = chapter;
      onChapter(chapter, chapters);
    }
  };

  reader.onProgress(draw);
  draw();
  controls?.showProgress();
  return {
    destroy() {
      [head, prev, next, foot, damaged, offer.box].forEach((part) => part.remove());
    },
    /** Asks once whether to download the models a translation needs. */
    offerDownload: offer.show,
    /** A status of the shell's own, a download for instance, in place of the progress; null gives it back. */
    showStatus(text) {
      controls?.showStatus(text);
    },
  };
}
