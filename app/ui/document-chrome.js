// SPDX-License-Identifier: GPL-3.0-or-later
// Over a document that can be translated: Originale | Tradotto in the top corner of the pane. It takes no room from
// the text, so the places in the document stay where they were.
import { elementIn } from './panel-parts.js';
import { downloadOffer, translateSwitch } from './translate-switch.js';

/**
 * @param {HTMLElement} pane Holds the article of the document.
 * @param {object} translation From `app/translate/document-translation.js`.
 * @param {{onTranslate: (main: 'original'|'translated') => void}} handlers
 * @returns {{destroy: () => void, offerDownload: (offer: {text: string, onAccept: () => void}) => void,
 *   showStatus: (text: string|null) => void}} As the chrome of a book gives them.
 */
export function mountDocumentChrome(pane, translation, { onTranslate }) {
  const element = elementIn(pane);
  const bar = element('div', 'doc-translate-bar');
  const box = element('div', 'doc-translate');
  const controls = translateSwitch(element, translation, onTranslate);
  box.append(controls.status, controls.switcher);
  bar.append(box);
  const offer = downloadOffer(pane, 'doc-offer');
  pane.prepend(bar);
  pane.append(offer.box);
  controls.showProgress();
  return {
    destroy() {
      bar.remove();
      offer.box.remove();
    },
    offerDownload: offer.show,
    showStatus: controls.showStatus,
  };
}
