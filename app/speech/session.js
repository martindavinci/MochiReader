// SPDX-License-Identifier: GPL-3.0-or-later
// Loads with the first reading, not with the app: this module brings all of app/speech with it.
import { getLang, t } from '../core/i18n.js';
import { AudioEngine } from './engine-audio.js';
import { NarrationEngine } from './engine-narration.js';
import { BOOK_VOICE, engineOf, isDownloaded, listVoices, RoutedEngine } from './engine-router.js';
import { barVoices, usableVoice } from './voice-lists.js';
import { sectionStartsChapter, startsChapter } from './chapters.js';
import { closestVoice, languageName, WebSpeechEngine } from './engine-web.js';
import { extractBlocks } from './extract.js';
import { createHighlighter, HIGHLIGHT_NAME, WORD_HIGHLIGHT_NAME } from './highlight.js';
import { detectLang, parseLangTag } from './lang.js';
import { createMediaKeys } from './media-keys.js';
import { narratedBlocks } from './narrated.js';
import { lineOfPlace, placeOfLine, sentenceAt, sentenceFrom, sentenceRange, wordRange } from './place.js';
import { ERROR_ENGINE, nextRate, prevRate, SpeechPlayer } from './player.js';
import { caretAt } from '../core/caret.js';
import { createSleepTimer } from './sleep-timer.js';
import { createSpeechBar, SLEEP_AT_CHAPTER } from '../ui/speechbar.js';

const STATE_PLAYING = 'playing';
const STATE_PAUSED = 'paused';
const STATE_ENDED = 'ended';
const STATE_IDLE = 'idle';
const OPTION_RATE = 'speechRate';
const OPTION_VOLUME = 'speechVolume';
const LINK = 'a[href]';
// Preparing the text of a very large document takes its time: the page works this long, then lets others have a turn.
const PREPARE_SLICE_MS = 8;
// A scroll by hand this recent is still going on: the paragraph after the next one brings the text back.
const HAND_REST_MS = 1500;
const TOP = { block: 0, sentence: 0 };
const LAST = { block: Infinity, sentence: Infinity };

const nextTurn = () => new Promise((resolve) => {
  setTimeout(resolve);
});

/** Turns a point or a place of the reader into a place in the blocks. */
function placeFor(blocks, from) {
  if (!from) return TOP;
  if (from.exact) return sentenceAt(blocks, from.node, from.offset) ?? LAST;
  if (from.node) return sentenceFrom(blocks, from.node, from.offset) ?? TOP;
  return placeOfLine(blocks, from);
}

/**
 * One document read aloud at a time: the player, what it reads, the highlight, the bar, the media keys, and what the
 * reader of the tab has to hear about it.
 */
class SpeechSession {
  #engine;
  #player;
  #bar;
  #media;
  #highlighter = createHighlighter();
  #invoke;
  #save;
  #isInFront;
  #nameOf;
  #showMessage;
  #showVoiceHelp;
  #showEntry;
  #onReading;
  #sourceMode;
  /** The tab being read, from the moment it was asked for. */
  #entry = null;
  #blocks = [];
  #lang = null;
  #voices = [];
  /** The voices ticked "also in other texts" in the Voices panel, as they are now. */
  #everywhere;
  #voiceId = null;
  /** The voice is the one the book brings with it, which reads its recordings and not its sentences. */
  #narrated = false;
  #savedVoices = {};
  #following = true;
  /** Whether the bar and the audio of the media keys are out, which a reading that never began does not reach. */
  #shown = false;
  /** Bumped to drop a change under way: whatever waits on a reader or the state checks it when it comes back. */
  #run = 0;
  /** The player is between two documents, which its own state cannot tell from having stopped. */
  #switching = false;
  /** The state before the end of a section. In a pause the next one is not to make a sound. */
  #wasPaused = false;
  /** The tab that was read to its end: to start it again is to start from the top. */
  #finished = null;
  /** The text on screen is being translated, and the voice waits for it. */
  #waiting = false;
  #tabVoices = new WeakMap();
  #watched = new WeakSet();
  /** Whether this reading already said that the downloaded voice could not read. */
  #toldFallback = false;
  /** Lists the voices: injected by tests, every engine of the app otherwise. */
  #listVoices;
  /** Whether the word being said is marked, as the options say now. */
  #wordsOn;
  /** Whether the reading stops at the end of a chapter, as the options say now. */
  #stopsAtChapter;
  /** Whether a new paragraph brings the text back to the voice after a scroll by hand, as the options say now. */
  #followsParagraph;
  #now;
  /** When the text was last moved by hand, and the paragraph the voice was last in. */
  #handAt = -Infinity;
  #block = null;
  /** Gives the keys back to the text, after a menu of the bar. */
  #refocus;
  /** The sleep timer chosen: minutes, `SLEEP_AT_CHAPTER` or null. */
  #sleep = null;
  #sleepTimer = createSleepTimer({ onTick: () => this.#bar.showSleep?.(this.#sleepView()), onEnd: () => this.#sleepOver() });
  /** The timer ended between two sections: the next one is not to make a sound. */
  #sleepDue = false;
  /** One reading ends for another to start, and the timer goes on with it. */
  #restarting = false;

  constructor({
    engine = null,
    sleep,
    makeBar = createSpeechBar,
    makeMedia = createMediaKeys,
    invoke,
    save,
    isInFront,
    nameOf,
    showMessage,
    showVoiceHelp,
    showVoices = null,
    showEntry = () => {},
    onReading = () => {},
    sourceMode,
    edgeOn = () => false,
    wordsOn = () => true,
    stopsAtChapter = () => false,
    followsParagraph = () => true,
    now = () => Date.now(),
    refocus = () => {},
    soundOf = () => 'natural',
    everywhere = () => [],
  }) {
    this.#everywhere = everywhere;
    this.#wordsOn = wordsOn;
    this.#stopsAtChapter = stopsAtChapter;
    this.#followsParagraph = followsParagraph;
    this.#now = now;
    this.#refocus = refocus;
    const web = new WebSpeechEngine();
    this.#engine = engine ?? new RoutedEngine({
      web, audio: new AudioEngine({ invoke, sound: soundOf }), narration: new NarrationEngine(),
    });
    this.#listVoices = engine ? () => engine.voices() : () => listVoices({ web, invoke, edgeOn: edgeOn() });
    if ('onLiveError' in this.#engine) this.#engine.onLiveError = (options, error) => this.#liveFailed(options, error);
    this.#invoke = invoke;
    this.#save = save;
    this.#isInFront = isInFront;
    this.#nameOf = nameOf;
    this.#showMessage = showMessage;
    this.#showVoiceHelp = showVoiceHelp;
    this.#showEntry = showEntry;
    this.#onReading = onReading;
    this.#sourceMode = sourceMode;
    this.#player = new SpeechPlayer({
      engine: this.#engine,
      sleep,
      onSentence: (at, sentence) => this.#onSentence(at, sentence),
      onWord: (at, word) => this.#onWord(at, word),
      onState: (state, detail) => this.#onState(state, detail),
      pausesBefore: (place) => this.#minds() && this.#stopsHere(this.#startsChapter(place)),
      onError: (code) => this.#onError(code),
    });
    this.#media = makeMedia({ onPress: (action) => this.command(action) });
    this.#bar = makeBar({
      onCommand: (action) => this.command(action),
      onVoice: (voiceId) => this.#chooseVoice(voiceId),
      onRate: (rate) => this.active() && this.#setRate(rate),
      onVolume: (volume) => this.active() && this.#setVolume(volume),
      onMoreVoices: showVoices,
      onSleep: (choice) => this.#chooseSleep(choice),
    });
  }

  /** The sound of the voices of the app changed in the options: the sentence being said takes it. */
  soundChanged() {
    this.#engine.resound?.();
  }

  /** What a test run needs to reach. */
  get engine() {
    return this.#engine;
  }

  /** @returns {boolean} Whether a tab is being read, even in a pause. */
  active() {
    return this.#entry !== null;
  }

  /** Reads the tab from where its reader is. A tab already being read goes on. */
  async start(entry) {
    if (!entry?.reader) return;
    if (this.#entry === entry) {
      this.#player.resume();
      return;
    }
    const from = this.#finished === entry ? null : entry.reader.speechStart();
    await this.#begin(entry, from);
  }

  /** @param {{node: Node, offset: number}|null} point Where the reader asked to read from. */
  async readFrom(entry, point) {
    if (!entry?.reader) return;
    const from = point && { ...point, exact: true };
    if (this.#entry === entry && !this.#switching) this.#moveVoice(() => this.#player.jumpTo(placeFor(this.#blocks, from)));
    else await this.#begin(entry, from);
  }

  /** The same from a point of the window of `doc`, which the menu of the text remembers. */
  readFromScreen(entry, doc, x, y) {
    return this.readFrom(entry, caretAt(doc, x, y));
  }

  stop() {
    this.#run += 1;
    this.#switching = false;
    this.#waiting = false;
    if (this.#player.state !== STATE_IDLE) this.#player.stop();
    if (this.#entry) this.#closeReading();
  }

  /** @param {string} action A name from `core/keys.js`, or `speech.stop` or `speech.follow` from the bar. */
  command(action) {
    // A wait for a translation can last a chapter: it can always be stopped.
    const stopping = this.#waiting && (action === 'speech.stop' || action === 'speech.toggle');
    if (!this.active() || (this.#switching && !stopping)) return;
    if (stopping) {
      this.stop();
      return;
    }
    const player = this.#player;
    const commands = {
      'speech.toggle': () => (player.state === STATE_PLAYING ? player.pause() : player.resume()),
      'speech.stop': () => this.stop(),
      'speech.nextSentence': () => this.#moveVoice(() => player.nextSentence()),
      'speech.prevSentence': () => this.#moveVoice(() => player.prevSentence()),
      'speech.nextBlock': () => this.#moveVoice(() => player.nextBlock()),
      'speech.prevBlock': () => this.#moveVoice(() => player.prevBlock()),
      'speech.nextSection': () => this.#moveVoice(() => player.nextSection()),
      'speech.prevSection': () => this.#moveVoice(() => this.#prevSection()),
      'speech.faster': () => this.#setRate(nextRate(player.rate, player.rates)),
      'speech.slower': () => this.#setRate(prevRate(player.rate, player.rates)),
      'speech.follow': () => this.#follow(),
      'speech.goToTab': () => this.#showEntry(this.#entry),
    };
    commands[action]?.();
  }

  /** @param {string} action What a media key pressed in this page means. Windows may also tell, as an action. */
  pressKey(action) {
    this.#media.pressKey(action);
  }

  /** While reading, a click on a sentence goes there. Otherwise a click makes no sound. */
  textClicked(entry, event) {
    if (this.#entry !== entry || this.#switching) return;
    if (event.defaultPrevented || event.target.closest(LINK)) return;
    const doc = event.target.ownerDocument;
    if (doc.getSelection?.()?.isCollapsed === false) return;
    const caret = caretAt(doc, event.clientX, event.clientY);
    const place = caret && sentenceAt(this.#blocks, caret.node, caret.offset);
    if (place) this.#moveVoice(() => this.#player.jumpTo(place));
  }

  tabClosed(entry) {
    if (this.#entry === entry) this.stop();
  }

  /** A tab in the back has no layout to scroll, so the text catches up when it comes to the front. */
  tabShown(entry) {
    if (this.#entry === entry && this.#following && !this.#switching) this.#tellReader(this.#player.current);
    if (this.#shown) this.#draw();
  }

  /** @returns {object|null} The tab being read. */
  reading() {
    return this.#entry;
  }

  /**
   * The reader of the tab went somewhere on purpose, or is a new one for a file that changed. The voice goes along, and
   * in a pause it stays silent.
   */
  async readerMoved(entry) {
    if (this.#entry === entry) await this.#readHere();
  }

  /** Takes the reader of the tab somewhere with `move`, and the voice there with it if it is reading that tab. */
  async moveReader(entry, move) {
    if (this.#entry !== entry) {
      await move();
      return;
    }
    // The section on its way says so when it loads, before it is at its place: the voice waits for the move to end.
    const run = ++this.#run;
    this.#switching = true;
    await this.#moved(move);
    if (run === this.#run) await this.#readHere();
  }

  /** The default voice of a language was chosen. A tab that chose its own keeps it. */
  defaultVoiceChanged(language, voiceId) {
    this.#savedVoices[language] = voiceId;
    // a voice cleared (the language chooses by itself again) leaves the reading on the voice it has
    if (!voiceId) return;
    if (!this.active() || parseLangTag(this.#lang).language !== language || this.#tabVoices.has(this.#entry)) return;
    if (!this.#narrated) this.#useVoice(voiceId);
  }

  /**
   * A voice was just downloaded. It becomes the voice of its language, unless the reader already chose one by hand:
   * the state keeps a voice only once someone chose it.
   * @returns {Promise<boolean>} Whether it did.
   */
  async voiceInstalled(language, voiceId) {
    // The bar offers it at once, whether or not it becomes the voice of its language.
    await this.voicesChanged();
    const { voices } = await this.#invoke('state_get');
    if (voices?.[language]) return false;
    await this.#invoke('state_set_voice', { lang: language, voiceId });
    this.defaultVoiceChanged(language, voiceId);
    return true;
  }

  /** The voices on this PC changed (one downloaded, deleted or mixed): while it reads, the bar offers them as they are. */
  async voicesChanged() {
    if (!this.active()) return;
    this.#voices = await this.#listVoices().catch(() => this.#voices);
    this.#draw();
  }

  /** Draws the bar again, in the language the interface has now. */
  redraw() {
    if (this.active()) this.#draw();
  }

  /** Only the report of the tabs asks: what a test checks, from the page itself. */
  report(entry) {
    if (!entry || this.#entry !== entry) return null;
    const { block, sentence } = this.#player.current;
    const window = this.#blocks[block]?.sentences[sentence]?.start?.node.ownerDocument.defaultView;
    const highlight = window?.CSS.highlights.get(HIGHLIGHT_NAME);
    const word = window?.CSS.highlights.get(WORD_HIGHLIGHT_NAME);
    return {
      state: this.#player.state,
      current: { block, sentence },
      sentence: this.#blocks[block]?.sentences[sentence]?.text ?? null,
      blocks: this.#blocks.length,
      lang: this.#lang,
      voice: this.#voiceId,
      rate: this.#player.rate,
      rates: this.#player.rates,
      volume: this.#player.volume,
      following: this.#following,
      audioPlaying: this.#media.audioPlaying(),
      highlight: highlight ? [...(highlight.ranges ?? highlight)].map(String) : [],
      word: word ? [...(word.ranges ?? word)].map(String) : [],
    };
  }

  async #begin(entry, from, { silent = false } = {}) {
    this.#restarting = true;
    this.stop();
    this.#restarting = false;
    const run = this.#run;
    this.#entry = entry;
    this.#finished = null;
    this.#following = true;
    this.#toldFallback = false;
    this.#lang = null;
    this.#switching = true;
    this.#watch(entry.reader);
    const { voices: saved, options } = await this.#invoke('state_get');
    if (run !== this.#run) return;
    this.#savedVoices = { ...saved };
    this.#player.setRate(options?.[OPTION_RATE]);
    this.#player.setVolume(options?.[OPTION_VOLUME]);
    const voices = await this.#listVoices().catch(() => []);
    if (run !== this.#run) return;
    this.#voices = voices;
    // Whoever recorded the book reads it, unless another voice was chosen for it.
    this.#narrated = Boolean(entry.reader.narration) && (this.#tabVoices.get(entry) ?? BOOK_VOICE) === BOOK_VOICE;
    await this.#loadSection(run, from, { silent });
  }

  /** The book switched between its language and its translation: the reading starts again, in the other one. */
  async #languageChanged() {
    const entry = this.#entry;
    const silent = this.#player.state === STATE_PAUSED;
    await this.#begin(entry, entry.reader.speechStart(), { silent });
  }

  /** Waits until the reader has the text on screen in the language to read; the bar says so if it takes a while. */
  async #ready(reader, run) {
    if (!reader.speechReady) return true;
    let settled = false;
    const ready = Promise.resolve(reader.speechReady()).catch((error) => console.warn(error)).finally(() => {
      settled = true;
    });
    await Promise.race([ready, nextTurn()]);
    if (!settled && run === this.#run) {
      this.#waiting = true;
      this.#draw();
      await ready;
      this.#waiting = false;
    }
    await ready;
    return run === this.#run;
  }

  /**
   * Puts the sections on screen through the player, from the first with something to read, and starts or parks.
   * `parks` is asked once the text is there.
   */
  async #loadSection(run, from, { silent = false, sameLanguage = false, parks = () => false } = {}) {
    const { reader } = this.#entry;
    let found = await this.#extract(reader, run);
    while (found && found.blocks.length === 0) {
      const more = await this.#moved(() => reader.nextSpeechSection());
      if (run !== this.#run) return;
      if (!more) {
        this.#fail(more === null ? t('speech.sectionError') : t('speech.nothingToRead'));
        return;
      }
      found = await this.#extract(reader, run);
    }
    if (!found) return;
    const { blocks, lang } = found;
    if (!sameLanguage && !this.#pickVoice(lang)) return;
    this.#blocks = blocks;
    this.#player.load(blocks, placeFor(blocks, from));
    this.#switching = false;
    const parked = silent || parks() || this.#sleepDue;
    this.#sleepDue = false;
    if (parked) this.#player.park();
    else this.#player.play();
  }

  /** @returns {Promise<{blocks: object[], lang: string}|null>} `null` if the change under way was dropped. */
  async #extract(reader, run) {
    if (!(await this.#ready(reader, run))) return null;
    const roots = await reader.speechRoots();
    if (run !== this.#run) return null;
    // The voice will need the next chapter: a book being translated does it before the rest.
    const last = roots.at(-1)?.section;
    if (Number.isInteger(last)) reader.translation?.want?.(last + 1);
    const text = roots.map(({ root }) => root.textContent).join('\n');
    const lang = this.#lang ?? (parseLangTag(reader.lang).language ? reader.lang : detectLang(text)) ?? getLang();
    const options = { sourceMode: this.#sourceMode(), lang };
    if (this.#narrated) {
      const blocks = await this.#recorded(reader, roots, lang);
      return run === this.#run ? { blocks, lang } : null;
    }
    const blocks = [];
    let sliceEnd = performance.now() + PREPARE_SLICE_MS;
    for (const { root } of roots) {
      if (performance.now() >= sliceEnd) {
        await nextTurn();
        if (run !== this.#run) return null;
        sliceEnd = performance.now() + PREPARE_SLICE_MS;
      }
      blocks.push(...extractBlocks(root, options));
    }
    return { blocks, lang };
  }

  /** What the recordings read of the pages on screen. A page without one has nothing to read: the reading goes past it. */
  async #recorded(reader, roots, lang) {
    const pages = await Promise.all(roots.map(async ({ root, section }) => {
      try {
        return narratedBlocks(root, await (reader.narration?.clips(section) ?? []), { lang });
      } catch (error) {
        console.warn(error);
        return [];
      }
    }));
    return pages.flat();
  }

  /** @returns {Promise<boolean|null>} What the move answered; `null` if it failed. */
  async #moved(move) {
    try {
      return await move();
    } catch (error) {
      console.warn(error);
      return null;
    }
  }

  /** @returns {boolean} Whether a voice was found. Without one the reading ends with a way to get one. */
  #pickVoice(lang) {
    if (this.#narrated) {
      this.#lang = lang;
      this.#voiceId = BOOK_VOICE;
      this.#player.setLang(lang);
      this.#player.setVoice(BOOK_VOICE);
      return true;
    }
    const language = parseLangTag(lang).language;
    const ofLanguage = this.#voices.filter((voice) => parseLangTag(voice.lang).language === language);
    const wanted = [this.#tabVoices.get(this.#entry), this.#savedVoices[language]];
    // a voice of another language holds while it is ticked "also in other texts"
    const everywhere = this.#everywhere();
    const known = wanted.find((id) => usableVoice(id, this.#voices, lang, everywhere));
    if (ofLanguage.length === 0 && !known) {
      this.stop();
      this.#showVoiceHelp(languageName(language));
      return false;
    }
    // a downloaded voice no longer there at all; one there but no longer ticked is simply not chosen
    const lost = !known && wanted.find((id) => isDownloaded(id) && !this.#voices.some((voice) => voice.id === id));
    const windows = ofLanguage.filter((voice) => engineOf(voice.id) === 'sapi');
    this.#lang = lang;
    // A downloaded voice that is gone hands over to Windows, which every PC has, rather than to another download.
    this.#voiceId = known ?? (lost && closestVoice(windows, lang)?.id) ?? closestVoice(ofLanguage, lang).id;
    if (lost) this.#tellFallback('speech.offlineFallback');
    this.#player.setLang(lang);
    this.#player.setVoice(this.#voiceId);
    return true;
  }

  /** `reason` is what the engine said went wrong, in its own words: shown as it is, so that it can be reported. */
  #tellFallback(key, { always = false, reason = null } = {}) {
    if (this.#toldFallback && !always) return;
    this.#toldFallback = true;
    this.#showMessage(reason ? `${t(key)} (${reason})` : t(key));
  }

  /**
   * A voice of the app failed on a sentence: the reading goes on with an offline voice of the language, for the rest
   * of this reading. After Edge that is a downloaded voice if there is one, after Piper or Kokoro a voice of Windows.
   * @returns {boolean} Whether another voice took over.
   */
  #liveFailed({ voiceId }, error = null) {
    if (!this.active() || this.#switching || voiceId !== this.#voiceId) return false;
    const failed = engineOf(voiceId);
    if (failed === 'sapi') return false;
    if (failed === 'book') {
      this.#tellFallback('speech.bookVoiceFailed', { always: true });
      this.#changeNarrated(false, () => {
        if (this.#pickVoice(this.#lang)) this.#tabVoices.set(this.#entry, this.#voiceId);
      });
      return true;
    }
    const language = parseLangTag(this.#lang).language;
    const ofLanguage = this.#voices.filter((voice) => parseLangTag(voice.lang).language === language);
    const offline = (kept) => ofLanguage.filter((voice) => kept(voice.id));
    const windows = offline((id) => engineOf(id) === 'sapi');
    const choices = failed === 'edge' ? [offline(isDownloaded), windows] : [windows];
    const saved = this.#savedVoices[language];
    const replacement = choices
      .map((voices) => voices.find((voice) => voice.id === saved) ?? closestVoice(voices, this.#lang))
      .find(Boolean);
    if (!replacement) return false;
    const reason = typeof error?.message === 'string' && error.message ? error.message : null;
    if (failed === 'edge') this.#tellFallback('speech.edgeFailed', { always: true, reason });
    else this.#tellFallback('speech.offlineFallback', { reason });
    this.#voiceId = replacement.id;
    this.#player.setVoice(replacement.id);
    this.#draw();
    return true;
  }

  #fail(message) {
    this.stop();
    this.#showMessage(message);
  }

  /** Between the recordings of the book and a voice that reads its text: what there is to say is not the same. */
  #changeNarrated(narrated, chooseVoice) {
    const reading = this.#readHere({ exact: true });
    // What it was saying belongs to the other one. The reading is on its way to its new place, so this does not end it.
    this.#player.stop();
    this.#narrated = narrated;
    chooseVoice();
    return reading;
  }

  /** @param {{exact?: boolean}} [how] `exact`: from the sentence around the place, and not the next one to start. */
  async #readHere({ exact = false } = {}) {
    const entry = this.#entry;
    const run = ++this.#run;
    const silent = this.#player.state === STATE_PAUSED;
    const start = entry.reader.speechStart();
    const from = exact && start?.node ? { ...start, exact } : start;
    this.#switching = true;
    this.#following = true;
    this.#watch(entry.reader);
    await this.#loadSection(run, from, { silent, sameLanguage: true });
  }

  /** @returns {import('./chapters.js').ChapterPlace|null} Where a place is in the contents of a book, if it has them. */
  #chapterOf({ block, sentence }) {
    const range = sentenceRange(this.#blocks[block].sentences[sentence]);
    return (range && this.#entry.reader.chapterAt?.(range)) ?? null;
  }

  #startsChapter(next) {
    return startsChapter(this.#blocks, next.block, { from: this.#chapterOf(this.#player.current), to: this.#chapterOf(next) });
  }

  /** Whether the end of a chapter matters: to the options, or to the timer. */
  #minds() {
    return this.#stopsAtChapter() || this.#sleep === SLEEP_AT_CHAPTER;
  }

  /** The timer that waits for the end of a chapter is over with the first. */
  #stopsHere(chapterOver) {
    if (chapterOver && this.#sleep === SLEEP_AT_CHAPTER) this.#sleep = null;
    return chapterOver;
  }

  #sleepView() {
    return this.#sleep === null ? null : { chosen: this.#sleep, left: this.#sleepTimer.minutesLeft() };
  }

  #chooseSleep(choice) {
    this.#refocus();
    if (!this.active()) return;
    this.#sleep = choice;
    this.#sleepDue = false;
    this.#sleepTimer.set(choice === SLEEP_AT_CHAPTER ? null : choice);
    if (this.#player.state === STATE_PLAYING) this.#sleepTimer.run();
    this.#bar.showSleep?.(this.#sleepView());
  }

  #sleepOver() {
    this.#sleep = null;
    this.#showMessage(t('sleep.ended'));
    if (this.#switching) {
      this.#sleepDue = true;
      this.#draw();
    } else this.#player.pause();
  }

  /** @param {boolean} readThrough The voice got to the end of the section by itself: a move past it never stops. */
  async #nextSection(readThrough) {
    const entry = this.#entry;
    const silent = this.#wasPaused;
    const run = ++this.#run;
    let parks;
    if (readThrough && this.#minds()) {
      const last = this.#player.current;
      const left = { afterHeading: this.#blocks[last.block].kind === 'heading', from: this.#chapterOf(last) };
      parks = () => this.#stopsHere(sectionStartsChapter(this.#blocks, { ...left, to: this.#chapterOf(this.#player.current) }));
    }
    this.#switching = true;
    const more = await this.#moved(() => entry.reader.nextSpeechSection());
    if (run !== this.#run) return;
    if (more === null) {
      this.#fail(t('speech.sectionError'));
    } else if (more) {
      // The section came on screen at the sentence, wherever the reader had scrolled in the one before.
      this.#following = true;
      await this.#loadSection(run, null, { silent, sameLanguage: true, parks });
    } else {
      this.stop();
      this.#finished = entry;
    }
  }

  /** At the start of a section of a book, what is before it is its last section. */
  async #prevSection() {
    const { block, sentence } = this.#player.current;
    if (block !== TOP.block || sentence !== TOP.sentence) {
      this.#player.prevSection();
      return;
    }
    const entry = this.#entry;
    const silent = this.#player.state === STATE_PAUSED;
    const run = ++this.#run;
    this.#switching = true;
    const moved = await this.#moved(() => entry.reader.prevSpeechSection());
    if (run !== this.#run) return;
    if (moved === null) this.#fail(t('speech.sectionError'));
    else if (moved) await this.#loadSection(run, null, { silent, sameLanguage: true });
    else {
      this.#switching = false;
      this.#player.prevSection();
    }
  }

  #watch(reader) {
    if (this.#watched.has(reader)) return;
    this.#watched.add(reader);
    reader.onHandMove(() => this.#handMoved(reader));
    reader.onSectionShown?.(() => {
      if (this.#entry?.reader === reader && !this.#switching) this.#readHere();
    });
    reader.translation?.onChange?.(() => {
      if (this.#entry?.reader === reader) this.#languageChanged();
    });
  }

  #handMoved(reader) {
    if (this.#entry?.reader !== reader) return;
    this.#handAt = this.#now();
    if (!this.#following) return;
    this.#following = false;
    this.#draw();
  }

  /** A move of the voice asked by hand: the reader wants to see where it goes, even after scrolling away. */
  #moveVoice(move) {
    if (!this.#following) {
      this.#following = true;
      this.#draw();
    }
    move();
  }

  #follow() {
    this.#following = true;
    this.#draw();
    this.#tellReader(this.#player.current);
  }

  /**
   * With the option on, the voice reading on into a new paragraph brings the text back to it after a scroll by hand,
   * unless the hand is still at it: then it waits for the paragraph after.
   */
  #catchUp(block) {
    const moved = block !== this.#block;
    this.#block = block;
    if (!moved || this.#following || !this.#followsParagraph()) return;
    if (this.#player.state !== STATE_PLAYING || this.#now() - this.#handAt < HAND_REST_MS) return;
    this.#following = true;
    this.#draw();
  }

  #setRate(rate) {
    this.#player.setRate(rate);
    this.#invoke('state_set_option', { name: OPTION_RATE, value: this.#player.rate });
    this.#draw();
  }

  #setVolume(volume) {
    this.#player.setVolume(volume);
    this.#invoke('state_set_option', { name: OPTION_VOLUME, value: this.#player.volume });
    this.#draw();
  }

  /** The voices the bar offers; the one reading stays among them while it reads, even if no longer ticked. */
  #barVoices(language) {
    const { own, others } = barVoices(this.#voices, this.#lang, this.#everywhere());
    const reading = this.#voices.find((voice) => voice.id === this.#voiceId);
    const listed = reading && (own.includes(reading) || others.includes(reading));
    const ofBook = this.#entry.reader.narration ? [{ id: BOOK_VOICE, name: t('speech.bookVoice'), lang: this.#lang }] : [];
    return { own: [...ofBook, ...own], others: reading && !listed ? [...others, reading] : others, lang: language };
  }

  #chooseVoice(voiceId) {
    this.#tabVoices.set(this.#entry, voiceId);
    if (voiceId === BOOK_VOICE) {
      if (!this.#narrated) this.#changeNarrated(true, () => this.#pickVoice(this.#lang));
      return;
    }
    this.#savedVoices[parseLangTag(this.#lang).language] = voiceId;
    this.#invoke('state_set_voice', { lang: parseLangTag(this.#lang).language, voiceId });
    if (this.#narrated) this.#changeNarrated(false, () => this.#useVoice(voiceId));
    else this.#useVoice(voiceId);
  }

  #useVoice(voiceId) {
    this.#voiceId = voiceId;
    this.#player.setVoice(voiceId);
    this.#draw();
  }

  #tellReader(place) {
    const { block, sentence } = place;
    const range = sentenceRange(this.#blocks[block].sentences[sentence]);
    const follow = this.#following && this.#isInFront(this.#entry);
    this.#entry.reader.speakAt({ range, ...lineOfPlace(this.#blocks, place), follow });
    return range;
  }

  #onSentence(place) {
    // The text is on its way out: the sentence said meanwhile is nowhere in the one that comes.
    if (this.#switching) return;
    this.#catchUp(place.block);
    const range = this.#tellReader(place);
    if (range) this.#highlighter.show(range);
    else this.#highlighter.clear();
    this.#save(this.#entry);
  }

  /** The word being said is marked over the tint of its sentence; a word that is not on the page leaves only the tint. */
  #onWord({ block, sentence }, word) {
    const range = word && this.#wordsOn() ? wordRange(this.#blocks[block]?.sentences[sentence], word.start, word.end) : null;
    if (range) this.#highlighter.showWord(range);
    else this.#highlighter.clearWord();
  }

  #onState(state, { readThrough = false } = {}) {
    if (this.#switching) return;
    if (state === STATE_PLAYING) {
      this.#wasPaused = false;
      this.#sleepTimer.run();
      this.#media.playing(this.#nameOf(this.#entry));
      this.#draw();
    } else if (state === STATE_PAUSED) {
      this.#wasPaused = true;
      this.#sleepTimer.hold();
      this.#media.paused();
      this.#draw();
    } else if (state === STATE_ENDED) {
      this.#nextSection(readThrough);
    } else if (state === STATE_IDLE && this.#entry) {
      this.#closeReading();
    }
  }

  #onError(code) {
    if (code === ERROR_ENGINE) this.#showMessage(t('speech.error'));
  }

  #closeReading() {
    const entry = this.#entry;
    this.#entry = null;
    this.#blocks = [];
    this.#run += 1;
    this.#sleepTimer.hold();
    this.#engine.release?.();
    if (!this.#restarting) {
      this.#sleep = null;
      this.#sleepDue = false;
      this.#sleepTimer.set(null);
    }
    this.#highlighter.clear();
    if (this.#shown) {
      this.#media.stopped();
      this.#bar.hide();
    }
    this.#shown = false;
    this.#onReading(null);
    entry.reader?.speechStopped();
  }

  #draw() {
    const language = parseLangTag(this.#lang).language;
    this.#shown = true;
    this.#bar.show({
      name: this.#nameOf(this.#entry),
      playing: this.#player.state === STATE_PLAYING,
      rate: this.#player.rate,
      rates: this.#player.rates,
      volume: this.#player.volume,
      voices: this.#barVoices(language),
      voiceId: this.#voiceId,
      following: this.#following,
      elsewhere: !this.#isInFront(this.#entry),
      waiting: this.#waiting,
      sleep: this.#sleepView(),
    });
    this.#onReading(this.#entry);
  }
}

/** @returns {SpeechSession} */
export const createSession = (parts) => new SpeechSession(parts);
