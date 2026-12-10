// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Files dragged onto the window from outside. WebView2 tells the page about the drag, and gives the app the paths of
 * the files only when the page hands them over: the page itself learns no more than their names. Over the text of a
 * book the drag goes to the frame of its section, which a document watches with `watch`.
 */

/** What the page posts with the files, and the app waits for (`native::on_dropped_files`). A string, see there. */
export const DROP_MESSAGE = 'mochi:drop';

const carriesFiles = (event) => Array.from(event.dataTransfer?.types ?? []).includes('Files');

/**
 * @param {Document} doc
 * @param {{onEnter: () => void, onLeave: () => void, onDrop: (files: FileList) => void}} hooks `onEnter` once when files
 *   come over the window, `onLeave` once when they go away or are dropped, `onDrop` with the files dropped.
 * @returns {{watch: (frameDoc: Document) => void}}
 */
export function listenFileDrops(doc, { onEnter, onLeave, onDrop }) {
  // Every element entered and not yet left: the drag is over the window while any is.
  let inside = 0;
  const end = () => {
    if (inside === 0) return;
    inside = 0;
    onLeave();
  };
  const enter = (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    inside += 1;
    if (inside === 1) onEnter();
  };
  const over = (event) => {
    if (!carriesFiles(event)) return;
    // Without this the drop is refused, or WebView2 opens the file in place of the app.
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };
  const leave = (event) => {
    if (!carriesFiles(event) || inside === 0) return;
    inside -= 1;
    if (inside === 0) onLeave();
  };
  const drop = (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    end();
    if (event.dataTransfer.files.length > 0) onDrop(event.dataTransfer.files);
  };
  const watch = (target) => {
    target.addEventListener('dragenter', enter, true);
    target.addEventListener('dragover', over, true);
    target.addEventListener('dragleave', leave, true);
    target.addEventListener('drop', drop, true);
    // No mouse moves while a drag lasts: one that does means the drag ended where the page did not hear of it.
    target.addEventListener('mousemove', end, true);
  };
  watch(doc);
  return { watch };
}

/** Hands the files to the app, which opens them. Outside WebView2 nothing can. */
export function postDroppedFiles(files, win = globalThis) {
  win.chrome?.webview?.postMessageWithAdditionalObjects?.(DROP_MESSAGE, files);
}
