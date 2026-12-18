// SPDX-License-Identifier: GPL-3.0-or-later
// The real player, extraction and highlight, with a fake engine and a reader that only says what it was told.
import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { getLang, setLang } from '../app/core/i18n.js';
import en from '../app/lang/en.js';
import { HIGHLIGHT_NAME, WORD_HIGHLIGHT_NAME } from '../app/speech/highlight.js';
import { caretAt } from '../app/core/caret.js';
import { createSession } from '../app/speech/session.js';
import { RATE_LEVELS } from '../app/speech/player.js';
import { withHighlights } from './speech-fakes.js';

const ELSA = { id: 'elsa', name: 'Elsa', lang: 'it-IT' };
const COSIMO = { id: 'cosimo', name: 'Cosimo', lang: 'it-IT' };
const ZIRA = { id: 'zira', name: 'Zira', lang: 'en-US' };
const TWO = '<p data-sourcepos="1:1-1:9">Uno è qui. Due è qui.</p><p data-sourcepos="3:1-3:9">Tre è qui.</p>';
const ITALIAN_TEXT = '<p data-sourcepos="1:1-1:9">Questa è una frase della nota che si legge con la voce.</p>';

const flush = async () => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

function fakeEngine(voices = [ELSA, COSIMO, ZIRA]) {
  let pending = null;
  return {
    calls: [],
    stops: 0,
    voices: async () => voices,
    speak(text, options) {
      this.calls.push({ text, ...options });
      return new Promise((resolve) => {
        pending = resolve;
      });
    },
    stop() {
      this.stops += 1;
      pending?.('stopped');
      pending = null;
    },
    finish(outcome = 'end') {
      const settle = pending;
      pending = null;
      settle(outcome);
    },
    get said() {
      return this.calls.map(({ text }) => text);
    },
  };
}

/** A tab with a document. `html` is one section, or the sections of a book in turn. */
function fakeTab(html, { lang = 'it', name = 'a.md', start = { line: 1, sentence: 0 } } = {}) {
  const sections = [html].flat().map((part) => {
    const { document } = parseHTML(`<!doctype html><html><body>${part}</body></html>`);
    withHighlights(document);
    return document;
  });
  let at = 0;
  const callbacks = { hand: [], section: [] };
  const reader = {
    lang,
    spoken: [],
    stopped: 0,
    start,
    speechRoots: async () => [{ root: sections[at].body, section: at }],
    speechStart: () => reader.start,
    speakAt: (place) => reader.spoken.push(place),
    speechStopped: () => {
      reader.stopped += 1;
    },
    onHandMove: (callback) => callbacks.hand.push(callback),
    nextSpeechSection: async () => {
      if (reader.nextFails) throw new Error('no section');
      if (at + 1 >= sections.length) return false;
      at += 1;
      return true;
    },
    prevSpeechSection: async () => {
      if (at === 0) return false;
      at -= 1;
      return true;
    },
  };
  return {
    entry: { reader, path: `C:/x/${name}`, name },
    reader,
    document: () => sections[at],
    sections,
    goToSection: (index) => {
      at = index;
    },
    handMoves: () => callbacks.hand.forEach((callback) => callback()),
  };
}

const sessions = [];
afterEach(() => {
  sessions.splice(0).forEach((session) => session.stop());
  setLang('en');
});

function setup({
  voices, state = {}, sourceMode = 'skip', inFront = () => true, engine: given, wordsOn, stopsAtChapter, everywhere, followsParagraph, now,
} = {}) {
  const engine = given ?? fakeEngine(voices);
  const kept = { voices: {}, options: {}, ...state };
  kept.voices = { ...kept.voices };
  const saved = [];
  const messages = [];
  const helps = [];
  const commands = [];
  const bar = {
    view: null,
    hidden: 0,
    show(view) {
      this.view = view;
    },
    hide() {
      this.view = null;
      this.hidden += 1;
    },
  };
  let barHandlers;
  const media = {
    log: [],
    playing(title) {
      this.log.push(`playing ${title}`);
    },
    paused() {
      this.log.push('paused');
    },
    stopped() {
      this.log.push('stopped');
    },
    pressKey(action) {
      this.press(action);
    },
    audioPlaying: () => true,
  };
  const session = createSession({
    engine,
    sleep: async () => {},
    makeBar: (handlers) => {
      barHandlers = handlers;
      return bar;
    },
    makeMedia: ({ onPress }) => {
      media.press = onPress;
      return media;
    },
    invoke: async (command, args) => {
      commands.push([command, args]);
      if (command === 'state_get') return { ...kept, voices: { ...kept.voices } };
      if (command === 'state_set_voice') kept.voices[args.lang] = args.voiceId;
      return undefined;
    },
    save: (entry) => saved.push(entry),
    isInFront: inFront,
    nameOf: (entry) => entry.name,
    showMessage: (text) => messages.push(text),
    showVoiceHelp: (paragraphs) => helps.push(paragraphs),
    sourceMode: () => sourceMode,
    wordsOn,
    stopsAtChapter,
    ...(followsParagraph ? { followsParagraph } : {}),
    ...(now ? { now } : {}),
    ...(everywhere ? { everywhere } : {}),
  });
  sessions.push(session);
  return { session, engine, bar, media, saved, messages, helps, commands, handlers: () => barHandlers };
}

const setupWith = (engine, options = {}) => setup({ ...options, engine });

test('a new sound for the voices of the app reaches the engine', () => {
  const engine = { ...fakeEngine(), resounds: 0, resound() { this.resounds += 1; } };
  const { session } = setupWith(engine);
  session.soundChanged();
  assert.equal(engine.resounds, 1);
});

test('reading starts where the reader says, and each sentence is shown, followed and saved', async () => {
  const { session, engine, bar, media, saved } = setup();
  const tab = fakeTab(TWO, { start: { line: 1, sentence: 1 } });
  await session.start(tab.entry);
  await flush();
  assert.deepEqual(engine.said, ['Due è qui.']);
  assert.equal(session.active(), true);
  assert.equal(bar.view.name, 'a.md');
  assert.equal(bar.view.playing, true);
  assert.deepEqual(media.log, ['playing a.md']);
  assert.deepEqual(saved, [tab.entry]);
  const [place] = tab.reader.spoken;
  assert.equal(place.line, 1);
  assert.equal(place.sentence, 1);
  assert.equal(place.follow, true);
  assert.equal(place.range.toString(), 'Due è qui.');
  const shown = tab.document().defaultView.CSS.highlights.get(HIGHLIGHT_NAME);
  assert.deepEqual(shown.ranges, [place.range]);
  engine.finish();
  await flush();
  assert.deepEqual(engine.said, ['Due è qui.', 'Tre è qui.']);
  assert.equal(tab.reader.spoken[1].line, 3);
  assert.equal(saved.length, 2);
});

test('a document with nothing to read says so, with no voice and no bar', async () => {
  const { session, engine, bar, messages, media } = setup();
  await session.start(fakeTab('<pre>solo codice</pre>').entry);
  await flush();
  assert.deepEqual(engine.calls, []);
  assert.deepEqual(messages, [en['speech.nothingToRead']]);
  assert.equal(bar.view, null);
  assert.equal(session.active(), false);
  assert.deepEqual(media.log, []);
});

test('with no voice for the language, a message tells how to add one', async () => {
  setLang('en');
  const { session, engine, helps, bar } = setup({ voices: [ZIRA] });
  await session.start(fakeTab(TWO, { lang: 'it' }).entry);
  await flush();
  assert.deepEqual(engine.calls, []);
  assert.equal(helps.length, 1);
  assert.equal(helps[0], en['lang.it']);
  assert.equal(bar.view, null);
  assert.equal(session.active(), false);
});

test('a language with no name in the app is named by the browser, and a voice list that fails counts as empty', async () => {
  const { session, helps, engine } = setup({ voices: [ZIRA] });
  await session.start(fakeTab(TWO, { lang: 'de' }).entry);
  await flush();
  assert.equal(helps[0], 'German');
  engine.voices = async () => {
    throw new Error('no list');
  };
  await session.start(fakeTab(TWO, { lang: 'it' }).entry);
  await flush();
  assert.equal(helps.length, 2);
});

test('the language of the document goes to the engine, and without one it is found in the text', async () => {
  const first = setup();
  await first.session.start(fakeTab(TWO, { lang: 'en' }).entry);
  await flush();
  assert.equal(first.engine.calls[0].lang, 'en');
  assert.equal(first.engine.calls[0].voiceId, 'zira');
  const second = setup();
  await second.session.start(fakeTab(ITALIAN_TEXT, { lang: null }).entry);
  await flush();
  assert.equal(second.engine.calls[0].lang, 'it');
  assert.equal(second.engine.calls[0].voiceId, 'elsa');
});

test('text too short to tell goes by the language of the interface', async () => {
  setLang('it');
  const { session, engine } = setup();
  await session.start(fakeTab('<p>Ok.</p>', { lang: null }).entry);
  await flush();
  assert.equal(engine.calls[0].lang, getLang());
});

test('a language tag that is no language goes by the text', async () => {
  const { session, engine } = setup();
  await session.start(fakeTab(ITALIAN_TEXT, { lang: 'und' }).entry);
  await flush();
  assert.equal(engine.calls[0].lang, 'it');
});

test('the last voice of the language is the one used, unless it is gone', async () => {
  const { session, engine } = setup({ state: { voices: { it: 'cosimo' } } });
  await session.start(fakeTab(TWO).entry);
  await flush();
  assert.equal(engine.calls[0].voiceId, 'cosimo');
  const other = setup({ state: { voices: { it: 'gone' } } });
  await other.session.start(fakeTab(TWO).entry);
  await flush();
  assert.equal(other.engine.calls[0].voiceId, 'elsa');
});

test('the bar offers the voices of the language; a choice is kept for the language and for the tab', async () => {
  const { session, engine, bar, commands, handlers } = setup();
  const tab = fakeTab(TWO);
  await session.start(tab.entry);
  await flush();
  assert.deepEqual(bar.view.voices, { own: [ELSA, COSIMO], others: [], lang: 'it' });
  assert.equal(bar.view.voiceId, 'elsa');
  handlers().onVoice('cosimo');
  await flush();
  assert.deepEqual(commands.at(-1), ['state_set_voice', { lang: 'it', voiceId: 'cosimo' }]);
  assert.equal(engine.calls.at(-1).voiceId, 'cosimo');
  assert.equal(engine.calls.at(-1).text, 'Uno è qui.');
  assert.equal(bar.view.voiceId, 'cosimo');
  session.stop();
  await session.start(tab.entry);
  await flush();
  assert.equal(engine.calls.at(-1).voiceId, 'cosimo');
});

test('a default voice chosen in the options applies at once to a reading in that language', async () => {
  const { session, engine } = setup();
  await session.start(fakeTab(TWO).entry);
  await flush();
  session.defaultVoiceChanged('en', 'zira');
  assert.equal(engine.calls.length, 1);
  session.defaultVoiceChanged('it', 'cosimo');
  await flush();
  assert.equal(engine.calls.at(-1).voiceId, 'cosimo');
});

test('the speed comes from the options, moves along the levels of Windows and is kept', async () => {
  const { session, engine, bar, commands } = setup({ state: { options: { speechRate: 1.3 } } });
  await session.start(fakeTab(TWO).entry);
  await flush();
  assert.equal(engine.calls[0].rate, 1.3);
  session.command('speech.faster');
  await flush();
  assert.equal(engine.calls.at(-1).rate, 1.5);
  assert.equal(engine.calls.at(-1).text, 'Uno è qui.');
  assert.equal(bar.view.rate, 1.5);
  assert.deepEqual(commands.at(-1), ['state_set_option', { name: 'speechRate', value: 1.5 }]);
  session.command('speech.slower');
  session.command('speech.slower');
  assert.equal(bar.view.rate, 1);
});

test('toggling pauses and resumes, with the audio of the media keys following', async () => {
  const { session, engine, bar, media } = setup();
  const tab = fakeTab(TWO);
  await session.start(tab.entry);
  await flush();
  session.command('speech.toggle');
  assert.equal(bar.view.playing, false);
  assert.equal(session.active(), true);
  assert.equal(media.log.at(-1), 'paused');
  session.command('speech.toggle');
  await flush();
  assert.equal(bar.view.playing, true);
  assert.equal(media.log.at(-1), 'playing a.md');
  assert.deepEqual(engine.said, ['Uno è qui.', 'Uno è qui.']);
});

test('starting the tab being read goes on from a pause, and does not restart while reading', async () => {
  const { session, engine } = setup();
  const tab = fakeTab(TWO);
  await session.start(tab.entry);
  await flush();
  await session.start(tab.entry);
  await flush();
  assert.equal(engine.calls.length, 1);
  session.command('speech.toggle');
  await session.start(tab.entry);
  await flush();
  assert.equal(engine.calls.length, 2);
});

test('a media key moves the reading through the one place for presses', async () => {
  const { session, engine, media } = setup();
  await session.start(fakeTab(TWO).entry);
  await flush();
  session.pressKey('speech.nextSentence');
  await flush();
  assert.equal(engine.said.at(-1), 'Due è qui.');
  media.press('speech.toggle');
  assert.equal(session.report(null), null);
  assert.equal(media.log.at(-1), 'paused');
});

test('sentences, blocks and sections move with their commands', async () => {
  const { session, engine } = setup();
  const html = `<h1 data-sourcepos="1:1-1:5">Uno.</h1>${TWO.replaceAll('1:1-1:9', '2:1-2:9').replaceAll('3:1-3:9', '4:1-4:9')}<h1 data-sourcepos="6:1-6:5">Due.</h1><p data-sourcepos="8:1-8:9">Fine è qui.</p>`;
  await session.start(fakeTab(html).entry);
  await flush();
  session.command('speech.nextSentence');
  await flush();
  session.command('speech.nextBlock');
  await flush();
  session.command('speech.prevBlock');
  await flush();
  session.command('speech.nextSection');
  await flush();
  session.command('speech.prevSection');
  await flush();
  session.command('speech.prevSentence');
  await flush();
  assert.deepEqual(engine.said, ['Uno.', 'Uno è qui.', 'Tre è qui.', 'Uno è qui.', 'Due.', 'Uno.', 'Uno.']);
});

test('a click on a sentence jumps there while reading, and only in the tab being read', async () => {
  const { session, engine } = setup();
  const tab = fakeTab(TWO);
  const other = fakeTab(TWO);
  await session.start(tab.entry);
  await flush();
  const [first, second] = tab.document().querySelectorAll('p');
  tab.document().caretPositionFromPoint = () => ({ offsetNode: second.firstChild, offset: 3 });
  session.textClicked(other.entry, { target: first, clientX: 1, clientY: 2 });
  assert.equal(engine.calls.length, 1);
  session.textClicked(tab.entry, { target: first, clientX: 1, clientY: 2 });
  await flush();
  assert.equal(engine.said.at(-1), 'Tre è qui.');
});

test('a click does not start the voice, follow a link twice or undo a selection', async () => {
  const { session, engine } = setup();
  const tab = fakeTab(`${TWO}<p data-sourcepos="5:1-5:9"><a href="#x">Vai lì.</a></p>`);
  const [first] = tab.document().querySelectorAll('p');
  tab.document().caretPositionFromPoint = () => ({ offsetNode: first.firstChild, offset: 0 });
  session.textClicked(tab.entry, { target: first });
  assert.deepEqual(engine.calls, []);
  await session.start(tab.entry);
  await flush();
  session.textClicked(tab.entry, { target: tab.document().querySelector('a') });
  session.textClicked(tab.entry, { target: first, defaultPrevented: true });
  tab.document().getSelection = () => ({ isCollapsed: false });
  session.textClicked(tab.entry, { target: first });
  assert.equal(engine.calls.length, 1);
});

test('a caret comes from whichever way the browser has', () => {
  const node = {};
  assert.deepEqual(caretAt({ caretPositionFromPoint: () => ({ offsetNode: node, offset: 2 }) }, 0, 0), { node, offset: 2 });
  assert.deepEqual(caretAt({ caretRangeFromPoint: () => ({ startContainer: node, startOffset: 3 }) }, 0, 0), { node, offset: 3 });
  assert.equal(caretAt({ caretPositionFromPoint: () => null }, 0, 0), null);
  assert.equal(caretAt({}, 0, 0), null);
});

test('reading from a point starts at the sentence there, and in the tab being read it jumps', async () => {
  const { session, engine } = setup();
  const tab = fakeTab(TWO);
  const [first, second] = tab.document().querySelectorAll('p');
  await session.readFrom(tab.entry, { node: first.firstChild, offset: 13 });
  await flush();
  assert.deepEqual(engine.said, ['Due è qui.']);
  await session.readFrom(tab.entry, { node: second.firstChild, offset: 0 });
  await flush();
  assert.equal(engine.said.at(-1), 'Tre è qui.');
});

test('scrolling by hand lets go of the sentence until the reader asks to follow again', async () => {
  const { session, engine, bar } = setup();
  const tab = fakeTab(TWO);
  await session.start(tab.entry);
  await flush();
  assert.equal(bar.view.following, true);
  tab.handMoves();
  assert.equal(bar.view.following, false);
  engine.finish();
  await flush();
  assert.equal(tab.reader.spoken.at(-1).follow, false);
  session.command('speech.follow');
  assert.equal(bar.view.following, true);
  const last = tab.reader.spoken.at(-1);
  assert.equal(last.follow, true);
  assert.equal(last.range.toString(), 'Due è qui.');
});

test('after a scroll by hand, the voice reading into a new paragraph brings the text back to it', async () => {
  let clock = 0;
  const { session, engine, bar } = setup({ now: () => clock });
  const tab = fakeTab(TWO);
  await session.start(tab.entry);
  await flush();
  tab.handMoves();
  clock = 5000;
  engine.finish();
  await flush();
  assert.equal(engine.said.at(-1), 'Due è qui.');
  assert.equal(bar.view.following, false, 'the same paragraph');
  engine.finish();
  await flush();
  assert.equal(engine.said.at(-1), 'Tre è qui.');
  assert.equal(bar.view.following, true);
  assert.equal(tab.reader.spoken.at(-1).follow, true);
});

test('with the option off, a new paragraph leaves the text where the hand put it', async () => {
  const { session, engine, bar } = setup({ now: () => 5000, followsParagraph: () => false });
  const tab = fakeTab(TWO);
  await session.start(tab.entry);
  await flush();
  tab.handMoves();
  engine.finish();
  await flush();
  engine.finish();
  await flush();
  assert.equal(engine.said.at(-1), 'Tre è qui.');
  assert.equal(bar.view.following, false);
});

test('a new paragraph while the hand is still scrolling waits for the one after', async () => {
  let clock = 0;
  const { session, engine, bar } = setup({ now: () => clock });
  const tab = fakeTab(TWO + TWO);
  await session.start(tab.entry);
  await flush();
  engine.finish();
  await flush();
  clock = 1000;
  tab.handMoves();
  clock = 1200;
  engine.finish();
  await flush();
  assert.equal(engine.said.at(-1), 'Tre è qui.');
  assert.equal(bar.view.following, false);
  clock = 4000;
  engine.finish();
  await flush();
  assert.equal(engine.said.at(-1), 'Uno è qui.');
  assert.equal(bar.view.following, true);
});

test('the hand of a tab not being read changes nothing', async () => {
  const { session, bar } = setup();
  const one = fakeTab(TWO);
  const two = fakeTab(TWO);
  await session.start(one.entry);
  await flush();
  await session.start(two.entry);
  await flush();
  one.handMoves();
  assert.equal(bar.view.following, true);
});

test('a tab in the back takes no scrolling, and coming to the front brings it to the sentence', async () => {
  let front = false;
  const { session } = setup({ inFront: () => front });
  const tab = fakeTab(TWO);
  await session.start(tab.entry);
  await flush();
  assert.equal(tab.reader.spoken.at(-1).follow, false);
  front = true;
  session.tabShown(tab.entry);
  assert.equal(tab.reader.spoken.at(-1).follow, true);
  const count = tab.reader.spoken.length;
  session.tabShown(fakeTab(TWO).entry);
  assert.equal(tab.reader.spoken.length, count);
});

test('one tab reads at a time: starting another stops the first, and the bar says which', async () => {
  const { session, engine, bar } = setup();
  const one = fakeTab(TWO, { name: 'uno.md' });
  const two = fakeTab(TWO, { name: 'due.md' });
  await session.start(one.entry);
  await flush();
  await session.start(two.entry);
  await flush();
  assert.equal(bar.view.name, 'due.md');
  assert.equal(one.reader.stopped, 1);
  assert.equal(engine.stops, 1);
  assert.equal(engine.calls.length, 2);
});

test('closing the tab being read stops everything, and closing another stops nothing', async () => {
  const { session, bar, engine, media } = setup();
  const one = fakeTab(TWO);
  const two = fakeTab(TWO);
  await session.start(one.entry);
  await flush();
  session.tabClosed(two.entry);
  assert.equal(session.active(), true);
  session.tabClosed(one.entry);
  assert.equal(session.active(), false);
  assert.equal(bar.view, null);
  assert.equal(engine.stops, 1);
  assert.equal(media.log.at(-1), 'stopped');
  assert.equal(one.document().defaultView.CSS.highlights.has(HIGHLIGHT_NAME), false);
});

test('the end of the file stops and opens nothing; starting again goes from the top', async () => {
  const { session, engine, bar, media } = setup();
  const tab = fakeTab(TWO);
  await session.start(tab.entry);
  await flush();
  for (let sentence = 0; sentence < 3; sentence += 1) {
    engine.finish();
    await flush();
  }
  assert.equal(session.active(), false);
  assert.equal(bar.view, null);
  assert.equal(media.log.at(-1), 'stopped');
  assert.equal(tab.reader.stopped, 1);
  assert.equal(engine.calls.length, 3);
  tab.reader.start = { line: 3, sentence: 0 };
  await session.start(tab.entry);
  await flush();
  assert.equal(engine.said.at(-1), 'Uno è qui.');
});

test('a book goes on by itself to its next section, with the highlight in the new frame', async () => {
  const { session, engine, media, saved } = setup();
  const book = fakeTab(['<p>Uno è qui.</p>', '<p>Due è qui.</p>'], { start: null });
  await session.start(book.entry);
  await flush();
  const first = book.document();
  engine.finish();
  await flush();
  assert.deepEqual(engine.said, ['Uno è qui.', 'Due è qui.']);
  assert.equal(media.log.includes('stopped'), false);
  assert.equal(session.active(), true);
  assert.equal(saved.length, 2);
  assert.equal(first.defaultView.CSS.highlights.get(HIGHLIGHT_NAME).ranges[0].toString(), 'Due è qui.', 'a linkedom window is shared');
  engine.finish();
  await flush();
  assert.equal(session.active(), false);
});

test('a section with nothing to read is passed over, and a book with nothing says so', async () => {
  const { session, engine, messages } = setup();
  const book = fakeTab(['<pre>copertina</pre>', '<p>Uno è qui.</p>'], { start: null });
  await session.start(book.entry);
  await flush();
  assert.deepEqual(engine.said, ['Uno è qui.']);
  session.stop();
  await session.start(fakeTab(['<pre>a</pre>', '<pre>b</pre>'], { start: null }).entry);
  await flush();
  assert.deepEqual(messages, [en['speech.nothingToRead']]);
  assert.equal(session.active(), false);
});

test('a next section that cannot be shown stops with a message', async () => {
  const { session, engine, messages, bar } = setup();
  const book = fakeTab(['<p>Uno è qui.</p>', '<p>Due è qui.</p>'], { start: null });
  book.reader.nextFails = true;
  await session.start(book.entry);
  await flush();
  const warn = console.warn;
  console.warn = () => {};
  engine.finish();
  await flush();
  console.warn = warn;
  assert.deepEqual(messages, [en['speech.sectionError']]);
  assert.equal(bar.view, null);
  assert.equal(session.active(), false);
});

test('stopping while the next section comes reads no more', async () => {
  const { session, engine } = setup();
  const book = fakeTab(['<p>Uno è qui.</p>', '<p>Due è qui.</p>'], { start: null });
  await session.start(book.entry);
  await flush();
  engine.finish();
  session.stop();
  await flush();
  assert.deepEqual(engine.said, ['Uno è qui.']);
  assert.equal(session.active(), false);
});

test('in a pause, a move past the end of the section stays silent in the next one', async () => {
  const { session, engine, bar } = setup();
  const book = fakeTab(['<p>Uno è qui.</p>', '<p>Due è qui.</p>'], { start: null });
  await session.start(book.entry);
  await flush();
  session.command('speech.toggle');
  session.command('speech.nextSentence');
  await flush();
  assert.deepEqual(engine.said, ['Uno è qui.']);
  assert.equal(bar.view.playing, false);
  assert.equal(session.active(), true);
  assert.equal(book.reader.spoken.at(-1).range.toString(), 'Due è qui.');
  session.command('speech.toggle');
  await flush();
  assert.equal(engine.said.at(-1), 'Due è qui.');
});

test('going back from the start of a section goes to the section before', async () => {
  const { session, engine } = setup();
  const book = fakeTab(['<p>Uno è qui.</p>', '<p>Due è qui.</p>'], { start: null });
  book.goToSection(1);
  await session.start(book.entry);
  await flush();
  session.command('speech.prevSection');
  await flush();
  assert.equal(engine.said.at(-1), 'Uno è qui.');
  session.command('speech.prevSection');
  await flush();
  assert.equal(engine.said.at(-1), 'Uno è qui.');
  assert.equal(session.active(), true);
});

test('another section coming on screen takes the voice there, but its own move does not count', async () => {
  const { session, engine, bar } = setup();
  const book = fakeTab(['<p>Uno è qui.</p>', '<p>Due è qui.</p>', '<p>Tre è qui.</p>'], { start: null });
  let tell = () => {};
  book.reader.onSectionShown = (callback) => {
    tell = callback;
  };
  const next = book.reader.nextSpeechSection;
  book.reader.nextSpeechSection = async () => {
    const moved = await next();
    tell();
    return moved;
  };
  await session.start(book.entry);
  await flush();
  engine.finish();
  await flush();
  assert.deepEqual(engine.said, ['Uno è qui.', 'Due è qui.']);
  book.goToSection(2);
  tell();
  await flush();
  assert.equal(engine.said.at(-1), 'Tre è qui.');
  assert.equal(engine.calls.length, 3);
  assert.equal(bar.view.following, true);
});

test('moving the reader on purpose takes the voice there, and in a pause keeps it silent', async () => {
  const { session, engine, bar } = setup();
  const tab = fakeTab(TWO);
  await session.start(tab.entry);
  await flush();
  tab.reader.start = { line: 3, sentence: 0 };
  await session.readerMoved(tab.entry);
  await flush();
  assert.equal(engine.said.at(-1), 'Tre è qui.');
  session.command('speech.toggle');
  const count = engine.calls.length;
  tab.reader.start = { line: 1, sentence: 0 };
  await session.readerMoved(tab.entry);
  await flush();
  assert.equal(engine.calls.length, count);
  assert.equal(bar.view.playing, false);
  assert.equal(tab.reader.spoken.at(-1).range.toString(), 'Uno è qui.');
  await session.readerMoved(fakeTab(TWO).entry);
  assert.equal(engine.calls.length, count);
});

test('a new reader for the tab, after the file changed, goes on with the new text', async () => {
  const { session, engine } = setup();
  const tab = fakeTab(TWO);
  await session.start(tab.entry);
  await flush();
  const replacement = fakeTab('<p data-sourcepos="1:1-1:9">Testo nuovo.</p>');
  tab.entry.reader = replacement.reader;
  await session.readerMoved(tab.entry);
  await flush();
  assert.equal(engine.said.at(-1), 'Testo nuovo.');
  assert.equal(replacement.reader.spoken.length, 1);
});

test('an engine error stops once with a message, and the position stays where it was', async () => {
  const { session, engine, messages, bar, saved } = setup();
  const tab = fakeTab(TWO);
  await session.start(tab.entry);
  await flush();
  engine.finish();
  await flush();
  engine.finish('error');
  await flush();
  assert.deepEqual(messages, [en['speech.error']]);
  assert.equal(bar.view, null);
  assert.equal(session.active(), false);
  assert.equal(tab.reader.stopped, 1);
  assert.equal(tab.reader.spoken.at(-1).range.toString(), 'Due è qui.');
  assert.equal(saved.length, 2);
});

test('sources are read or skipped as the options say', async () => {
  const html = '<ul><li data-sourcepos="1:1-1:9">Notizia vera (<a href="https://www.theverge.com/x">fonte</a>)</li></ul>';
  const skipping = setup();
  await skipping.session.start(fakeTab(html).entry);
  await flush();
  skipping.engine.finish();
  await flush();
  assert.deepEqual(skipping.engine.said, ['Notizia vera']);
  const naming = setup({ sourceMode: 'name' });
  await naming.session.start(fakeTab(html).entry);
  await flush();
  naming.engine.finish();
  await flush();
  assert.deepEqual(naming.engine.said, ['Notizia vera', 'Fonte: theverge']);
});

test('text the app added has no range, and the highlight goes', async () => {
  const html = '<ul><li data-sourcepos="1:1-1:9">Notizia vera (<a href="https://www.theverge.com/x">fonte</a>)</li></ul>';
  const { session, engine } = setup({ sourceMode: 'name' });
  const tab = fakeTab(html);
  await session.start(tab.entry);
  await flush();
  engine.finish();
  await flush();
  assert.equal(tab.reader.spoken.at(-1).range, null);
  assert.equal(tab.document().defaultView.CSS.highlights.has(HIGHLIGHT_NAME), false);
});

test('starting and stopping at once reads nothing, and a second start wins over the first', async () => {
  const { session, engine, bar } = setup();
  const one = fakeTab(TWO, { name: 'uno.md' });
  const two = fakeTab(TWO, { name: 'due.md' });
  const started = session.start(one.entry);
  session.stop();
  await started;
  await flush();
  assert.deepEqual(engine.calls, []);
  assert.equal(session.active(), false);
  const first = session.start(one.entry);
  const second = session.start(two.entry);
  await Promise.all([first, second]);
  await flush();
  assert.equal(engine.calls.length, 1);
  assert.equal(bar.view.name, 'due.md');
});

test('a tab with no reader has nothing to start', async () => {
  const { session, engine } = setup();
  await session.start({ reader: null, path: 'x' });
  await session.start(null);
  await flush();
  assert.deepEqual(engine.calls, []);
});

test('the report says what is going on in the tab being read', async () => {
  const { session } = setup();
  const tab = fakeTab(TWO);
  assert.equal(session.report(tab.entry), null);
  await session.start(tab.entry);
  await flush();
  const report = session.report(tab.entry);
  assert.equal(report.state, 'playing');
  assert.deepEqual(report.current, { block: 0, sentence: 0 });
  assert.equal(report.sentence, 'Uno è qui.');
  assert.equal(report.lang, 'it');
  assert.equal(report.voice, 'elsa');
  assert.equal(report.rate, 1);
  assert.equal(report.following, true);
  assert.equal(report.audioPlaying, true);
  assert.deepEqual(report.highlight, ['Uno è qui.']);
  assert.equal(session.report(fakeTab(TWO).entry), null);
});

test('a document of many parts is read as one, and the page gets its turns while it is prepared', async () => {
  const { session, engine } = setup();
  const tab = fakeTab('<div><p data-sourcepos="1:1-1:9">Uno è qui.</p></div><div><p data-sourcepos="3:1-3:9">Due è qui.</p></div>');
  const parts = [...tab.document().body.children];
  tab.reader.speechRoots = async () => parts.map((root) => ({ root, section: null }));
  const now = mock.method(performance, 'now', () => now.mock.callCount() * 100);
  let turns = 0;
  const realSetTimeout = globalThis.setTimeout;
  const timeout = mock.method(globalThis, 'setTimeout', (callback, ms) => {
    if (ms === undefined) turns += 1;
    return realSetTimeout(callback, ms);
  });
  await session.start(tab.entry);
  await flush();
  now.mock.restore();
  timeout.mock.restore();
  assert.ok(turns > 0);
  assert.deepEqual(engine.said, ['Uno è qui.']);
  engine.finish();
  await flush();
  assert.equal(engine.said.at(-1), 'Due è qui.');
});

test('stopping while a long document is prepared reads nothing of it', async () => {
  const { session, engine } = setup();
  const tab = fakeTab('<div><p>Uno è qui.</p></div><div><p>Due è qui.</p></div>', { start: null });
  const parts = [...tab.document().body.children];
  tab.reader.speechRoots = async () => parts.map((root) => ({ root, section: null }));
  const now = mock.method(performance, 'now', () => now.mock.callCount() * 100);
  const started = session.start(tab.entry);
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  session.stop();
  await started;
  await flush();
  now.mock.restore();
  assert.deepEqual(engine.calls, []);
});

test('the bar is drawn with every rate and the volume of the player', async () => {
  const { session, bar, handlers } = setup();
  await session.start(fakeTab(TWO).entry);
  await flush();
  handlers().onVolume(0.4);
  assert.deepEqual(bar.view.rates, RATE_LEVELS);
  assert.equal(bar.view.volume, 0.4);
});

const PAOLA = { id: 'piper:it_IT-paola-medium', name: 'Paola', lang: 'it-IT' };

test('a new piper voice becomes the default only if none was chosen', async () => {
  const fresh = setup({ voices: [ELSA, PAOLA] });
  assert.equal(await fresh.session.voiceInstalled('it', PAOLA.id), true);
  assert.deepEqual(fresh.commands.filter(([name]) => name === 'state_set_voice'), [['state_set_voice', { lang: 'it', voiceId: PAOLA.id }]]);
  await fresh.session.start(fakeTab(TWO).entry);
  await flush();
  assert.equal(fresh.engine.calls[0].voiceId, PAOLA.id);

  const chosen = setup({ voices: [ELSA, PAOLA], state: { voices: { it: 'elsa' } } });
  assert.equal(await chosen.session.voiceInstalled('it', PAOLA.id), false);
  assert.deepEqual(chosen.commands.filter(([name]) => name === 'state_set_voice'), []);
});

test('a deleted piper voice falls back to windows without the voice help', async () => {
  const { session, engine, messages, helps } = setup({ state: { voices: { it: PAOLA.id } } });
  await session.start(fakeTab(TWO).entry);
  await flush();
  assert.equal(engine.calls[0].voiceId, 'elsa');
  assert.deepEqual(messages, [en['speech.offlineFallback']]);
  assert.deepEqual(helps, []);
});

test('a piper voice that fails a sentence hands the reading to windows, which says that sentence', async () => {
  const engine = fakeEngine([ELSA, PAOLA]);
  engine.onLiveError = null;
  const speak = engine.speak.bind(engine);
  // As RoutedEngine does: a voice of the app that fails asks for another, and its sentence is over.
  engine.speak = (text, options) => {
    if (options.voiceId === PAOLA.id) {
      engine.calls.push({ text, ...options });
      const error = { kind: 'engine', message: 'ONNX Runtime did not load' };
      return Promise.resolve(engine.onLiveError?.(options, error) ? 'stopped' : 'error');
    }
    return speak(text, options);
  };
  const { session, messages } = setupWith(engine, { state: { voices: { it: PAOLA.id } } });
  await session.start(fakeTab(TWO).entry);
  await flush();
  assert.deepEqual(engine.calls.map(({ text, voiceId }) => [text, voiceId]), [
    ['Uno è qui.', PAOLA.id],
    ['Uno è qui.', 'elsa'],
  ]);
  // What went wrong is said too, so that it can be reported.
  assert.deepEqual(messages, [`${en['speech.offlineFallback']} (ONNX Runtime did not load)`]);
  engine.finish();
  await flush();
  assert.equal(engine.calls.at(-1).voiceId, 'elsa');
  assert.equal(session.active(), true);
});

/** An engine that says the words it is given for each sentence, as the voices of the app do. */
function wordyEngine(words) {
  const engine = fakeEngine();
  const speak = engine.speak.bind(engine);
  engine.speak = (text, options) => {
    const said = speak(text, options);
    for (const word of words) options.onWord?.(word);
    return said;
  };
  return engine;
}

test('the word is marked and the sentence stays tinted', async () => {
  const engine = wordyEngine([{ start: 4, end: 5 }]);
  const { session } = setupWith(engine);
  const tab = fakeTab(TWO);
  await session.start(tab.entry);
  await flush();
  const { CSS } = tab.document().defaultView;
  assert.deepEqual(CSS.highlights.get(HIGHLIGHT_NAME).ranges.map(String), ['Uno è qui.']);
  assert.deepEqual(CSS.highlights.get(WORD_HIGHLIGHT_NAME).ranges.map(String), ['è']);
  assert.deepEqual(session.report(tab.entry).word, ['è']);
});

test('with words off only the sentence is tinted', async () => {
  const engine = wordyEngine([{ start: 4, end: 5 }]);
  const { session } = setup({ engine, wordsOn: () => false });
  const tab = fakeTab(TWO);
  await session.start(tab.entry);
  await flush();
  const { CSS } = tab.document().defaultView;
  assert.ok(CSS.highlights.get(HIGHLIGHT_NAME));
  assert.equal(CSS.highlights.get(WORD_HIGHLIGHT_NAME), undefined);
});

test('a deleted kokoro voice falls back to windows as a piper one does', async () => {
  const { session, engine, messages } = setup({ state: { voices: { it: 'kokoro:if_sara' } } });
  await session.start(fakeTab(TWO).entry);
  await flush();
  assert.equal(engine.calls[0].voiceId, 'elsa');
  assert.deepEqual(messages, [en['speech.offlineFallback']]);
});

const ENGLISH = '<p data-sourcepos="1:1-1:9">One is here. Two is here.</p>';

test('a ticked voice of another language is offered and kept for the language of the text', async () => {
  const first = setup({ voices: [ELSA, PAOLA, ZIRA], everywhere: () => [PAOLA.id] });
  await first.session.start(fakeTab(ENGLISH, { lang: 'en' }).entry);
  await flush();
  assert.deepEqual(first.bar.view.voices.own.map(({ id }) => id), ['zira']);
  assert.deepEqual(first.bar.view.voices.others.map(({ id }) => id), [PAOLA.id]);
  assert.equal(first.bar.view.voices.lang, 'en');
  first.handlers().onVoice(PAOLA.id);
  assert.deepEqual(first.commands.filter(([name]) => name === 'state_set_voice').at(-1), ['state_set_voice', { lang: 'en', voiceId: PAOLA.id }]);
  const next = setup({ voices: [ELSA, PAOLA, ZIRA], everywhere: () => [PAOLA.id], state: { voices: { en: PAOLA.id } } });
  await next.session.start(fakeTab(ENGLISH, { lang: 'en' }).entry);
  await flush();
  assert.equal(next.engine.calls[0].voiceId, PAOLA.id);
});

test('a saved voice of another language no longer ticked is not used, and nothing is said', async () => {
  const { session, engine, messages } = setup({ voices: [ELSA, PAOLA, ZIRA], everywhere: () => [], state: { voices: { en: PAOLA.id } } });
  await session.start(fakeTab(ENGLISH, { lang: 'en' }).entry);
  await flush();
  assert.equal(engine.calls[0].voiceId, 'zira');
  assert.deepEqual(messages, []);
});

test('a text without voices of its own reads with its saved ticked voice, else asks for one', async () => {
  const ticked = setup({ voices: [ELSA, PAOLA], everywhere: () => [PAOLA.id], state: { voices: { de: PAOLA.id } } });
  await ticked.session.start(fakeTab(TWO, { lang: 'de' }).entry);
  await flush();
  assert.equal(ticked.engine.calls[0].voiceId, PAOLA.id);
  const none = setup({ voices: [ELSA, PAOLA], everywhere: () => [], state: { voices: { de: PAOLA.id } } });
  await none.session.start(fakeTab(TWO, { lang: 'de' }).entry);
  await flush();
  assert.equal(none.engine.calls.length, 0);
  assert.equal(none.helps.length, 1);
});

test('unticking during a reading keeps the voice being used', async () => {
  let ticks = [PAOLA.id];
  const { session, engine } = setup({ voices: [ELSA, PAOLA, ZIRA], everywhere: () => ticks, state: { voices: { en: PAOLA.id } } });
  await session.start(fakeTab(ENGLISH, { lang: 'en' }).entry);
  await flush();
  ticks = [];
  engine.finish();
  await flush();
  assert.deepEqual(engine.calls.map(({ voiceId }) => voiceId), [PAOLA.id, PAOLA.id]);
});

test('a voice cleared for the language being read leaves the reading on its voice', async () => {
  const { session, engine } = setup({ voices: [ELSA, PAOLA, ZIRA], everywhere: () => [PAOLA.id], state: { voices: { en: PAOLA.id } } });
  await session.start(fakeTab(ENGLISH, { lang: 'en' }).entry);
  await flush();
  session.defaultVoiceChanged('en', '');
  engine.finish();
  await flush();
  assert.deepEqual(engine.calls.map(({ voiceId }) => voiceId), [PAOLA.id, PAOLA.id]);
});

test('a voice unticked during a reading stays in the bar while it reads, and leaves it after', async () => {
  let ticks = [PAOLA.id];
  const { session, bar } = setup({ voices: [ELSA, PAOLA, ZIRA], everywhere: () => ticks, state: { voices: { en: PAOLA.id } } });
  await session.start(fakeTab(ENGLISH, { lang: 'en' }).entry);
  await flush();
  ticks = [];
  session.redraw();
  assert.deepEqual(bar.view.voices.others.map(({ id }) => id), [PAOLA.id]);
  assert.equal(bar.view.voiceId, PAOLA.id);
});

test('a voice downloaded while reading joins the bar, even when its language already has a voice chosen', async () => {
  const voices = [ELSA, COSIMO];
  const { session, bar } = setup({ voices, state: { voices: { it: 'elsa' } } });
  await session.start(fakeTab(TWO).entry);
  await flush();
  assert.deepEqual(bar.view.voices.own.map(({ id }) => id), ['elsa', 'cosimo']);
  voices.push(PAOLA);
  assert.equal(await session.voiceInstalled('it', PAOLA.id), false);
  await flush();
  assert.deepEqual(bar.view.voices.own.map(({ id }) => id), ['elsa', 'cosimo', PAOLA.id]);
});

test('a voice deleted while reading leaves the bar', async () => {
  const voices = [ELSA, COSIMO, PAOLA];
  const { session, bar } = setup({ voices, state: { voices: { it: 'elsa' } } });
  await session.start(fakeTab(TWO).entry);
  await flush();
  voices.splice(voices.indexOf(PAOLA), 1);
  await session.voicesChanged();
  await flush();
  assert.deepEqual(bar.view.voices.own.map(({ id }) => id), ['elsa', 'cosimo']);
});

test('with Tradotto and the section not translated the voice waits, the bar says Traduzione…, and it plays when ready', async () => {
  const { session, engine, bar } = setup();
  const tab = fakeTab('<p>Ciao a tutti.</p>');
  let release;
  tab.reader.speechReady = () => new Promise((resolve) => { release = resolve; });
  session.start(tab.entry);
  // the bar speaks of the wait only once it has lasted a turn of the timers
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  await flush();
  assert.deepEqual(engine.calls, []);
  assert.equal(bar.view.waiting, true);
  release();
  await flush();
  assert.deepEqual(engine.said, ['Ciao a tutti.']);
  assert.equal(bar.view.waiting, false);
});

test('stop works while the voice waits for a translation, and nothing is said when it lands', async () => {
  const { session, engine, bar } = setup();
  const tab = fakeTab('<p>Ciao a tutti.</p>');
  let release;
  tab.reader.speechReady = () => new Promise((resolve) => { release = resolve; });
  session.start(tab.entry);
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  await flush();
  assert.equal(bar.view.waiting, true);
  session.command('speech.stop');
  assert.equal(session.active(), false);
  release();
  await flush();
  assert.deepEqual(engine.calls, []);
});

/** A book with each paragraph in English and in Italian; the main language says which one is read. */
function bilingualTab() {
  const tab = fakeTab('<p><span data-en>Hello to all.</span><span data-it>Ciao a tutti.</span></p>'
    + '<p><span data-en>Second one.</span><span data-it>Il secondo.</span></p>', { lang: 'it' });
  const changes = [];
  const doc = tab.document();
  const setMain = (main) => {
    doc.querySelectorAll('[data-en]').forEach((el) => el.toggleAttribute('data-noread', main === 'translated'));
    doc.querySelectorAll('[data-it]').forEach((el) => el.toggleAttribute('data-noread', main !== 'translated'));
    tab.reader.lang = main === 'translated' ? 'it' : 'en';
  };
  setMain('translated');
  tab.reader.translation = {
    wanted: [],
    want(index) { this.wanted.push(index); },
    onChange: (callback) => changes.push(callback),
  };
  const choose = (main) => {
    setMain(main);
    changes.forEach((callback) => callback(main));
  };
  return { tab, choose };
}

test('switching to Originale while reading restarts on the same block with a voice of the book\'s language', async () => {
  const { session, engine } = setup();
  const { tab, choose } = bilingualTab();
  await session.start(tab.entry);
  await flush();
  assert.deepEqual(engine.said, ['Ciao a tutti.']);
  assert.equal(engine.calls[0].voiceId, 'elsa');
  tab.reader.start = { node: tab.document().querySelector('[data-en]').firstChild, offset: 0 };
  choose('original');
  await flush();
  assert.equal(engine.said.at(-1), 'Hello to all.');
  assert.equal(engine.calls.at(-1).voiceId, 'zira');
});

test('in Tradotto the next chapter is wanted before the voice reaches it', async () => {
  const { session } = setup();
  const { tab } = bilingualTab();
  await session.start(tab.entry);
  await flush();
  assert.deepEqual(tab.reader.translation.wanted, [1]);
});

test('a move of the voice by hand follows it again after a scroll: from a point, a click or a key', async () => {
  const moves = {
    point: ({ session, tab, second }) => session.readFrom(tab.entry, { node: second.firstChild, offset: 0 }),
    click: ({ session, tab, second }) => {
      tab.document().caretPositionFromPoint = () => ({ offsetNode: second.firstChild, offset: 0 });
      session.textClicked(tab.entry, { target: second });
    },
    key: ({ session }) => session.command('speech.nextBlock'),
  };
  for (const [name, move] of Object.entries(moves)) {
    const { session, engine, bar } = setup();
    const tab = fakeTab(TWO);
    const [, second] = tab.document().querySelectorAll('p');
    await session.start(tab.entry);
    await flush();
    tab.handMoves();
    assert.equal(bar.view.following, false, name);
    await move({ session, tab, second });
    await flush();
    assert.equal(engine.said.at(-1), 'Tre è qui.', name);
    assert.equal(tab.reader.spoken.at(-1).follow, true, name);
    assert.equal(bar.view.following, true, name);
  }
});

test('the next section of a book is followed even after a scroll in the one before', async () => {
  const { session, engine, bar } = setup();
  const book = fakeTab(['<p>Uno è qui.</p>', '<p>Due è qui.</p>'], { start: null });
  await session.start(book.entry);
  await flush();
  book.handMoves();
  engine.finish();
  await flush();
  assert.equal(book.reader.spoken.at(-1).follow, true);
  assert.equal(bar.view.following, true);
});

const CHAPTERS = '<h1>Libro.</h1><h2>Capitolo uno.</h2><p>Uno è qui.</p><h2>Capitolo due.</h2><p>Due è qui.</p>';

/** Lets the voice say what it has until it stops by itself. */
async function readOn({ engine, bar }) {
  for (let left = 20; left > 0 && bar.view?.playing; left -= 1) {
    engine.finish();
    await flush();
  }
}

test('asked to, the voice stops where a chapter of a document ends, and going on reads the next', async () => {
  const run = setup({ stopsAtChapter: () => true });
  const tab = fakeTab(CHAPTERS, { start: null });
  await run.session.start(tab.entry);
  await flush();
  await readOn(run);
  assert.deepEqual(run.engine.said, ['Libro.', 'Capitolo uno.', 'Uno è qui.']);
  assert.equal(run.session.active(), true);
  assert.equal(run.media.log.at(-1), 'paused');
  assert.equal(tab.reader.spoken.at(-1).range.toString(), 'Capitolo due.');
  run.session.command('speech.toggle');
  await flush();
  assert.equal(run.engine.said.at(-1), 'Capitolo due.');
});

test('unless asked to, the voice goes through the chapters', async () => {
  const run = setup();
  await run.session.start(fakeTab(CHAPTERS, { start: null }).entry);
  await flush();
  await readOn(run);
  assert.equal(run.engine.said.length, 5);
  assert.equal(run.session.active(), false);
});

/** A book whose sections are under these entries of its contents. */
function bookUnder(entries, html) {
  const book = fakeTab(html, { start: null });
  book.reader.chapterAt = (range) => {
    const entry = entries[book.sections.indexOf(range.startContainer.ownerDocument)];
    return { entry, top: entry };
  };
  return book;
}

test('in a book the voice stops at the next chapter, not at a chapter cut in two files or past a picture', async () => {
  const run = setup({ stopsAtChapter: () => true });
  const one = {};
  const two = {};
  const book = bookUnder([one, one, one, two], ['<p>Uno è qui.</p>', '<p>Due è qui.</p>', '<pre>figura</pre>', '<p>Tre è qui.</p>']);
  await run.session.start(book.entry);
  await flush();
  await readOn(run);
  assert.deepEqual(run.engine.said, ['Uno è qui.', 'Due è qui.']);
  assert.equal(run.session.active(), true);
  assert.equal(run.bar.view.playing, false);
  assert.equal(book.reader.spoken.at(-1).range.toString(), 'Tre è qui.');
  run.session.command('speech.toggle');
  await flush();
  assert.equal(run.engine.said.at(-1), 'Tre è qui.');
});

test('a move by hand into the next chapter does not stop the voice', async () => {
  const { session, engine, bar } = setup({ stopsAtChapter: () => true });
  await session.start(bookUnder([{}, {}], ['<p>Uno è qui.</p>', '<p>Due è qui.</p>']).entry);
  await flush();
  session.command('speech.nextSentence');
  await flush();
  assert.equal(engine.said.at(-1), 'Due è qui.');
  assert.equal(bar.view.playing, true);
});

test('a move of the reader takes the voice once it is over, not when the section on its way loads', async () => {
  const { session, engine } = setup();
  const book = fakeTab(['<p>Uno è qui. Due è qui.</p>', '<p>Tre è qui.</p>'], { start: null });
  let tell = () => {};
  book.reader.onSectionShown = (callback) => {
    tell = callback;
  };
  book.goToSection(1);
  await session.start(book.entry);
  await flush();
  await session.moveReader(book.entry, async () => {
    book.goToSection(0);
    tell();
    await flush();
    book.reader.start = { node: book.document().querySelector('p').firstChild, offset: 11 };
  });
  await flush();
  assert.deepEqual(engine.said, ['Tre è qui.', 'Due è qui.']);
  let moved = 0;
  await session.moveReader(fakeTab(TWO).entry, async () => {
    moved += 1;
  });
  assert.equal(moved, 1);
  assert.equal(engine.calls.length, 2);
});

test('the sleep timer pauses the voice when it ends, and counts only while it reads', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let clock = 0;
  t.mock.method(performance, 'now', () => clock);
  const pass = (minutes) => {
    clock += minutes * 60_000;
    t.mock.timers.tick(1000);
  };
  const { session, bar, messages, handlers } = setup();
  await session.start(fakeTab(TWO).entry);
  await flush();
  handlers().onSleep(5);
  session.command('speech.toggle');
  assert.deepEqual(bar.view.sleep, { chosen: 5, left: 5 });
  pass(10);
  session.command('speech.toggle');
  await flush();
  pass(4);
  assert.equal(bar.view.playing, true);
  pass(1);
  assert.equal(bar.view.playing, false);
  assert.equal(bar.view.sleep, null);
  assert.equal(session.active(), true);
  assert.deepEqual(messages, [en['sleep.ended']]);
});

test('the timer of the chapter stops at the first one that ends, and a new reading keeps none', async () => {
  const run = setup();
  const book = bookUnder([{}, {}, {}], ['<p>Uno è qui.</p>', '<p>Due è qui.</p>', '<p>Tre è qui.</p>']);
  await run.session.start(book.entry);
  await flush();
  run.handlers().onSleep('chapter');
  await readOn(run);
  assert.deepEqual(run.engine.said, ['Uno è qui.']);
  assert.equal(run.bar.view.sleep, null);
  run.session.command('speech.toggle');
  await flush();
  run.engine.finish();
  await flush();
  assert.equal(run.engine.said.at(-1), 'Tre è qui.', 'only the first');
  run.handlers().onSleep(30);
  run.session.stop();
  await run.session.start(fakeTab(TWO).entry);
  await flush();
  assert.equal(run.bar.view.sleep, null);
});

/** A book read by whoever recorded it: each sentence of `sections` is a clip. A section of null has no recording. */
function narratedBook(sections) {
  const tab = fakeTab(sections.map((sentences) => `<p>${(sentences ?? ['Senza voce.']).map((text, at) => `<span id="s${at}">${text}</span>`).join(' ')}</p>`));
  const source = {};
  tab.reader.narration = {
    clips: async (section) => (sections[section] ?? []).map((text, at) => ({ id: `s${at}`, source, begin: at, end: at + 1 })),
  };
  return tab;
}
const sayings = ({ engine }) => engine.calls.map(({ voiceId, clip, text }) => [voiceId, clip?.id ?? null, text]);

test('a book with a voice of its own is read by it, past the pages it does not read', async () => {
  const run = setup();
  const { entry } = narratedBook([null, ['Uno è qui.', 'Due è qui.'], ['Tre è qui.']]);
  await run.session.start(entry);
  await flush();
  assert.deepEqual(run.bar.view.voices.own.map(({ id }) => id).slice(0, 2), ['book:', ELSA.id]);
  assert.equal(run.bar.view.voices.own[0].name, en['speech.bookVoice']);
  assert.equal(run.bar.view.voiceId, 'book:');
  for (let sentence = 0; sentence < 2; sentence += 1) {
    run.engine.finish();
    await flush();
  }
  assert.deepEqual(sayings(run), [['book:', 's0', 'Uno è qui.'], ['book:', 's1', 'Due è qui.'], ['book:', 's0', 'Tre è qui.']]);
});

test('another voice chosen reads the text from the same place, and the one of the book is never saved for the language', async () => {
  const run = setup();
  const { entry, reader, document } = narratedBook([['Uno è qui. Ancora uno.', 'Due è qui.']]);
  await run.session.start(entry);
  await flush();
  run.engine.finish();
  await flush();
  reader.start = { node: document().getElementById('s1').firstChild, offset: 0 };
  run.handlers().onVoice(ELSA.id);
  await flush();
  assert.deepEqual(sayings(run).at(-1), [ELSA.id, null, 'Due è qui.']);
  assert.deepEqual(run.commands.filter(([command]) => command === 'state_set_voice').map(([, { voiceId }]) => voiceId), [ELSA.id]);
  run.session.command('speech.toggle');
  run.handlers().onVoice('book:');
  await flush();
  assert.equal(run.bar.view.playing, false, 'a pause stays a pause');
  run.session.command('speech.toggle');
  await flush();
  assert.deepEqual(sayings(run).at(-1), ['book:', 's1', 'Due è qui.']);
  assert.equal(run.commands.filter(([command]) => command === 'state_set_voice').length, 1);
});

test('a recording that cannot be played hands over to a voice, which keeps the book', async () => {
  const engine = fakeEngine();
  engine.onLiveError = null;
  const speak = engine.speak.bind(engine);
  engine.speak = async (text, options) => {
    const said = speak(text, options);
    if (options.voiceId !== 'book:') return said;
    return engine.onLiveError(options, null) ? 'stopped' : 'error';
  };
  const run = setupWith(engine);
  const { entry } = narratedBook([['Uno è qui.', 'Due è qui.']]);
  await run.session.start(entry);
  await flush();
  assert.deepEqual(sayings(run), [['book:', 's0', 'Uno è qui.'], [ELSA.id, null, 'Uno è qui.']]);
  assert.deepEqual(run.messages, [en['speech.bookVoiceFailed']]);
  assert.equal(run.bar.view.playing, true);
});

test('while the translation is the one read, the recording is not offered', async () => {
  const run = setup();
  const { entry, reader } = narratedBook([['Uno è qui.']]);
  reader.narration = null;
  await run.session.start(entry);
  await flush();
  assert.equal(run.bar.view.voiceId, ELSA.id);
  assert.ok(run.bar.view.voices.own.every(({ id }) => id !== 'book:'));
});
