// SPDX-License-Identifier: GPL-3.0-or-later
import { extractBlocks } from './extract.js';

const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, dt, dd, td, th, blockquote, figcaption, figure';
const HEADING = /^h([1-6])$/;

/**
 * What the player goes through when the voice is the one of the book: in place of the sentences of the text, what each
 * clip of the recording reads.
 * @param {Element} root The page.
 * @param {import('../readers/narration.js').Clip[]} clips
 * @param {{lang: string}} options
 * @returns {import('./extract.js').SpeechBlock[]} `narrated`, so that the player adds no pause to those of the recording.
 *   A clip whose element is not on the page, or has no text, is heard and marks nothing.
 */
export function narratedBlocks(root, clips, { lang }) {
  const blocks = [];
  let around = null;
  for (const clip of clips) {
    const element = clip.id ? root.ownerDocument.getElementById(clip.id) : root;
    const said = (element ? extractBlocks(element, { sourceMode: 'skip', lang }) : [])
      .flatMap(({ sentences }) => sentences)
      .filter(({ start }) => start);
    const sentence = {
      text: said.map(({ text }) => text).join(' '),
      start: said[0]?.start ?? null,
      end: said.at(-1)?.end ?? null,
      clip,
    };
    const block = element?.closest(BLOCKS) ?? element;
    if (block && block === around) {
      blocks.at(-1).sentences.push(sentence);
      continue;
    }
    around = block;
    const heading = HEADING.exec(block?.localName ?? '');
    blocks.push({
      ...(heading ? { kind: 'heading', level: Number(heading[1]) } : { kind: 'para' }), line: null, narrated: true, sentences: [sentence],
    });
  }
  return blocks;
}
