// SPDX-License-Identifier: GPL-3.0-or-later

const DOC_SCHEME = 'mochi-doc:';
const ANCHOR_MARK = '#';
const EXTERNAL = /^(https?|mailto):/i;
const MAILTO = /^mailto:/i;
const WEB = /^https?:/i;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** The path a `mochi-doc:` link names: the UTF-8 bytes of the path in base64url, or null if it is damaged. */
function decodeDocPath(token) {
  if (!BASE64URL.test(token)) return null;
  try {
    const binary = atob(token.replaceAll('-', '+').replaceAll('_', '/'));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function percentDecoded(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * What a click on a link in a document does.
 * @param {string|null|undefined} href The attribute as written.
 * @returns {{type: 'doc', path: string}|{type: 'external', url: string}|{type: 'anchor', id: string}|null}
 *   null means the link does nothing.
 */
export function linkAction(href) {
  if (!href) return null;
  if (href.startsWith(DOC_SCHEME)) {
    const path = decodeDocPath(href.slice(DOC_SCHEME.length));
    return path === null ? null : { type: 'doc', path };
  }
  if (EXTERNAL.test(href)) return { type: 'external', url: href };
  if (href.startsWith(ANCHOR_MARK) && href.length > ANCHOR_MARK.length) {
    return { type: 'anchor', id: percentDecoded(href.slice(ANCHOR_MARK.length)) };
  }
  return null;
}

/** @param {string} url An external link. @returns {boolean} Whether it is a web page, which the app can also open. */
export const isWebLink = (url) => WEB.test(url);

/**
 * What "Copy link" puts on the clipboard: the address of a web page, or the bare address of an email link.
 * @param {string|null|undefined} href The attribute as written.
 * @returns {string|null} null when the link goes nowhere outside the app.
 */
export function linkToCopy(href) {
  const action = linkAction(href?.trim());
  if (action?.type !== 'external') return null;
  const { url } = action;
  return MAILTO.test(url) ? percentDecoded(url.replace(MAILTO, '').split('?')[0]) : url;
}
