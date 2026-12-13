// SPDX-License-Identifier: GPL-3.0-or-later
// Loads with the first reading, never with the first frame.
import { t } from '../core/i18n.js';
import { icon, named } from './icons.js';
import { shortVoiceName } from './voice-name.js';
import { languageName } from '../speech/engine-web.js';
import { parseLangTag } from '../speech/lang.js';

const BAR_ID = 'speechbar';
const TOGGLE = 'speech.toggle';
const FOLLOW = 'speech.follow';
const GO_TO_TAB = 'speech.goToTab';

// Each one in the order of the bar: its action, what it shows, the name of its text, and its key.
const TRANSPORT = [
  ['speech.prevSentence', 'prev', 'speech.prevSentence', '←'],
  [TOGGLE, 'pause', null, 'Space'],
  ['speech.nextSentence', 'next', 'speech.nextSentence', '→'],
];
const RATE = [
  ['speech.slower', 'slower', 'speech.slower', '-'],
  ['speech.faster', 'faster', 'speech.faster', '+'],
];
const STOP = ['speech.stop', 'stop', 'speech.stop', null];
/** The value of the last entry of the list of voices, which opens the voice manager. */
const MORE_VOICES = '#more';
// The speeds offered with one click, where the voice has them.
const PRESET_RATES = [1, 1.5, 2, 2.5, 3, 3.5, 4];
const PERCENT = 100;
const VOLUME_STEP = 5;
const EDGE_PX = 8;
/** The minutes offered, and the timer that waits for the chapter to end. */
const SLEEP_MINUTES = [5, 10, 15, 30, 60];
export const SLEEP_AT_CHAPTER = 'chapter';
const MENU_GAP_PX = 8;

const made = (tag, className, text) => {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
};

/** The arrows and space stay with the text: a button pressed with the mouse must not keep the focus. */
const keepFocusOnText = (event) => event.preventDefault();

/**
 * Speed and volume, over the bar, opened from the speed or the volume button. It leaves with the focus.
 * @param {{onRate: (rate: number) => void, onVolume: (volume: number) => void}} handlers
 */
function createSoundPanel({ onRate, onVolume }) {
  const panel = made('div', 'speech-sound');
  panel.setAttribute('role', 'dialog');
  panel.hidden = true;
  let rates = [];
  let rate = 1;

  const row = (labelKey) => {
    const line = made('div', 'sound-row');
    const label = made('span', 'sound-label');
    const value = made('output', 'sound-value');
    line.append(label, value);
    return { line, label, value, labelKey };
  };
  const speedRow = row('speech.speed');
  const speed = made('input', 'sound-speed');
  speed.setAttribute('type', 'range');
  speed.setAttribute('min', '0');
  speed.setAttribute('step', '1');
  const presets = made('div', 'sound-presets');
  const volumeRow = row('speech.volume');
  const volume = made('input', 'sound-volume');
  volume.setAttribute('type', 'range');
  volume.setAttribute('min', '0');
  volume.setAttribute('max', String(PERCENT));
  volume.setAttribute('step', String(VOLUME_STEP));
  panel.append(speedRow.line, speed, presets, volumeRow.line, volume);

  const rateText = (value) => t('speech.rate', { rate: value });
  const volumeText = (value) => t('speech.volumeValue', { value });
  speed.addEventListener('input', () => {
    speedRow.value.textContent = rateText(rates[Number(speed.value)]);
  });
  speed.addEventListener('change', () => onRate(rates[Number(speed.value)]));
  volume.addEventListener('input', () => {
    volumeRow.value.textContent = volumeText(volume.value);
  });
  volume.addEventListener('change', () => onVolume(Number(volume.value) / PERCENT));
  panel.addEventListener('focusout', ({ relatedTarget }) => {
    if (!relatedTarget || !panel.contains(relatedTarget)) panel.hidden = true;
  });

  return {
    element: panel,
    /** @param {{rate: number, rates: number[], volume: number}} view */
    update(view) {
      rates = view.rates;
      rate = view.rate;
      panel.setAttribute('aria-label', t('speech.sound'));
      speedRow.label.textContent = t(speedRow.labelKey);
      volumeRow.label.textContent = t(volumeRow.labelKey);
      speed.setAttribute('max', String(rates.length - 1));
      named(speed, t('speech.speed'));
      named(volume, t('speech.volume'));
      // What a hand is moving stays as the hand puts it.
      if (panel.ownerDocument.activeElement !== speed) {
        speed.value = String(Math.max(rates.indexOf(rate), 0));
        speedRow.value.textContent = rateText(rate);
      }
      if (panel.ownerDocument.activeElement !== volume) {
        volume.value = String(Math.round(view.volume * PERCENT));
        volumeRow.value.textContent = volumeText(Math.round(view.volume * PERCENT));
      }
      presets.replaceChildren(...PRESET_RATES.filter((value) => rates.includes(value)).map((value) => {
        const choice = made('button', undefined, rateText(value));
        if (value === rate) choice.setAttribute('aria-pressed', 'true');
        choice.addEventListener('click', () => onRate(value));
        return choice;
      }));
    },
    /** @param {HTMLElement} anchor What it opens over. @param {'speed'|'volume'} part What takes the focus. */
    toggle(anchor, part) {
      if (!panel.hidden) {
        panel.hidden = true;
        return;
      }
      panel.hidden = false;
      const host = panel.offsetParent;
      const half = panel.offsetWidth / 2;
      const middle = anchor.offsetLeft + anchor.offsetWidth / 2;
      const room = host?.clientWidth ?? Infinity;
      panel.style.left = `${Math.min(Math.max(middle, half + EDGE_PX), room - half - EDGE_PX)}px`;
      (part === 'volume' ? volume : speed).focus();
    },
  };
}

/**
 * The bar of a reading: only there while there is one.
 * @param {{onCommand: (action: string) => void, onVoice: (voiceId: string) => void, onRate?: (rate: number) => void,
 *   onVolume?: (volume: number) => void, onMoreVoices?: () => void}} handlers `onMoreVoices` adds a last entry to the
 *   list of voices, which opens the voice manager instead of choosing a voice. `onSleep` gets the timer chosen: minutes,
 *   `SLEEP_AT_CHAPTER`, or null for none.
 * @returns {{show: (view: object) => void, showSleep: (sleep: {chosen: number|string, left: number|null}|null) => void,
 *   hide: () => void}}
 */
export function createSpeechBar({ onCommand, onVoice, onRate = () => {}, onVolume = () => {}, onMoreVoices = null, onSleep = () => {} }) {
  const bar = made('footer');
  bar.id = BAR_ID;
  bar.hidden = true;
  const buttons = new Map();
  const button = (action, glyph, className) => {
    const element = made('button', className);
    element.setAttribute('data-action', action);
    element.append(icon(document, glyph));
    element.addEventListener('mousedown', keepFocusOnText);
    element.addEventListener('click', () => onCommand(action));
    buttons.set(action, element);
    return element;
  };

  const status = made('span', 'speech-status');
  const name = made('span', 'speech-name');
  const goToTab = made('button', 'speech-go');
  goToTab.setAttribute('data-action', GO_TO_TAB);
  goToTab.addEventListener('click', () => onCommand(GO_TO_TAB));
  const words = made('div', 'speech-words');
  const title = made('div', 'speech-title');
  title.append(name, goToTab);
  words.append(status, title);
  const mark = made('div', 'speech-mark');
  mark.append(icon(document, 'speaking'));
  const about = made('div', 'speech-about');
  about.append(mark, words);

  const transport = made('div', 'speech-transport');
  transport.append(...TRANSPORT.map(([action, glyph]) => button(action, glyph, action === TOGGLE ? 'speech-play' : undefined)));
  const sound = createSoundPanel({ onRate, onVolume });
  const rate = made('button', 'speech-rate');
  rate.setAttribute('aria-haspopup', 'dialog');
  rate.addEventListener('mousedown', keepFocusOnText);
  rate.addEventListener('click', () => sound.toggle(rate, 'speed'));
  const loudness = made('button', 'speech-loudness');
  loudness.setAttribute('aria-haspopup', 'dialog');
  loudness.append(icon(document, 'speaker'));
  loudness.addEventListener('mousedown', keepFocusOnText);
  loudness.addEventListener('click', () => sound.toggle(loudness, 'volume'));
  const stepper = made('div', 'speech-stepper');
  stepper.append(button(RATE[0][0], RATE[0][1]), rate, button(RATE[1][0], RATE[1][1]));
  transport.append(made('span', 'speech-divider'), stepper, button(STOP[0], STOP[1], 'speech-stop'));

  const voice = made('select', 'speech-voice');
  // With the mouse a choice is over when made. With the keyboard the arrows are still walking the list.
  let choosingByMouse = false;
  voice.addEventListener('mousedown', () => {
    choosingByMouse = true;
  });
  let currentVoice = null;
  /** The base language of the text being read: the voice panel opens on it. */
  let currentLang = null;
  voice.addEventListener('change', () => {
    if (voice.value === MORE_VOICES) {
      const back = [...voice.querySelectorAll('option')].find((option) => option.value === currentVoice);
      if (back) back.selected = true;
      onMoreVoices?.(currentLang);
    } else {
      currentVoice = voice.value;
      onVoice(currentVoice);
    }
    if (choosingByMouse) voice.blur();
    choosingByMouse = false;
  });
  const sleep = made('button', 'speech-sleep');
  sleep.setAttribute('aria-haspopup', 'menu');
  const sleepLeft = made('span');
  sleep.append(icon(document, 'moon'), sleepLeft);
  sleep.addEventListener('mousedown', keepFocusOnText);
  /** The timer that counts now: `{chosen, left}`. */
  let sleeping = null;
  sleep.addEventListener('click', async () => {
    const { openMenu } = await import('./menu.js');
    const { right, top } = sleep.getBoundingClientRect();
    const item = (label, choice) => ({
      label, glyph: (sleeping?.chosen ?? null) === choice ? 'check' : 'blank', run: () => onSleep(choice),
    });
    openMenu(document, { x: right, y: top - MENU_GAP_PX, fromRight: true, fromBottom: true }, [
      item(t('sleep.off'), null),
      ...SLEEP_MINUTES.map((minutes) => item(t('sleep.minutes', { n: minutes }), minutes)),
      item(t('sleep.chapter'), SLEEP_AT_CHAPTER),
    ]);
  });
  const showSleep = (view) => {
    sleeping = view;
    const says = !view ? '' : view.chosen === SLEEP_AT_CHAPTER ? t('sleep.chapter') : t('sleep.left', { n: view.left });
    // The end of a chapter has no number to show: the colour of the button says the timer is on.
    sleepLeft.textContent = view?.left ? says : '';
    sleep.setAttribute('aria-pressed', String(Boolean(view)));
    named(sleep, says ? `${t('sleep.title')}: ${says}` : t('sleep.title'));
  };
  const voiceZone = made('div', 'speech-voice-zone');
  voiceZone.append(loudness, sleep, voice);

  const follow = made('button', 'speech-follow');
  follow.setAttribute('data-action', FOLLOW);
  follow.addEventListener('mousedown', keepFocusOnText);
  follow.addEventListener('click', () => onCommand(FOLLOW));
  buttons.set(FOLLOW, follow);
  const followLabel = made('span');
  follow.append(icon(document, 'down'), followLabel);

  bar.append(follow, sound.element, about, transport, voiceZone);
  document.getElementById('panes').after(bar);

  // The voices of the text's language, then the ones ticked "also in other texts", each with its language.
  const drawVoices = ({ own, others, lang }, voiceId) => {
    currentVoice = voiceId;
    currentLang = lang;
    const option = ({ id, name: voiceName, lang: voiceLang }, withLanguage) => {
      const label = shortVoiceName(voiceName);
      // a Windows voice's short name says its language already; a downloaded voice's does not
      const said = withLanguage && !label.includes(' · ') ? `${label} · ${languageName(parseLangTag(voiceLang).language)}` : label;
      const made_ = made('option', undefined, said);
      made_.setAttribute('value', id);
      made_.setAttribute('title', voiceName);
      if (id === voiceId) made_.setAttribute('selected', '');
      return made_;
    };
    const group = (label, list, withLanguage) => {
      const made_ = made('optgroup');
      made_.setAttribute('label', label);
      made_.append(...list.map((one) => option(one, withLanguage)));
      return made_;
    };
    voice.replaceChildren();
    if (own.length > 0) voice.append(group(t('voices.textLang', { language: languageName(lang) }), own, false));
    if (others.length > 0) voice.append(group(t('voices.otherLangs'), others, true));
    if (onMoreVoices) {
      const more = made('option', 'speech-more-voices', t('voices.chooseShown'));
      more.setAttribute('value', MORE_VOICES);
      voice.append(more);
    }
    named(voice, t('speech.voice'));
  };

  return {
    show({ name: fileName, playing, rate: speed, rates = [speed], volume = 1, voices, voiceId, following, elsewhere = false,
      waiting = false, sleep: sleepView = null }) {
      const said = waiting ? 'translate.waiting' : elsewhere ? 'speech.elsewhere' : playing ? 'speech.reading' : 'speech.paused';
      status.textContent = t(said);
      name.textContent = fileName;
      name.setAttribute('title', fileName);
      goToTab.textContent = t('speech.goToTab');
      goToTab.hidden = !elsewhere;
      rate.textContent = t('speech.rate', { rate: speed });
      named(rate, t('speech.sound'));
      named(loudness, `${t('speech.volume')} ${t('speech.volumeValue', { value: Math.round(volume * PERCENT) })}`);
      sound.update({ rate: speed, rates, volume });
      for (const [action, , key, keys] of [...TRANSPORT, ...RATE, STOP]) {
        if (key) named(buttons.get(action), t(key), keys);
      }
      const toggle = buttons.get(TOGGLE);
      toggle.replaceChildren(icon(document, playing ? 'pause' : 'play'));
      named(toggle, t(playing ? 'speech.pause' : 'speech.resume'), 'Space');
      showSleep(sleepView);
      follow.hidden = following;
      followLabel.textContent = t(FOLLOW);
      drawVoices(voices, voiceId);
      bar.hidden = false;
    },
    /** Only the timer: the rest of the bar stays as it is, with a list of voices that can be open. */
    showSleep,
    hide() {
      bar.hidden = true;
    },
  };
}
