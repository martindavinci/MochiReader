// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { DROP_MESSAGE, listenFileDrops, postDroppedFiles } from '../app/ui/file-drop.js';

function page() {
  const { document } = parseHTML('<html><body><main><p>one</p><p>two</p></main></body></html>');
  return document;
}

/** A drag event as WebView2 sends it, of files unless `types` says otherwise. */
function drag(target, type, { types = ['Files'], files = [] } = {}) {
  const event = new target.ownerDocument.defaultView.Event(type, { bubbles: true, cancelable: true });
  event.dataTransfer = { types, files, dropEffect: 'none' };
  target.dispatchEvent(event);
  return event;
}

function listen(doc) {
  const seen = [];
  const drops = listenFileDrops(doc, {
    onEnter: () => seen.push('enter'),
    onLeave: () => seen.push('leave'),
    onDrop: (files) => seen.push(['drop', files]),
  });
  return { seen, drops };
}

test('files over the window take the drop, and leave once when they go', () => {
  const doc = page();
  const [first, second] = doc.querySelectorAll('p');
  const { seen } = listen(doc);
  assert.equal(drag(first, 'dragenter').defaultPrevented, true);
  const over = drag(first, 'dragover');
  assert.equal(over.defaultPrevented, true);
  assert.equal(over.dataTransfer.dropEffect, 'copy');
  // The next element is entered before the last one is left.
  drag(second, 'dragenter');
  drag(first, 'dragleave');
  assert.deepEqual(seen, ['enter']);
  drag(second, 'dragleave');
  assert.deepEqual(seen, ['enter', 'leave']);
});

test('a drop hands the files over and ends the drag', () => {
  const doc = page();
  const target = doc.querySelector('p');
  const { seen } = listen(doc);
  const files = [{ name: 'book.epub' }];
  drag(target, 'dragenter');
  const dropped = drag(target, 'drop', { files });
  assert.equal(dropped.defaultPrevented, true);
  assert.deepEqual(seen, ['enter', 'leave', ['drop', files]]);
});

test('a drag that is not of files stays with the page', () => {
  const doc = page();
  const target = doc.querySelector('p');
  const { seen } = listen(doc);
  assert.equal(drag(target, 'dragenter', { types: ['text/plain'] }).defaultPrevented, false);
  assert.equal(drag(target, 'dragover', { types: ['text/plain'] }).defaultPrevented, false);
  assert.equal(drag(target, 'drop', { types: ['text/plain'] }).defaultPrevented, false);
  assert.deepEqual(seen, []);
});

test('the frame of a book counts as the same window', () => {
  const doc = page();
  const frame = page();
  const { seen, drops } = listen(doc);
  drops.watch(frame);
  drag(frame.querySelector('p'), 'dragenter');
  // The zone comes up over the frame, and takes the drag from it.
  drag(doc.querySelector('main'), 'dragenter');
  drag(frame.querySelector('p'), 'dragleave');
  assert.deepEqual(seen, ['enter']);
  drag(doc.querySelector('main'), 'drop', { files: [{ name: 'a.md' }] });
  assert.deepEqual(seen.slice(1), ['leave', ['drop', [{ name: 'a.md' }]]]);
});

test('a drag that ended without a word to the page goes at the first move of the mouse', () => {
  const doc = page();
  const { seen } = listen(doc);
  drag(doc.querySelector('p'), 'dragenter');
  doc.querySelector('p').dispatchEvent(new doc.defaultView.Event('mousemove', { bubbles: true }));
  doc.querySelector('p').dispatchEvent(new doc.defaultView.Event('mousemove', { bubbles: true }));
  assert.deepEqual(seen, ['enter', 'leave']);
});

test('the files go to WebView2 with the message the app waits for', () => {
  const posted = [];
  const files = [{ name: 'a.pdf' }];
  const win = { chrome: { webview: { postMessageWithAdditionalObjects: (message, objects) => posted.push([message, objects]) } } };
  postDroppedFiles(files, win);
  // The same string as `DROP_MESSAGE` of native.rs.
  assert.deepEqual(posted, [['mochi:drop', files]]);
  assert.equal(DROP_MESSAGE, 'mochi:drop');
  assert.doesNotThrow(() => postDroppedFiles(files, {}));
});
