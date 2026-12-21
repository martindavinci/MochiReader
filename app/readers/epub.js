// SPDX-License-Identifier: GPL-3.0-or-later
// Nothing of foliate-js loads until the first book opens: a Markdown file never pays for it.
import { debounce, SAVE_DEBOUNCE_MS, SCROLL_KEYS } from '../core/position.js';
import { createFoundMarks, findIn, rangeOf } from '../core/find.js';
import { HIGHLIGHT_RULE, yieldingDocument, yieldingStyle } from './epub-style.js';
import { drawBookmarkMark } from './bookmark-mark.js';
import { epubKey, mainTitle } from './epub-key.js';
import { createNarration } from './narration.js';
import { isUnreadablePage, keepSectionsLoading, sectionPage, sectionType } from './epub-section.js';
import { excerptOf } from './excerpt.js';
import { createHighlightMarks, isTranslated, passageOf } from './highlight-marks.js';
import { detectLang, parseLangTag } from '../speech/lang.js';
import { NOT_SEARCHED, originalPoint } from '../translate/bilingual.js';
import { createReaderTranslation } from '../translate/reader-translation.js';

export { epubKey, mainTitle };

const FOLIATE_VIEW_TAG = 'foliate-view';
// foliate tells some other formats by the name of the file, and here it is always a book.
const BOOK_FILE_NAME = 'book.epub';
const ENCRYPTION_FILE = 'META-INF/encryption.xml';
const XML_ENCRYPTION_NAMESPACE = 'http://www.w3.org/2001/04/xmlenc#';
// These only hide fonts from being copied out of the book. Anything else hides the text.
const FONT_OBFUSCATION = new Set(['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC']);
const XML_TYPE = 'application/xml';
const NOT_IN_READING_ORDER = 'no';
const FIRST_SENTENCE = 0;
const SPREAD_START = 'left';
const COLUMN_COUNT = '1';
// About 70 characters at the default size, like the text of a Markdown file.
const COLUMN_WIDTH_PX = 660;
const columnWidth = (share) => `${Math.round(COLUMN_WIDTH_PX * share)}px`;
// The paginator ignores a move while it turns a page, which takes it about 100 ms.
const BUSY_RETRY_MS = 150;
const BUSY_RETRIES = 10;
const SPACES = /\s+/g;
// A spread with one page keeps a frame next to it that never loads anything, so it has no listeners.
const EMPTY_FRAME_URL = 'about:blank';
const FIXED_LAYOUT = 'pre-paginated';
const STYLE_SHEET_TYPE = 'text/css';
const DOCUMENT_TYPES = new Set(['application/xhtml+xml', 'text/html', 'image/svg+xml']);
const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, dt, dd, figure, div, tr';
const PICTURES = 'img, svg, image';
const TEXT_NODE = 3;
// More text than an excerpt keeps (excerpt.js), so that it is never cut short by a run of spaces.
const EXCERPT_SOURCE_CHARS = 400;
// How far down a scrolled book the words found land: what is before them is there to read, and the search bar is above.
const FOUND_ROOM_SHARE = 0.25;
const VERTICAL_WRITING = /^vertical/;
const MARK_AGAIN_MS = 300;
const SECTION_START = 0;
const SECTION_END = 1;
const FILE_NAME = /^.*\/|\.[^.]*$/g;
const LINKS = 'a, area';
const XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink';
// Why foliate moved. A change of layout keeps a place, and a swipe is the one move by hand with no key to see.
const MOVED_BY_LAYOUT = 'anchor';
const MOVED_BY_SWIPE = 'snap';

const pause = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

const importFoliate = () => import('../vendor/foliate/view.js');

/**
 * @param {{language?: string|string[]}} [metadata]
 * @returns {string|null} The language of the book, the first if it names several.
 */
export function bookLang(metadata) {
  return [metadata?.language].flat()[0] ?? null;
}

/**
 * foliate does not fail on a protected book, it shows its encrypted chapters as garbage.
 * @param {string|null|undefined} encryptionXml The encryption file of the book, if it has one.
 * @param {{parseFromString: (text: string, type: string) => Document}} [parser]
 * @returns {boolean} Whether something in the book is encrypted by more than font obfuscation.
 */
export function isDrmProtected(encryptionXml, parser = new DOMParser()) {
  if (!encryptionXml) return false;
  const doc = parser.parseFromString(encryptionXml, XML_TYPE);
  const methods = [...doc.getElementsByTagNameNS(XML_ENCRYPTION_NAMESPACE, 'EncryptionMethod')];
  return methods.some((method) => !FONT_OBFUSCATION.has(method.getAttribute('Algorithm')));
}

/** An entry can hold only a picture, and foliate gives it no text. It is still a way into the book. */
const nameOfFile = (href) => (href ?? '').split('#')[0].replace(FILE_NAME, '');

/**
 * @param {{label: string|null, href: string, subitems?: object[]}[]} [toc] As foliate reads it from the book.
 * @returns {import('./reader.js').TocEntry[]}
 */
export function flattenToc(toc, level = 1) {
  return (toc ?? []).flatMap(({ label, href, subitems }) => [
    { label: label?.trim() || nameOfFile(href), level, target: { kind: 'epub', href } },
    ...flattenToc(subitems, level + 1),
  ]);
}

// With more parts than this a bar of chapters is only a row of dots: it becomes one bar.
const MOST_PROGRESS_PARTS = 40;
const FULL = 100;
// The paginator keeps an empty page at each end of a section.
const SPARE_PAGES = 2;
// Scrolled, a chapter is at its end when this little of it is left below the screen, as foliate counts it.
const END_SLACK_PX = 2;

/**
 * @param {object} view
 * @returns {import('./reader.js').BookProgress} Told from what foliate knows about the place on screen.
 */
export function bookProgress(view) {
  const { book, renderer, lastLocation: location, isFixedLayout: fixed } = view;
  const shown = shownIndex(view);
  const order = book.sections
    .map((section, index) => ({ index, size: section.size || 1, linear: section.linear }))
    .filter(({ linear }) => linear !== NOT_IN_READING_ORDER);
  const scrolled = Boolean(renderer.scrolled);
  const paged = !fixed && !scrolled;
  const pages = paged ? Math.max(renderer.pages - SPARE_PAGES, 1) : null;
  const page = paged ? Math.min(Math.max(renderer.page, 1), pages) : null;
  const seen = scrolled ? renderer.start / (renderer.viewSize || 1) : (page ?? 1) / (pages ?? 1);

  // A chapter is an entry at the top of the contents, whatever is inside it. Without contents, each section is one.
  const chapters = book.toc ?? [];
  const href = location?.tocItem?.href;
  const holds = ({ href: at, subitems }) => at === href || (subitems ?? []).some(holds);
  const listed = href ? chapters.findIndex(holds) : -1;
  const inOrder = order.findIndex(({ index }) => index === shown);
  const parts = order.length > MOST_PROGRESS_PARTS
    ? [{ weight: 1, done: Math.round((location?.fraction ?? 0) * FULL) }]
    : order.map(({ index, size }) => ({
      weight: size,
      done: index < shown ? FULL : index === shown ? Math.round(seen * FULL) : 0,
    }));

  // At the last page, or scrolled to the bottom, of a chapter: the next one is offered.
  const atChapterEnd = paged ? page === pages : scrolled && renderer.viewSize - renderer.end <= END_SLACK_PX;
  const after = atChapterEnd ? order.find(({ index }) => index > shown) : null;
  const hasPrev = !fixed && order.some(({ index }) => index < shown);
  const label = location?.tocItem?.label?.trim() ?? '';
  const nextLabel = after ? view.getProgressOf?.(after.index)?.tocItem?.label?.trim() ?? '' : '';
  return {
    chapter: (listed >= 0 ? listed : Math.max(inOrder, 0)) + 1,
    chapters: listed >= 0 ? chapters.length : order.length,
    label,
    page,
    pages,
    percent: Math.round((location?.fraction ?? 0) * FULL),
    parts,
    next: nextLabel === label ? '' : nextLabel,
    hasPrev,
    atStart: Boolean(renderer.atStart),
    atEnd: Boolean(renderer.atEnd),
    scrolled,
    damaged: false,
  };
}

const hasOwnText = (element) => [...element.childNodes]
  .some((node) => node.nodeType === TEXT_NODE && node.textContent.trim());

/**
 * @param {Element} body The body of a section.
 * @returns {Element[]} The places to stop at, in order: the innermost blocks, and an outer one for its own text.
 */
export function readingBlocks(body) {
  return [...body.querySelectorAll(BLOCKS)].filter((element) => {
    if (element.getClientRects?.().length === 0) return false;
    if (element.querySelector(BLOCKS)) return hasOwnText(element);
    return Boolean(element.textContent.trim() || element.querySelector(PICTURES));
  });
}

/**
 * @param {Element[]} blocks
 * @param {Range} shown
 * @param {1|-1} delta
 * @returns {Element|null} The first block that starts after `shown`, or the last that ends before it.
 */
export function blockFrom(blocks, shown, delta) {
  const found = delta > 0
    ? blocks.find((block) => shown.comparePoint(block, 0) > 0)
    : blocks.findLast((block) => shown.comparePoint(block, block.childNodes.length) < 0);
  return found ?? null;
}

/** A page can hold many blocks and shows them all, so only what is past the page is a move. Scrolling, the top decides. */
function shownPart({ renderer, lastLocation }) {
  const range = lastLocation?.range;
  if (!range || !renderer.scrolled) return range ?? null;
  const top = range.cloneRange();
  top.collapse(true);
  return top;
}

function neighbourSection(view, index, delta) {
  const { sections } = view.book;
  for (let at = index + delta; at >= 0 && at < sections.length; at += delta) {
    if (sections[at].linear !== NOT_IN_READING_ORDER) {
      return view.renderer.goTo({ index: at, anchor: delta > 0 ? SECTION_START : SECTION_END });
    }
  }
  return undefined;
}

const spreadOfSection = ({ renderer, book }) => renderer.getSpreadOf(book.sections[renderer.index]).index;

async function nextSpread(view) {
  const spread = spreadOfSection(view);
  await view.renderer.goToSpread(spread + 1, SPREAD_START);
  return spreadOfSection(view) !== spread;
}

const shownIndex = ({ renderer }) => renderer.getContents()[0]?.index;

/**
 * Moves on to the next section to read aloud.
 * @param {object} view The foliate view.
 * @param {(ms: number) => Promise<void>} [wait]
 * @returns {Promise<boolean>} `false` at the end of the reading order.
 * @throws {Error} If no section can be shown, because reading can neither go on nor say it has finished.
 */
export async function nextSpeechSection(view, wait = pause) {
  if (view.isFixedLayout) return nextSpread(view);
  const current = shownIndex(view);
  if (current === undefined) throw new Error('no section on screen');
  const hasNext = view.book.sections.some((section, index) => index > current && section.linear !== NOT_IN_READING_ORDER);
  if (!hasNext) return false;
  for (let left = BUSY_RETRIES; left > 0; left -= 1) {
    await view.renderer.nextSection();
    const shown = shownIndex(view);
    if (shown === undefined) throw new Error('the next section could not be shown');
    if (shown !== current) return true;
    await wait(BUSY_RETRY_MS);
  }
  throw new Error('the next section did not come');
}

/**
 * Moves back to the section before, to read it aloud.
 * @param {object} view The foliate view.
 * @returns {Promise<boolean>} `false` at the start of the reading order.
 * @throws {Error} If no section can be shown.
 */
export async function prevSpeechSection(view) {
  if (view.isFixedLayout) {
    const spread = spreadOfSection(view);
    await view.renderer.goToSpread(spread - 1, SPREAD_START);
    return spreadOfSection(view) !== spread;
  }
  const current = shownIndex(view);
  if (current === undefined) throw new Error('no section on screen');
  const index = view.book.sections.findLastIndex((section, at) => at < current && section.linear !== NOT_IN_READING_ORDER);
  if (index < 0) return false;
  await view.renderer.goTo({ index });
  if (shownIndex(view) === undefined) throw new Error('the section before could not be shown');
  return true;
}

function closeView(view) {
  try {
    view.close();
  } catch (error) {
    // A view that never showed a page has nothing to close, and fails on it.
    console.warn(error);
  }
  view.book?.destroy?.();
  view.remove();
}

/**
 * foliate only follows `a[href]`, and it does so first. Any other link, in SVG or in an image map, would be followed
 * by the browser, in the frame of the section: the page would be gone, and the keys with it.
 */
function followOtherLinks(view, doc, index, openExternal) {
  doc.addEventListener('click', (event) => {
    if (event.defaultPrevented) return;
    const link = event.target.closest?.(LINKS);
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute('href') ?? link.getAttributeNS(XLINK_NAMESPACE, 'href');
    if (!href) return;
    const { book } = view;
    const target = book.sections[index]?.resolveHref?.(href) ?? href;
    if (book.isExternal?.(target)) openExternal(href, link);
    else view.goTo(target);
  });
}

/**
 * @param {(doc: Document) => void} watchFrame Gets the document of each section, which the drags over it reach alone.
 * @returns {(callback: (event: Event) => void) => void} What the reader offers as `onInput`.
 */
function watchSections(view, openExternal, handCallbacks, watchFrame = () => {}) {
  const callbacks = [];
  const pass = (event) => callbacks.forEach((callback) => callback(event));
  // A book on pages has nothing to scroll: its pages only turn with the keys of the app.
  const handMoved = () => {
    if (view.renderer.scrolled) handCallbacks.forEach((callback) => callback());
  };
  // Out here means on the scrollbar: everything else is inside the frame.
  view.addEventListener('pointerdown', handMoved);
  view.addEventListener('load', ({ detail: { doc, index } }) => {
    followOtherLinks(view, doc, index, openExternal);
    watchFrame(doc);
    // None of these leaves the frame of the section, and a new section is a new frame.
    doc.addEventListener('keydown', pass);
    doc.addEventListener('click', pass);
    doc.addEventListener('contextmenu', pass);
    doc.addEventListener('wheel', handMoved, { passive: true });
    doc.addEventListener('keydown', ({ key }) => {
      if (SCROLL_KEYS.has(key)) handMoved();
    });
    if (!view.isFixedLayout || !doc.head) return;
    // A fixed layout takes no style from the renderer, and keeps its own colours and sizes.
    const style = doc.createElement('style');
    style.textContent = HIGHLIGHT_RULE;
    doc.head.append(style);
  });
  return (callback) => callbacks.push(callback);
}

/**
 * The contract of `reader.js` over a foliate view that already shows a page.
 * @param {object} view
 * @param {{key?: string, title?: string, onInput?: (callback: (event: Event) => void) => void,
 *   place?: {cfi: string, sentence?: number}|null, handCallbacks?: (() => void)[]}} info `place` is where the page on
 *   screen was asked for, which can be anywhere inside it.
 * @returns {import('./reader.js').Reader}
 */
/** The text of a section from a point on, as far as an excerpt needs it. */
function textFrom(node, offset) {
  const body = node.ownerDocument?.body;
  let at = node.nodeType === TEXT_NODE ? node : node.childNodes[offset] ?? node;
  let text = node.nodeType === TEXT_NODE ? node.data.slice(offset) : at === node ? '' : at.textContent;
  while (text.length < EXCERPT_SOURCE_CHARS && at && at !== body) {
    while (at && at !== body && !at.nextSibling) at = at.parentNode;
    if (!at || at === body) break;
    at = at.nextSibling;
    text += at.textContent;
  }
  return text;
}

/**
 * A section as the frame shows it, whether or not it is on screen: what the translation works from.
 * @param {{sections: {createDocument: () => Promise<Document>}[]}} book
 */
async function sectionSource(book, index, { parser = new DOMParser(), serializer = new XMLSerializer(), fixed = false } = {}) {
  const doc = await book.sections[index].createDocument();
  const type = doc.contentType || 'application/xhtml+xml';
  const page = await sectionPage(serializer.serializeToString(doc), type, { fixed, parser, serializer });
  return parser.parseFromString(page, sectionType(type, fixed));
}

/**
 * @param {object} view
 * @param {{key: string, title: string, onInput?: Function, place?: object|null, handCallbacks?: Function[],
 *   parser?: DOMParser,
 *   translation?: {invoke: Function, target: string, layout: string, pendingText: string, makeEngine: Function,
 *   parser?: DOMParser, serializer?: XMLSerializer}|null}} options With `translation`, the book can be translated.
 */
export function makeReader(view, { key, title, onInput = () => {}, place = null, handCallbacks = [], translation: translating = null, parser = null }) {
  const narration = createNarration(view.book, { parser });
  const moveCallbacks = [];
  const sectionCallbacks = [];
  // A page only says where it starts, and a place inside it holds for as long as it stays on screen.
  const held = (at) => (at?.cfi
    ? {
      cfi: at.cfi, sentence: at.sentence ?? FIRST_SENTENCE, point: at.point ?? null, page: view.lastLocation?.cfi, section: shownIndex(view),
    }
    : null);
  let holding = held(place);
  // The sentence the voice is on. While it reads this is the position, wherever the reader has scrolled to.
  let spoken = null;

  const placeHeld = () => spoken ?? (holding?.page === view.lastLocation?.cfi ? holding : null);

  const position = () => {
    const at = placeHeld();
    return { kind: 'epub', cfi: at?.cfi ?? view.lastLocation.cfi, sentence: at?.sentence ?? FIRST_SENTENCE };
  };

  const onRelocate = ({ detail }) => {
    if (holding && detail?.reason === MOVED_BY_LAYOUT && detail.index === holding.section) holding.page = view.lastLocation?.cfi;
    else if (holding?.page !== view.lastLocation?.cfi) holding = null;
    if (detail?.reason === MOVED_BY_SWIPE) handCallbacks.forEach((callback) => callback());
  };
  view.renderer.addEventListener('relocate', onRelocate);
  const onSectionLoad = () => sectionCallbacks.forEach((callback) => callback());
  view.addEventListener('load', onSectionLoad);

  /** Whether the page on screen shows the start of `range`. A page of another document does not. */
  const onPage = ({ startContainer, startOffset }) => {
    const shown = view.lastLocation?.range;
    if (shown?.startContainer?.ownerDocument !== startContainer.ownerDocument) return false;
    return shown.comparePoint(startContainer, startOffset) === 0;
  };

  const placeOf = (range) => {
    if (view.isFixedLayout) return view.lastLocation.cfi;
    const shown = view.renderer.getContents().find(({ doc }) => doc === range.startContainer.ownerDocument);
    return view.getCFI(shown?.index ?? shownIndex(view), range);
  };

  const pointOf = ({ cfi }) => {
    try {
      const doc = view.renderer.getContents()[0]?.doc;
      const range = view.resolveCFI(cfi).anchor(doc);
      return { node: range.startContainer, offset: range.startOffset };
    } catch (error) {
      console.warn(error);
      return null;
    }
  };

  const progressCallbacks = [];
  const notifyProgress = () => progressCallbacks.forEach((callback) => callback());
  view.addEventListener('relocate', notifyProgress);

  const notifyMove = debounce(() => {
    const at = position();
    moveCallbacks.forEach((callback) => callback(at));
  }, SAVE_DEBOUNCE_MS);
  view.addEventListener('relocate', notifyMove);

  // The places of the bookmarks, marked beside the text. foliate keeps the marks of a section only while it is loaded,
  // and asks again how to draw them when it is laid out anew.
  let marks = new Set();
  const markSection = () => marks.forEach((value) => view.addAnnotation({ value }).catch(() => {}));
  const drawMark = ({ detail: { draw, annotation, range } }) => {
    if (marks.has(annotation.value)) draw(() => drawBookmarkMark(range, view.ownerDocument));
  };
  view.addEventListener('create-overlay', markSection);
  view.addEventListener('draw-annotation', drawMark);
  const showBookmarks = (positions) => {
    const next = new Set(positions.map(({ cfi }) => cfi).filter(Boolean));
    marks.forEach((value) => {
      if (!next.has(value)) view.deleteAnnotation({ value }).catch(() => {});
    });
    const added = [...next].filter((value) => !marks.has(value));
    marks = next;
    added.forEach((value) => view.addAnnotation({ value }).catch(() => {}));
  };

  // The text at the place held, which a bookmark goes to: the page around it can start well before it.
  const heldText = () => {
    const at = placeHeld();
    if (!at?.cfi) return null;
    try {
      const { index, anchor } = view.resolveCFI(at.cfi);
      const shown = view.renderer.getContents().find((content) => content.index === index && content.doc);
      const range = shown && anchor(shown.doc);
      return (range && textFrom(range.startContainer, range.startOffset).trim()) || null;
    } catch {
      // A place that no longer resolves says nothing: the page speaks for it.
      return null;
    }
  };

  const shownDocs = () => view.renderer.getContents().filter(({ doc }) => doc?.body && doc.URL !== EMPTY_FRAME_URL);

  // A book that does not say its language (a PDF read as a book) is in the language of its text.
  const sourceLang = () => {
    const said = bookLang(view.book.metadata);
    if (parseLangTag(said).language) return said;
    return detectLang(shownDocs().map(({ doc }) => doc.body.textContent).join('\n'));
  };
  const translation = translating && createReaderTranslation({
    key,
    sourceLang: sourceLang(),
    target: translating.target,
    layout: translating.layout,
    fixedLayout: Boolean(view.isFixedLayout),
    sections: view.book.sections.length,
    shown: () => shownDocs().map(({ doc, index }) => ({ doc, index: index ?? view.renderer.index })),
    sourceOf: (index) => sectionSource(view.book, index, translating),
    partOf: async (index) => {
      const section = view.book.sections[index];
      return { id: section.id, inOrder: section.linear !== NOT_IN_READING_ORDER, doc: await section.createDocument() };
    },
    invoke: translating.invoke,
    makeEngine: translating.makeEngine,
    pendingText: translating.pendingText,
  });
  const onTranslatedLoad = ({ detail: { doc, index } }) => {
    translation.sectionLoaded(doc, index).catch(() => {});
  };
  /** A place in a translation is nowhere in the book: each end is kept at the start of its block. */
  const inBook = (range) => {
    const start = originalPoint(range.startContainer, range.startOffset);
    const end = originalPoint(range.endContainer ?? range.startContainer, range.endOffset ?? range.startOffset);
    if (start.node === range.startContainer && end.node === (range.endContainer ?? range.startContainer)) return range;
    const moved = range.startContainer.ownerDocument.createRange();
    moved.setStart(start.node, start.offset);
    moved.setEnd(end.node, end.offset);
    return moved;
  };
  if (translation?.available) {
    view.addEventListener('load', onTranslatedLoad);
    // foliate names the places it is shown (the page on screen, a selection) by the ranges of the page as it is.
    if (typeof view.getCFI === 'function') {
      const bookCFI = view.getCFI.bind(view);
      view.getCFI = (index, range) => bookCFI(index, range && inBook(range));
    }
  }

  /** Once the book goes to another section, the sentence of the voice and the place held are nowhere on the page. */
  const leavePlace = () => {
    spoken = null;
    holding = null;
  };

  // The words looked for, as long as they are: each section that comes on screen has them marked.
  const foundMarks = createFoundMarks();
  let finding = null;
  let foundNow = null;
  // The pages of a fixed layout do not say which section they are: they say it once, as they load.
  const loadedAs = new WeakMap();
  const sectionOf = ({ doc, index }) => index ?? loadedAs.get(doc) ?? view.renderer.index;
  const foundIn = (root) => findIn(root, finding, { skip: NOT_SEARCHED[translation?.side() ?? 'original'] });

  /** @returns {Range|null} The place of the match gone to, if it is on the page. */
  const markFound = () => {
    let now = null;
    foundMarks.show(shownDocs().map(({ doc, index }) => {
      const ranges = foundIn(doc.body).map(rangeOf);
      const section = sectionOf({ doc, index });
      const here = (foundNow && section === foundNow.section && ranges[foundNow.nth]) || null;
      now ??= here;
      return { window: doc.defaultView, ranges, now: here };
    }));
    return now;
  };
  const markSectionFound = async () => {
    await translation?.shownReady();
    if (finding) markFound();
  };
  const onFoundSection = ({ detail }) => {
    if (detail?.doc) loadedAs.set(detail.doc, detail.index);
    if (finding) markSectionFound().catch((error) => console.warn(error));
  };
  view.addEventListener('load', onFoundSection);

  // The passages the reader marked, in each section that comes on screen.
  const highlightMarks = createHighlightMarks();
  let highlights = [];
  const placedIn = (page) => highlights.flatMap(({ id, color, note, position: { cfi } }) => {
    try {
      const { index, anchor } = view.resolveCFI(cfi);
      const range = index === sectionOf(page) ? anchor(page.doc) : null;
      return range && !range.collapsed ? [{ id, color, noted: Boolean(note), range }] : [];
    } catch (error) {
      // A place this file of the book does not have.
      console.warn(error);
      return [];
    }
  });
  const markHighlights = async () => {
    if (highlights.length > 0) await translation?.shownReady();
    highlightMarks.show(shownDocs().map((page) => ({ window: page.doc.defaultView, marks: placedIn(page) })));
  };
  const onMarkedSection = () => {
    if (highlights.length > 0) markHighlights().catch((error) => console.warn(error));
  };
  view.addEventListener('load', onMarkedSection);
  // A translation goes into the blocks, and the marks of their text do not go with it.
  const markAgain = debounce(onMarkedSection, MARK_AGAIN_MS);
  translation?.onChange(markAgain);
  translation?.onProgress(markAgain);

  const selected = async () => {
    for (const page of shownDocs()) {
      const selection = page.doc.getSelection?.();
      if (!selection?.rangeCount || selection.isCollapsed) continue;
      const range = selection.getRangeAt(0);
      if (isTranslated(range)) return { position: null };
      const text = passageOf(range);
      if (!text) continue;
      const index = sectionOf(page);
      return {
        position: { kind: 'epub', cfi: view.getCFI(index, range), sentence: FIRST_SENTENCE },
        text,
        label: view.getProgressOf?.(index, range)?.tocItem?.label?.trim() ?? '',
      };
    }
    return null;
  };

  const searchSection = async (index, query) => {
    const doc = await sectionSource(view.book, index, { ...translating, fixed: Boolean(view.isFixedLayout) });
    const side = translation?.side() ?? 'original';
    if (side !== 'original') await translation.translateCopy(doc, index);
    if (!doc.body) return [];
    return findIn(doc.body, query, { skip: NOT_SEARCHED[side] }).map((found, nth) => ({
      section: index,
      at: index,
      nth,
      excerpt: found.excerpt,
      label: view.getProgressOf?.(index, rangeOf(found))?.tocItem?.label?.trim() ?? '',
    }));
  };

  /** All the text of the book in its own language, a block on each line. A damaged section has none. */
  const text = async () => {
    const { blockLines } = await import('../core/html-text.js');
    const skip = (element) => element.matches(NOT_SEARCHED.original);
    const parts = [];
    for (const [index, section] of view.book.sections.entries()) {
      if (section.linear === NOT_IN_READING_ORDER) continue;
      try {
        const doc = await sectionSource(view.book, index, { ...translating, fixed: Boolean(view.isFixedLayout) });
        if (doc.body) parts.push(blockLines(doc.body, { skip }));
      } catch (error) {
        console.warn(error);
      }
    }
    return parts.join('\n');
  };

  async function* search(query) {
    const { sections } = view.book;
    for (let index = 0; index < sections.length; index += 1) {
      if (sections[index].linear === NOT_IN_READING_ORDER) continue;
      // A damaged section, or a picture in the reading order, has nothing to find: the search goes on past it.
      yield await searchSection(index, query).catch((error) => {
        console.warn(error);
        return [];
      });
    }
  }

  const bringFound = async (range) => {
    const { renderer } = view;
    const page = range.startContainer.ownerDocument;
    if (!renderer.scrolled || VERTICAL_WRITING.test(page.defaultView.getComputedStyle(page.body).writingMode)) {
      await renderer.scrollToAnchor(range);
      return;
    }
    const room = (renderer.end - renderer.start) * FOUND_ROOM_SHARE;
    await renderer.scrollToAnchor(Math.max(range.getBoundingClientRect().top - room, 0) / renderer.viewSize);
  };

  const showFound = async (match, query) => {
    finding = query;
    foundNow = match;
    leavePlace();
    const rangeIn = (doc) => {
      const found = foundIn(doc.body)[match.nth];
      return found ? rangeOf(found) : SECTION_START;
    };
    const isElsewhere = () => view.isFixedLayout || shownIndex(view) !== match.section;
    const moved = isElsewhere();
    if (moved) await view.renderer.goTo({ index: match.section, anchor: rangeIn });
    for (let left = BUSY_RETRIES; left > 0 && !view.isFixedLayout && isElsewhere(); left -= 1) {
      await pause(BUSY_RETRY_MS);
      await view.renderer.goTo({ index: match.section, anchor: rangeIn });
    }
    await translation?.shownReady();
    // Another search, or its end, may have come meanwhile.
    if (foundNow !== match) return;
    const range = markFound();
    if (!range) return;
    if (!view.isFixedLayout && (moved || !onPage(range))) await bringFound(range);
    const point = { node: range.startContainer, offset: range.startOffset };
    holding = held({ cfi: placeOf(inBook(range)), point });
  };

  const moveSection = (delta) => {
    const { renderer } = view;
    leavePlace();
    if (view.isFixedLayout) return renderer.goToSpread(spreadOfSection(view) + delta, SPREAD_START);
    return delta > 0 ? renderer.nextSection() : renderer.prevSection();
  };

  const goToPrevEnd = async () => {
    const index = shownIndex(view);
    if (index === undefined) return;
    leavePlace();
    await neighbourSection(view, index, -1);
  };

  const chapterAt = (range) => {
    const toc = view.book.toc ?? [];
    // With no contents each section is a chapter, but not each page of a fixed layout.
    if (toc.length === 0 && !view.isFixedLayout) return null;
    const shown = shownDocs().find(({ doc }) => doc === range.startContainer.ownerDocument);
    const entry = view.getProgressOf?.(shown?.index ?? view.renderer.index, range)?.tocItem ?? null;
    const holds = (item) => item === entry || (item.subitems ?? []).some(holds);
    return { entry, top: (entry && toc.find(holds)) ?? null };
  };

  const moveBlock = async (delta) => {
    // Every block of a fixed page is on screen already.
    if (view.isFixedLayout) return moveSection(delta);
    const [shown] = shownDocs();
    const part = shownPart(view);
    const block = shown && part ? blockFrom(readingBlocks(shown.doc.body), part, delta) : null;
    if (block) return view.renderer.goTo({ index: shown.index, anchor: () => block });
    const index = shownIndex(view);
    return index === undefined ? undefined : neighbourSection(view, index, delta);
  };

  return {
    kind: 'epub',
    key,
    title,
    /** The language the voice reads: the translation's when it is the main one. */
    get lang() {
      return translation?.lang() ?? bookLang(view.book.metadata);
    },
    /** null when the app cannot translate here; else see app/translate/reader-translation.js. */
    translation: translation?.available ? translation : null,
    /** Resolves when the voice can read what is on screen in the main language. */
    speechReady: async () => translation?.speechReady(),
    toc: () => flattenToc(view.book.toc),
    currentToc: () => flattenToc(view.book.toc).findIndex(({ target }) => target.href === view.lastLocation?.tocItem?.href),
    progress: () => ({ ...bookProgress(view), damaged: shownDocs().some(({ doc }) => isUnreadablePage(doc)) }),
    onProgress: (callback) => progressCallbacks.push(callback),
    placeAt: (node, offset) => {
      const range = node.ownerDocument.createRange();
      range.setStart(node, offset);
      range.collapse(true);
      return { position: { kind: 'epub', cfi: placeOf(inBook(range)), sentence: FIRST_SENTENCE }, excerpt: excerptOf((node.parentElement ?? node).textContent.replace(SPACES, ' ')) };
    },
    position,
    goTo: async ({ cfi, href, sentence }) => {
      leavePlace();
      await view.goTo(cfi ?? href);
      holding = held({ cfi, sentence });
    },
    /** The recordings of the book are in its language: there are none while its translation is the one read. */
    get narration() {
      return translation?.lang() ? null : narration;
    },
    speechRoots: async () => shownDocs().map(({ doc, index }) => ({
      root: doc.body,
      section: sectionOf({ doc, index }),
    })),
    onMove: (callback) => moveCallbacks.push(callback),
    onInput,
    setStyle: (css) => view.renderer.setStyles?.(css),
    /** @param {number} share Of the usual width of the text. */
    setWidth: (share) => view.renderer.setAttribute('max-inline-size', columnWidth(share)),
    nextSpeechSection: () => nextSpeechSection(view),
    prevSpeechSection: () => prevSpeechSection(view),
    speechStart: () => {
      const at = placeHeld();
      // Words found are inside a sentence, and the voice starts from that one.
      if (at?.point?.node.isConnected) return { ...at.point, exact: true };
      const point = at && pointOf(at);
      if (point) return point;
      const page = view.lastLocation?.range;
      return page ? { node: page.startContainer, offset: page.startOffset } : null;
    },
    speakAt: ({ range, sentence, follow }) => {
      // Text the app added is nowhere in the book, so the place stays on the sentence before it.
      if (!range) return;
      spoken = { cfi: placeOf(inBook(range)), sentence };
      if (follow && !view.isFixedLayout && !onPage(range)) view.renderer.scrollToAnchor(range);
    },
    speechStopped: () => {
      if (spoken) holding = held(spoken);
      spoken = null;
    },
    onHandMove: (callback) => handCallbacks.push(callback),
    onSectionShown: (callback) => sectionCallbacks.push(callback),
    excerpt: () => {
      const text = heldText() ?? view.lastLocation?.range?.toString() ?? shownDocs()[0]?.doc.body.textContent ?? '';
      return excerptOf(text.replace(SPACES, ' '));
    },
    moveBlock,
    moveSection,
    goToPrevEnd,
    chapterAt,
    selected,
    unselect: () => shownDocs().forEach(({ doc }) => doc.getSelection?.()?.removeAllRanges()),
    showHighlights: async (list) => {
      highlights = list;
      await markHighlights();
      return [];
    },
    highlightAt: highlightMarks.at,
    search,
    text,
    searchAt: () => shownIndex(view) ?? view.renderer.index ?? 0,
    markFound: (query, match = null) => {
      finding = query;
      foundNow = match;
      markFound();
    },
    showFound,
    clearFound: () => {
      finding = null;
      foundNow = null;
      foundMarks.clear();
    },
    goLeft: () => view.goLeft(),
    goRight: () => view.goRight(),
    next: () => view.next(),
    showBookmarks,
    setFlow: (choice) => view.renderer.setAttribute('flow', flowFor(choice, view.book?.toc)),
    /** The keys only reach the book from inside its frame, and only there can they scroll it. */
    focus: () => shownDocs()[0]?.doc.defaultView?.focus(),
    // Not in the contract: only the report of the tabs asks, to tell a page on screen from a book that says it opened.
    pageOnScreen: () => shownDocs().some(({ doc }) => doc.body.getClientRects().length > 0),
    // Not in the contract: a new file of the book is only worth showing if it has this place to show.
    unreadablePage: () => shownDocs().some(({ doc }) => isUnreadablePage(doc)),
    destroy: () => {
      notifyMove.cancel();
      view.removeEventListener('relocate', notifyMove);
      view.removeEventListener('relocate', notifyProgress);
      view.renderer.removeEventListener('relocate', onRelocate);
      view.removeEventListener('load', onSectionLoad);
      view.removeEventListener('create-overlay', markSection);
      view.removeEventListener('draw-annotation', drawMark);
      view.removeEventListener('load', onTranslatedLoad);
      view.removeEventListener('load', onFoundSection);
      view.removeEventListener('load', onMarkedSection);
      markAgain.cancel();
      translation?.close();
      closeView(view);
    },
  };
}

/**
 * Only a section gets a frame, since the frames a book names are taken out of its sections. The one file it costs: an
 * SVG that is both a page in the reading order and a picture inside another page does not show as that picture.
 */
function prepareSections(book, { parser, serializer }) {
  const fixed = book.rendition?.layout === FIXED_LAYOUT;
  const names = new Set(book.sections.map(({ id }) => id));
  book.transformTarget?.addEventListener('data', ({ detail }) => {
    if (!names.has(detail.name)) return;
    const { data, type } = detail;
    detail.type = sectionType(type, fixed);
    detail.data = Promise.resolve(data).then((file) => sectionPage(file, type, {
      fixed,
      parser: parser ?? new DOMParser(),
      serializer: serializer ?? new XMLSerializer(),
    }));
  });
}

/** Styles are rewritten on the way into the frame. The pages of a fixed layout are drawn with the sizes they have. */
function letStylesYield(book) {
  if (book.rendition?.layout === FIXED_LAYOUT) return;
  book.transformTarget?.addEventListener('data', ({ detail }) => {
    const rewrite = detail.type === STYLE_SHEET_TYPE ? yieldingStyle : DOCUMENT_TYPES.has(detail.type) && yieldingDocument;
    if (rewrite) detail.data = Promise.resolve(detail.data).then(rewrite);
  });
}

async function readFile(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`the book did not arrive: ${response.status}`);
  return new File([await response.blob()], BOOK_FILE_NAME);
}

/** @returns {Promise<boolean>} Whether the book opened at `cfi`, and not at any other page. */
async function showFirstPage(view, cfi) {
  try {
    await view.init({ lastLocation: cfi });
  } catch (error) {
    // The saved place may no longer exist in this file. Any page beats no book.
    console.warn(error);
  }
  const landed = Boolean(view.lastLocation);
  if (!landed) await view.goTo(view.book.sections.findIndex((section) => section.linear !== NOT_IN_READING_ORDER));
  if (!view.lastLocation) throw new Error('the book has no page to show');
  return landed;
}

/**
 * The view a book is shown in. `auto` turns the pages of a book that has a table of contents, and scrolls one that
 * has none (a PDF with no outline, say): with nothing to jump to, it reads as one long page.
 * @param {'auto'|'paginated'|'scrolled'} choice
 * @param {object[]|undefined} toc
 * @returns {'paginated'|'scrolled'}
 */
export function flowFor(choice, toc) {
  if (choice !== 'auto') return choice;
  return toc?.length ? 'paginated' : 'scrolled';
}

/**
 * Every failure comes out of this one call, and a book that fails leaves nothing behind in `host`.
 * @param {string} url Where the file is.
 * @param {HTMLElement} host Takes the book in place of what it holds, once the book has a page to show.
 * @param {{flow: 'auto'|'paginated'|'scrolled', style: string, hash: () => Promise<string>,
 *   savedPosition: (key: string) => Promise<import('./reader.js').Position|null>, openExternal: (url: string, link?: Element) => void,
 *   unreadableSection: string, width?: number, parser?: object, serializer?: object}} opts `width` is a share of the
 *   usual width of the text.
 * @param {() => Promise<{makeBook: (file: File) => Promise<object>}>} [loadFoliate]
 * @returns {Promise<import('./reader.js').Reader>}
 */
export async function openEpub(url, host, opts, loadFoliate = importFoliate) {
  const { makeBook } = await loadFoliate();
  const view = host.ownerDocument.createElement(FOLIATE_VIEW_TAG);
  try {
    const book = await makeBook(await readFile(url));
    if (isDrmProtected(await book.loadText(ENCRYPTION_FILE), opts.parser)) throw new Error('the book has DRM');
    keepSectionsLoading(book.sections, opts.unreadableSection);
    prepareSections(book, opts);
    letStylesYield(book);
    const handCallbacks = [];
    const onInput = watchSections(view, opts.openExternal, handCallbacks, opts.watchFrame);
    view.addEventListener('external-link', (event) => {
      event.preventDefault();
      opts.openExternal(event.detail.href_, event.detail.a);
    });
    await view.open(book);
    view.renderer.setAttribute('flow', flowFor(opts.flow, book.toc));
    view.renderer.setAttribute('max-column-count', COLUMN_COUNT);
    view.renderer.setAttribute('max-inline-size', columnWidth(opts.width ?? 1));
    view.renderer.setStyles?.(opts.style);
    const key = await epubKey(book.metadata, opts.hash, book.sections.length);
    const saved = await opts.savedPosition(key);
    host.replaceChildren(view);
    const landed = await showFirstPage(view, saved?.cfi);
    return makeReader(view, {
      key,
      title: mainTitle(book.metadata?.title),
      onInput,
      handCallbacks,
      place: landed ? saved : null,
      parser: opts.parser,
      translation: opts.translation ? { ...opts.translation, parser: opts.parser, serializer: opts.serializer } : null,
    });
  } catch (error) {
    closeView(view);
    throw error;
  }
}
