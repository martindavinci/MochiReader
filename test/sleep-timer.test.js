// SPDX-License-Identifier: GPL-3.0-or-later
import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createSleepTimer } from '../app/speech/sleep-timer.js';

const MINUTE = 60_000;
beforeEach(() => mock.timers.enable({ apis: ['setInterval', 'Date'] }));
afterEach(() => mock.timers.reset());

/** A second at a time: a longer tick moves the clock only once it is over. */
function pass(ms) {
  for (let gone = 0; gone < ms; gone += 1000) mock.timers.tick(1000);
}

function setup() {
  const log = [];
  const timer = createSleepTimer({ onTick: () => log.push(timer.minutesLeft()), onEnd: () => log.push('end'), now: () => Date.now() });
  return { timer, log };
}

test('the minutes are told as they go, and the end once', () => {
  const { timer, log } = setup();
  timer.set(3);
  timer.run();
  assert.equal(timer.minutesLeft(), 3);
  pass(3 * MINUTE);
  assert.deepEqual(log, [2, 1, 'end']);
  assert.equal(timer.minutesLeft(), null);
  pass(5 * MINUTE);
  assert.equal(log.length, 3);
});

test('a pause stops the count', () => {
  const { timer, log } = setup();
  timer.set(1);
  timer.run();
  pass(MINUTE / 2);
  timer.hold();
  pass(10 * MINUTE);
  assert.deepEqual(log, []);
  timer.run();
  pass(MINUTE / 2);
  assert.deepEqual(log, ['end']);
});

test('a timer taken away never ends, and none set never runs', () => {
  const { timer, log } = setup();
  timer.run();
  timer.set(1);
  timer.run();
  timer.set(null);
  pass(10 * MINUTE);
  assert.deepEqual(log, []);
});
