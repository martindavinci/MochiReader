// SPDX-License-Identifier: GPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { blockLines, htmlToText } from '../app/core/html-text.js';

const convert = (html, options) => {
  const { body } = parseHTML(`<!doctype html><html><body>${html}</body></html>`).document;
  // linkedom parts a text at its entities, where a browser makes one.
  body.normalize();
  return htmlToText(body, options);
};

test('headings, paragraphs, lists, quotes and code become Markdown', () => {
  assert.equal(convert('<h2>One <i>two</i></h2><p>A\n  b</p><hr><blockquote><p>C</p><p>D</p></blockquote>'), '## One *two*\n\nA b\n\n***\n\n> C\n>\n> D');
  assert.equal(convert('<ol start="3"><li>A<ul><li>B</li></ul></li><li>C</li></ol>'), '3. A\n\n   - B\n\n4. C');
  assert.equal(convert('<ul><li>A</li><li></li><li>B</li></ul>'), '- A\n- B');
  assert.equal(convert('<pre><code>a  *b*\n  c</code></pre><p><code>x_y</code></p>'), '```\na  *b*\n  c\n```\n\n`x_y`');
});

test('text with no paragraphs of its own is parted at its empty lines, and keeps its line breaks', () => {
  assert.equal(convert('<div>One<br><br>Two<br>Three<br> <br/>Four<p>Five</p>Six</div>'), 'One\n\nTwo\\\nThree\n\nFour\n\nFive\n\nSix');
  assert.equal(convert('<font><p>One</p><p>Two</p></font>'), 'One\n\nTwo');
  assert.equal(convert('<pre>A verse\nand another\n\nThe end</pre>'), 'A verse\\\nand another\n\nThe end');
});

test('what only looks like Markdown stays text', () => {
  assert.equal(convert('<p>- Hello *you*, [here] #1 &lt;b&gt; %%x%% _a_ snake_case</p>'), '\\- Hello \\*you\\*, \\[here\\] \\#1 \\<b> \\%\\%x\\%\\% \\_a\\_ snake_case');
  assert.equal(convert('<p>1984. A year</p><p>a<br>---</p><p>&amp;amp; R&amp;D</p>'), '1984\\. A year\n\na\\\n\\---\n\n\\&amp; R&D');
  assert.equal(convert('<p>See https://e.org/a_b_#c now</p>'), 'See https://e.org/a_b_#c now');
});

test('emphasis uses asterisks only where Markdown reads them as such', () => {
  assert.equal(convert('<p>A <b> bold </b>word, <em>What?</em> he said.</p>'), 'A **bold** word, *What?* he said.');
  assert.equal(convert('<p>x<b>"Hi"</b>y</p>'), 'x<strong>"Hi"</strong>y');
  assert.equal(convert('<p><b><i>both</i></b></p>'), '<strong><em>both</em></strong>');
  assert.equal(convert('<p><b>one<br>two</b><i> </i></p>'), '**one**\\\n**two**');
});

test('links are kept only with the address of the page, and only those that lead out of it', () => {
  const html = '<p><a href="/b (1)">B</a> <a href="#x">here</a> <a href="javascript:x()">no</a> <a href="/c"></a>!<a href="/d">D</a></p>';
  assert.equal(convert(html, { base: 'https://e.org/a' }), '[B](https://e.org/b%20%281%29) here no \\![D](https://e.org/d)');
  assert.equal(convert(html), 'B here no !D');
});

test('a table of data stays one, and one that lays out a page gives its text', () => {
  assert.equal(convert('<table><tr><th>A</th><th>B</th></tr><tr><td>1|2</td></tr></table>'), '| A | B |\n| --- | --- |\n| 1\\|2 |  |');
  assert.equal(convert('<table><tr><td><p>One</p></td><td>Two</td></tr></table>'), 'One\n\nTwo');
});

test('what is hidden, pressed or run is left out', () => {
  assert.equal(convert('<script>x</script><style>y</style><nav>menu</nav><button>go</button><p hidden>a</p>'
    + '<p style="color:red; display: none">b</p><div aria-hidden="true">c</div><p>T\u00ADe\uE000xt</p>'), 'Text');
});

test('plain text has no marks at all', () => {
  assert.equal(convert('<h1>T</h1><p>*a* <b>b</b><br>c</p><ul><li>d</li></ul>', { plain: true }), 'T\n\n*a* b\nc\n\n- d');
});

const lines = (html, options) => {
  const { body } = parseHTML(`<!doctype html><html><body>${html}</body></html>`).document;
  body.normalize();
  return blockLines(body, options);
};

test('the lines of a page are its words, a block on each, with no marks of their own', () => {
  assert.equal(lines('<h2>One <i>two</i></h2><p>A\n  b</p><hr><ul><li>C</li><li><p>D</p></li></ul><p></p>'), 'One two\nA b\nC\nD');
  assert.equal(lines('<div>One<br>Two<p>Three</p>Four</div><pre>a  b\n\n  c</pre>'), 'One\nTwo\nThree\nFour\na  b\n  c');
});

test('the lines leave out what is not read, and what they are told to', () => {
  const html = '<p>A<script>x</script><span hidden>h</span><span aria-hidden="true">i</span></p><p class="tr">T</p><p>B&shy;C</p>';
  assert.equal(lines(html, { skip: (element) => element.matches('.tr') }), 'A\nBC');
});
