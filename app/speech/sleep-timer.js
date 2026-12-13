// SPDX-License-Identifier: GPL-3.0-or-later

const MS_PER_MINUTE = 60_000;
const TICK_MS = 1000;

/**
 * Counts down while the voice reads: a pause stops the count too.
 * @param {{onTick: () => void, onEnd: () => void, now?: () => number}} hooks `onTick` when the minutes left change.
 */
export function createSleepTimer({ onTick, onEnd, now = () => performance.now() }) {
  let left = null;
  let since = null;
  let ticker = null;
  let told = null;

  const remaining = () => (left === null ? null : Math.max(left - (since === null ? 0 : now() - since), 0));
  /** Rounded up: the last minute is still one minute. */
  const minutesLeft = () => (left === null ? null : Math.max(Math.ceil(remaining() / MS_PER_MINUTE), 1));

  const hold = () => {
    clearInterval(ticker);
    ticker = null;
    left = remaining();
    since = null;
  };
  const set = (minutes) => {
    hold();
    left = minutes === null ? null : minutes * MS_PER_MINUTE;
    told = minutesLeft();
  };
  const tick = () => {
    if (remaining() === 0) {
      set(null);
      onEnd();
      return;
    }
    if (minutesLeft() === told) return;
    told = minutesLeft();
    onTick();
  };

  return {
    /** @param {number|null} minutes `null` takes the timer away. It counts from the next `run`. */
    set,
    run() {
      if (left === null || ticker !== null) return;
      since = now();
      ticker = setInterval(tick, TICK_MS);
    },
    hold,
    minutesLeft,
  };
}
