// SPDX-License-Identifier: GPL-3.0-or-later
// Loads with the first menu, never with the first frame.
import { icon, named } from './icons.js';

const MENU_CLASS = 'text-menu';
const STEP_KEYS = { ArrowDown: 1, ArrowUp: -1 };
const CHOICE_STEP_KEYS = { ArrowRight: 1, ArrowLeft: -1 };
const CHOICES_CLASS = 'menu-choices';
const EDGE_PX = 8;

/**
 * A short menu. It leaves with the focus, which a click anywhere takes, even in the frame of a book where no event of
 * the page can see it.
 * @param {Document} page
 * @param {{x: number, y: number, fromRight?: boolean, fromBottom?: boolean}} at In the window of `page`. `fromRight`: `x` is
 *   its right edge, `fromBottom`: `y` is its lower one.
 * @param {({label: string, glyph?: string, keys?: string, disabled?: boolean, run: () => void}
 *   |{label: string, choices: {color: string, label: string, current: boolean, run: () => void}[]})[]} items One with
 *   `choices` is a row of colours.
 * @returns {HTMLElement}
 */
export function openMenu(page, { x, y, fromRight = false, fromBottom = false }, items) {
  page.querySelector(`.${MENU_CLASS}`)?.remove();
  const menu = page.createElement('div');
  menu.className = MENU_CLASS;
  menu.setAttribute('role', 'menu');
  const window = page.defaultView;

  const leave = () => {
    menu.removeEventListener('focusout', onFocusOut);
    menu.remove();
  };
  // Removing it takes the focus from it, which would ask for the same again while it is leaving.
  function onFocusOut({ relatedTarget }) {
    if (!relatedTarget || !menu.contains(relatedTarget)) leave();
  }

  const choose = (run) => () => {
    leave();
    run();
  };
  const rowOfChoices = ({ label, choices }) => {
    const row = page.createElement('div');
    row.className = CHOICES_CLASS;
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', label);
    row.append(...choices.map(({ color, label: name, current, run }) => {
      const dot = page.createElement('button');
      dot.className = 'mark-dot';
      dot.setAttribute('role', 'menuitemradio');
      dot.setAttribute('aria-checked', String(current));
      dot.setAttribute('data-color', color);
      named(dot, name);
      dot.addEventListener('click', choose(run));
      return dot;
    }));
    return row;
  };
  const rows = items.map((item) => {
    if (item.choices) return rowOfChoices(item);
    const { label, glyph, keys, disabled, run } = item;
    const button = page.createElement('button');
    button.setAttribute('role', 'menuitem');
    if (disabled) button.setAttribute('disabled', '');
    if (glyph) button.append(icon(page, glyph));
    const name = page.createElement('span');
    name.className = 'menu-label';
    name.textContent = label;
    button.append(name);
    if (keys) {
      const hint = page.createElement('span');
      hint.className = 'menu-keys';
      hint.textContent = keys;
      button.append(hint);
    }
    button.addEventListener('click', choose(run));
    return button;
  });
  const buttons = rows.flatMap((row) => (row.className === CHOICES_CLASS ? [...row.children] : row));
  menu.addEventListener('keydown', (event) => {
    const isChoice = event.target.parentElement?.className === CHOICES_CLASS;
    const step = STEP_KEYS[event.key] ?? (isChoice ? CHOICE_STEP_KEYS[event.key] : 0);
    if (!step) return;
    event.preventDefault();
    const usable = buttons.filter((button) => !button.hasAttribute('disabled'));
    usable[usable.indexOf(event.target) + step]?.focus();
  });
  menu.addEventListener('focusout', onFocusOut);
  menu.append(...rows);
  page.body.append(menu);

  // Laid out first, because it must stay on the window whatever its width in this language.
  const box = menu.getBoundingClientRect();
  const left = fromRight ? x - box.width : x;
  const top = fromBottom ? y - box.height : y;
  menu.style.left = `${Math.max(EDGE_PX, Math.min(left, (window?.innerWidth ?? Infinity) - box.width - EDGE_PX))}px`;
  menu.style.top = `${Math.max(EDGE_PX, Math.min(top, (window?.innerHeight ?? Infinity) - box.height - EDGE_PX))}px`;
  buttons.find((button) => !button.hasAttribute('disabled'))?.focus();
  return menu;
}
