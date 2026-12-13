// SPDX-License-Identifier: GPL-3.0-or-later
// The voice a book brings with it: recordings, and for each section a SMIL file that says which part of them reads
// which element of the page.

const SMIL_NAMESPACE = 'http://www.w3.org/ns/SMIL';
const XML_TYPE = 'application/xml';
// The names in a book are relative to each other: a root is only there for the browser to resolve them.
const ROOT = 'https://book.invalid/';
const CLOCK = /^(?:(?:(\d+):)?(\d+):)?(\d+(?:\.\d+)?)$/;
const TIMECOUNT = /^(\d+(?:\.\d+)?)(h|min|s|ms)$/;
const SECONDS = { h: 3600, min: 60, s: 1, ms: 0.001 };
const MINUTE = 60;
const HOUR = 3600;

/** @param {string|null} text A time as SMIL writes it. @returns {number|null} In seconds; null if it says none. */
export function parseClock(text) {
  const said = (text ?? '').trim();
  const count = TIMECOUNT.exec(said);
  if (count) return Number(count[1]) * SECONDS[count[2]];
  const clock = CLOCK.exec(said);
  return clock ? Number(clock[1] ?? 0) * HOUR + Number(clock[2] ?? 0) * MINUTE + Number(clock[3]) : null;
}

/** @returns {{file: string, id: string}|null} The file a reference names, as foliate names the files of a book. */
function resolved(reference, from) {
  if (!reference) return null;
  try {
    const url = new URL(reference, ROOT + from);
    return { file: decodeURI(url.pathname.slice(1)), id: decodeURIComponent(url.hash.slice(1)) };
  } catch {
    return null;
  }
}

/**
 * @param {Document} smil
 * @param {string} href Where the file is in the book.
 * @returns {{page: string, id: string, audio: string, begin: number, end: number|null}[]} In the order they are heard.
 *   An `end` of null is the end of the recording. What has no recording is left out.
 */
export function readSmil(smil, href) {
  return [...smil.getElementsByTagNameNS(SMIL_NAMESPACE, 'par')].flatMap((pair) => {
    const child = (name) => [...pair.children].find(({ localName }) => localName === name);
    const text = resolved(child('text')?.getAttribute('src'), href);
    const audio = resolved(child('audio')?.getAttribute('src'), href);
    if (!text || !audio) return [];
    const begin = parseClock(child('audio').getAttribute('clipBegin')) ?? 0;
    const end = parseClock(child('audio').getAttribute('clipEnd'));
    if (end !== null && end <= begin) return [];
    return [{ page: text.file, id: text.id, audio: audio.file, begin, end }];
  });
}

/**
 * @typedef {{load: () => Promise<Blob>}} Recording The same object for every clip of one file.
 * @typedef {{id: string, source: Recording, begin: number, end: number|null}} Clip `id` is the element it reads.
 *
 * @param {object} book As foliate opens it.
 * @param {{parser?: {parseFromString: (text: string, type: string) => Document}}} [parts]
 * @returns {{clips: (index: number) => Promise<Clip[]>}|null} null for a book without recordings.
 */
export function createNarration(book, { parser = null } = {}) {
  if (!book.sections.some(({ mediaOverlay }) => mediaOverlay)) return null;
  const recordings = new Map();
  const recordingOf = (file) => {
    if (!recordings.has(file)) {
      recordings.set(file, {
        load: async () => {
          const blob = await book.loadBlob(file);
          if (!blob) throw new Error(`the book has no ${file}`);
          return blob;
        },
      });
    }
    return recordings.get(file);
  };
  return {
    async clips(index) {
      const { id: page, mediaOverlay } = book.sections[index] ?? {};
      const text = mediaOverlay && await book.loadText(mediaOverlay.href);
      if (!text) return [];
      const smil = (parser ?? new DOMParser()).parseFromString(text, XML_TYPE);
      return readSmil(smil, mediaOverlay.href)
        .filter((pair) => pair.page === page)
        .map(({ id, audio, begin, end }) => ({ id, source: recordingOf(audio), begin, end }));
    },
  };
}
