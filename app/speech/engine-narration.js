// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * SpeechEngine for the recordings of a book: `speak` plays the clip it is given, whatever the text. Clips one after the
 * other in the same file play without a break, with the pauses the reader of the book made.
 */

/** The recording goes on this long after a clip, for the next one to take it up. */
const LINGER_MS = 80;
// The next clip can start a little later than this one ends, and a timer is never exact.
const LATE_SECONDS = 0.3;
const GAP_SECONDS = 1.5;
/** How near its end a clip counts as over. */
const SLACK_SECONDS = 0.01;
const SHORTEST_WAIT_MS = 5;

const HAS_METADATA = 1;

const defaultTimers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (timer) => clearTimeout(timer),
};

export class NarrationEngine {
  #makeAudio;
  #urls;
  #timers;
  #audio = null;
  /** The recording the audio has now, and its address. */
  #source = null;
  #url = null;
  #play = null;
  #timer = null;
  #lingering = null;
  /** Where a clip was stopped: after a pause it goes on from there. */
  #left = null;
  #rate = 1;
  #volume = 1;
  /** How loud a test run speaks, whatever the reader chose. Nothing else ever sets it. */
  volume = null;

  constructor({ makeAudio = () => new Audio(), urls = URL, timers = defaultTimers } = {}) {
    this.#makeAudio = makeAudio;
    this.#urls = urls;
    this.#timers = timers;
  }

  /** @param {{clip?: import('../readers/narration.js').Clip, resumed?: boolean}} options `resumed`: after a pause. */
  speak(text, { clip = null, rate = 1, volume = 1, resumed = false } = {}) {
    this.#settle('stopped');
    this.#rate = rate;
    this.#volume = volume;
    this.#timers.clear(this.#lingering);
    if (!clip) return Promise.resolve('error');
    const from = resumed && this.#left?.clip === clip ? this.#left.at : clip.begin;
    this.#left = null;
    return new Promise((resolve) => {
      const play = { clip, resolve };
      this.#play = play;
      this.#begin(play, from).catch((error) => {
        if (this.#play !== play) return;
        console.warn(error);
        this.#settle('error');
      });
    });
  }

  stop() {
    if (this.#play && this.#audio) this.#left = { clip: this.#play.clip, at: this.#audio.currentTime };
    this.#timers.clear(this.#lingering);
    this.#audio?.pause();
    this.#settle('stopped');
  }

  setRate(rate) {
    this.#rate = rate;
    if (this.#audio) this.#audio.playbackRate = rate;
    if (this.#play) this.#waitForEnd(this.#play);
  }

  setVolume(volume) {
    this.#volume = volume;
    if (this.#audio) this.#audio.volume = this.volume ?? volume;
  }

  /** A recording can be large: it goes as soon as nothing is read from it. */
  release() {
    this.stop();
    this.#left = null;
    this.#close();
  }

  #close() {
    if (this.#audio) {
      this.#audio.pause();
      this.#audio.removeAttribute('src');
      this.#urls.revokeObjectURL(this.#url);
    }
    this.#audio = null;
    this.#source = null;
  }

  #settle(outcome) {
    const play = this.#play;
    if (!play) return;
    this.#play = null;
    this.#timers.clear(this.#timer);
    play.resolve(outcome);
  }

  async #begin(play, from) {
    const { source } = play.clip;
    if (this.#source !== source) {
      this.#close();
      const blob = await source.load();
      if (this.#play !== play) return;
      await this.#open(source, blob);
      if (this.#play !== play) return;
    }
    const audio = this.#audio;
    const ahead = from - audio.currentTime;
    const goesOn = !audio.paused && ahead > -LATE_SECONDS && ahead < GAP_SECONDS;
    if (!goesOn) audio.currentTime = from;
    audio.playbackRate = this.#rate;
    this.setVolume(this.#volume);
    if (audio.paused) await audio.play();
    if (this.#play === play) this.#waitForEnd(play);
  }

  async #open(source, blob) {
    const audio = this.#makeAudio();
    this.#audio = audio;
    this.#source = source;
    this.#url = this.#urls.createObjectURL(blob);
    audio.addEventListener('ended', () => {
      if (this.#audio === audio) this.#settle('end');
    });
    const ready = new Promise((resolve, reject) => {
      audio.addEventListener('loadedmetadata', resolve, { once: true });
      audio.addEventListener('error', () => {
        reject(new Error('the recording cannot be played'));
        if (this.#audio !== audio) return;
        this.#close();
        this.#settle('error');
      });
    });
    audio.src = this.#url;
    if (audio.readyState < HAS_METADATA) await ready;
    else ready.catch(() => {});
  }

  /** Against the clock of the recording: it can stall, and its speed can change. */
  #waitForEnd(play) {
    this.#timers.clear(this.#timer);
    const { end } = play.clip;
    if (end === null || !this.#audio) return;
    const left = end - this.#audio.currentTime;
    if (left <= SLACK_SECONDS) {
      this.#lingering = this.#timers.set(() => this.#audio?.pause(), LINGER_MS);
      this.#settle('end');
      return;
    }
    this.#timer = this.#timers.set(() => {
      if (this.#play === play) this.#waitForEnd(play);
    }, Math.max((left / this.#rate) * 1000, SHORTEST_WAIT_MS));
  }
}
