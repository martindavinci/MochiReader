// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * The contract every format implements, so speech, position and bookmarks do not tell the formats apart.
 *
 * @typedef {Object} Reader
 * @property {'markdown'|'epub'} kind
 * @property {string|null} lang
 * @property {() => TocEntry[]} toc
 * @property {() => number} currentToc The entry of `toc` the reader is in, or -1 before the first.
 * @property {() => Position} position Current point.
 * @property {(p: Position) => Promise<void>} goTo
 * @property {() => Promise<SpeechRoot[]>} speechRoots
 * @property {{clips: (section: number) => Promise<import('./narration.js').Clip[]>}|null} [narration] The voice a book
 *   brings with it, if it has one for the language being read.
 * @property {(cb: (p: Position) => void) => void} onMove
 * @property {(cb: (e: KeyboardEvent|MouseEvent) => void) => void} onInput Input the shell would not otherwise see.
 *   Markdown: `click` from the text and no `keydown`, because `keydown` already reaches the shell's document.
 *   EPUB: `keydown` and `click` from each section's document, because they do not leave the iframe.
 *   Both: `contextmenu`, for reading from a point in the text.
 * @property {(css: string) => void} setStyle Applies the theme and text size to the book. Markdown: no effect.
 * @property {() => Promise<boolean>} nextSpeechSection Moves to the next section to read; `false` means the end of
 *   reading. It rejects if the next section cannot be shown, which stops the reading with a message. Markdown: always
 *   `false`.
 * @property {() => Promise<boolean>} prevSpeechSection The same, backwards; `false` at the start. Markdown: always `false`.
 * @property {() => ({line: number, sentence: number}|{node: Node, offset: number, exact?: boolean}|null)} speechStart Where
 *   reading starts from here: a place in the source, or a point on the page, or nothing to say. An `exact` point is
 *   inside the sentence to start from.
 * @property {(place: {range: Range|null, line: number|null, sentence: number, follow: boolean}) => void} speakAt The voice
 *   is on this sentence: until `speechStopped` it is the position, and if `follow` the reader brings it on screen.
 * @property {() => void} speechStopped The voice has stopped. Its sentence stays the position until the reader moves away.
 * @property {(cb: () => void) => void} onHandMove The reader scrolled by hand, which is not the voice taking them along.
 * @property {(cb: () => void) => void} [onSectionShown] Another section of a book came on screen.
 * @property {() => string} excerpt Short passage at the current point.
 * @property {(delta: 1|-1) => Promise<void>} [moveBlock] To the next or previous item or paragraph, if the format has them.
 * @property {(delta: 1|-1) => Promise<void>} [moveSection] To the next or previous section, if the format has them.
 * @property {() => Promise<void>} [goToPrevEnd] To the end of the section before, if the format has sections.
 * @property {(range: Range) => import('../speech/chapters.js').ChapterPlace|null} [chapterAt] Where a place on screen is
 *   in the contents of a book; null if the book has none.
 * @property {(query: string) => AsyncGenerator<FoundMatch[]>} search Finds words in the language shown, a part of the
 *   text at a time.
 * @property {() => Promise<string>} text All the text in its own language, a block on each line: what the information
 *   of the file counts.
 * @property {() => number} searchAt The place on screen, to compare with the `at` of the matches.
 * @property {(query: string, match?: FoundMatch) => void|Promise<void>} markFound Marks the words on screen, and those of `match` more.
 * @property {(match: FoundMatch, query: string) => Promise<void>} showFound Goes to a match and marks it. A reading then
 *   starts from its sentence.
 * @property {() => void} clearFound Takes the marks of the search away.
 * @property {string} [key] What the position of a book is saved under. It comes from the book itself.
 * @property {string} [title] The title a book declares, empty if none.
 * @property {() => Promise<void>} [goLeft] To the page on the left, if the format has pages.
 * @property {() => Promise<void>} [goRight] To the page on the right, if the format has pages.
 * @property {() => Promise<void>} [next] To the next page in reading order, if the format has pages.
 * @property {(flow: 'auto'|'paginated'|'scrolled') => void} [setFlow] The view of a book.
 * @property {(share: number) => void} [setWidth] How wide the text of a book runs, as a share of its usual width.
 * @property {(positions: Position[]) => void|Promise<void>} [showBookmarks] Marks the places of the document's bookmarks
 *   beside its text, in place of the ones marked before. The marks are only to be seen.
 * @property {() => Promise<Selected|null>} selected The text selected, null if none is.
 * @property {() => void} unselect Leaves no text selected.
 * @property {(highlights: object[]) => Promise<string[]>} showHighlights Marks the passages kept for the document, in
 *   place of the ones marked before, and answers with the ids of those that are no longer in it.
 * @property {(node: Node, offset: number) => string|null} highlightAt The id of the passage marked at a point.
 * @property {() => void} [focus] Sends the keys to the text, if the shell cannot do it by focusing the pane.
 * @property {(node: Node, offset: number) => {position: Position, excerpt: string}|null} [placeAt] A place in the text as
 *   a bookmark would keep it.
 * @property {() => BookProgress} [progress] Where a book is now.
 * @property {(cb: () => void) => void} [onProgress] The book went somewhere, or the page changed.
 * @property {() => void} destroy
 */

/**
 * @typedef {Object} FoundMatch
 * @property {number} section Which part of the text, as `search` goes through them.
 * @property {number} nth Which match of that part.
 * @property {number} at Where it is: the section of a book, the source line of a document.
 * @property {{pre: string, match: string, post: string}} excerpt
 * @property {string} label The chapter or heading it is under, empty if none.
 */

/**
 * @typedef {Object} Selected
 * @property {Position|null} position Where it starts, for the state to keep; in a book, its end too. null for text that
 *   is not in the document, as a translation is not.
 * @property {string} [text] A block on each line.
 * @property {string} [label] The chapter or heading it is under, empty if none.
 */

/**
 * @typedef {Object} TocEntry
 * @property {string} label
 * @property {number} [level] How deep it is, from 1, if the format says.
 * @property {*} target
 */

/**
 * @typedef {Object} BookProgress
 * @property {number} chapter Which one, from 1.
 * @property {number} chapters
 * @property {string} label The name of the chapter, empty if the book gives none.
 * @property {number|null} page Which page of the chapter, from 1; null when the text scrolls or the pages are fixed.
 * @property {number|null} pages
 * @property {number} percent Of the whole book.
 * @property {{weight: number, done: number}[]} parts Each chapter: its share of the book, and how much of it is behind.
 * @property {string} next The name of the next chapter, when this is the last page of one and it has a name.
 * @property {boolean} hasPrev There is a chapter before this one.
 * @property {boolean} atStart
 * @property {boolean} atEnd
 * @property {boolean} scrolled
 * @property {boolean} damaged This part of the book could not be read.
 */

/**
 * @typedef {Object} SpeechRoot
 * @property {Element} root
 * @property {*} section
 */

/**
 * @typedef {{kind: 'md', line: number, sentence: number} | {kind: 'epub', cfi: string, sentence: number}} Position
 * An entry of the contents of a book goes to `{kind: 'epub', href: string}`, which is not a position to save.
 */
