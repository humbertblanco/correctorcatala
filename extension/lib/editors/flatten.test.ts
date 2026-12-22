// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { flatten, offsetToPoint, offsetToRange, pointToOffset, rangeToOffset, resolveSpan, type Flat } from './flatten';

function host(html: string): HTMLElement {
  const el = document.createElement('div');
  el.setAttribute('contenteditable', 'true');
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
}

const textOf = (html: string): string => flatten(host(html)).text;

/** The DOM text a range covers (Range#toString keeps NBSP / zero-width chars). */
const rangeText = (flat: Flat, offset: number, length: number): string | null =>
  offsetToRange(flat, offset, length)?.toString() ?? null;

describe('flatten: line structure', () => {
  it('separates block siblings with a virtual newline (no glued lines)', () => {
    expect(textOf('<div>Hola</div><div>com estàs</div>')).toBe('Hola\ncom estàs');
  });

  it('turns <br> into a newline and keeps paragraphs apart', () => {
    expect(textOf('<p>a<br>b</p><p>c</p>')).toBe('a\nb\nc');
  });

  it('does not add separators for inline elements', () => {
    expect(textOf('Ho<b>la</b>')).toBe('Hola');
    expect(textOf('<span>Ho</span><span>la</span> <i>món</i>')).toBe('Hola món');
  });

  it('never doubles the newline for nested blocks, and adds none at the edges', () => {
    expect(textOf('<div><div><div>a</div></div><div><p>b</p></div></div>')).toBe('a\nb');
    expect(textOf('<p>a</p>')).toBe('a');
  });

  it('handles the Chrome structure: bare first line followed by divs', () => {
    expect(textOf('Hola<div>com</div><div>estàs</div>')).toBe('Hola\ncom\nestàs');
  });

  it('keeps empty lines made of <div><br></div>', () => {
    expect(textOf('<div>a</div><div><br></div><div>b</div>')).toBe('a\n\nb');
  });

  it('does not add an extra line for a trailing <br> inside a block', () => {
    expect(textOf('<div>a<br></div><div>b</div>')).toBe('a\nb');
  });

  it('separates list items and table cells', () => {
    expect(textOf('<ul><li>u</li><li>dos</li></ul>')).toBe('u\ndos');
    expect(textOf('<table><tr><td>a</td><td>b</td></tr><tr><th>c</th></tr></table>')).toBe('a\nb\nc');
  });

  it('ignores HTML source indentation between blocks but keeps inline spaces', () => {
    expect(textOf('<div>\n  <p>Hola</p>\n  <p>món</p>\n</div>')).toBe('Hola\nmón');
    expect(textOf('<b>Hola</b>\n<i>món</i>')).toBe('Hola\nmón');
    expect(textOf('<pre>\n</pre>')).toBe('\n');
  });

  it('keeps literal newlines inside text nodes and does not add another', () => {
    expect(textOf('<div>a\n</div><div>b</div>')).toBe('a\nb');
  });
});

describe('flatten: skipped and normalised content', () => {
  it('skips aria-hidden, script, style, template, hidden and our own [data-cc] nodes', () => {
    const html =
      'Bon<span aria-hidden="true">XX</span>dia<script>var x = 1;</script><style>p{}</style>' +
      '<template>T</template><span hidden>H</span><span data-cc="mark">CC</span>' +
      '<span style="color:red; display: none">N</span>!';
    expect(textOf(html)).toBe('Bondia!');
  });

  it('skips quoted e-mail text and signatures', () => {
    const gmail =
      '<div>Gràcies!</div><div><br></div><div class="gmail_signature" dir="ltr">Joan Pérez<br>CEO</div>' +
      '<div class="gmail_quote"><div class="gmail_attr">On Mon wrote:</div><blockquote class="gmail_quote">Hi there</blockquote></div>';
    expect(textOf(gmail)).toBe('Gràcies!\n\n'); // the empty <div><br></div> line stays
    expect(textOf('<p>Vist</p><blockquote type="cite">Original text</blockquote><p>Fins aviat</p>')).toBe('Vist\nFins aviat');
    expect(textOf('<blockquote>Citació pròpia</blockquote>')).toBe('Citació pròpia');
  });

  it('reads NBSP as a normal space without changing offsets', () => {
    const flat = flatten(host('a\u00a0 b'));
    expect(flat.text).toBe('a  b');
    expect(rangeText(flat, 0, 4)).toBe('a\u00a0 b');
  });

  it('drops zero-width caret anchors (Slate) but maps around them', () => {
    const el = host('<p>Hola</p><p><span>\ufeff<br></span></p><p>m\u200bón</p>');
    const flat = flatten(el);
    expect(flat.text).toBe('Hola\n\nmón');
    expect(rangeText(flat, 6, 3)).toBe('m\u200bón');
  });

  it('uses the alt text of emoji images and separates words around other images', () => {
    expect(textOf('Hola <img alt="😀"> món')).toBe('Hola 😀 món');
    expect(textOf('bé<img alt=":smile:" src="x.png">gràcies')).toBe('bé gràcies');
    expect(textOf('bé <img alt="">gràcies')).toBe('bé gràcies');
  });
});

describe('offsetToRange', () => {
  it('round-trips every in-text span of a single text node', () => {
    const flat = flatten(host('Bon dia a tothom'));
    for (let o = 0; o < flat.text.length; o++) {
      for (let l = 1; o + l <= flat.text.length; l++) {
        expect(rangeText(flat, o, l)).toBe(flat.text.slice(o, o + l));
      }
    }
  });

  it('round-trips across inline element boundaries', () => {
    const flat = flatten(host('Ho<b>la</b> <i>m<u>ó</u>n</i>'));
    expect(flat.text).toBe('Hola món');
    for (let o = 0; o < flat.text.length; o++) {
      for (let l = 1; o + l <= flat.text.length; l++) {
        expect(rangeText(flat, o, l)).toBe(flat.text.slice(o, o + l));
      }
    }
    // A start exactly on a segment boundary lands in the next node…
    const r = offsetToRange(flat, 2, 2)!;
    expect(r.startContainer.textContent).toBe('la');
    expect(r.startOffset).toBe(0);
    // …and an end exactly on a boundary stays at the end of the previous one.
    const r2 = offsetToRange(flat, 0, 2)!;
    expect(r2.endContainer.textContent).toBe('Ho');
    expect(r2.endOffset).toBe(2);
  });

  it('snaps spans that start or end on a virtual newline to real chars', () => {
    const flat = flatten(host('<div>Hola</div><div>com estàs</div>'));
    expect(flat.text).toBe('Hola\ncom estàs');
    expect(rangeText(flat, 0, 4)).toBe('Hola');
    expect(rangeText(flat, 5, 3)).toBe('com');
    expect(rangeText(flat, 4, 4)).toBe('com'); // starts on "\n"
    expect(rangeText(flat, 2, 3)).toBe('la'); // ends on "\n"
    expect(offsetToRange(flat, 4, 1)).toBeNull(); // only virtual chars
    expect(offsetToRange(flat, 99, 1)).toBeNull();
    expect(offsetToRange(flat, 0, 0)).toBeNull();
  });

  it('reports whether a span crosses virtual characters', () => {
    const flat = flatten(host('<p>a<b>b</b></p><p>c</p>'));
    expect(resolveSpan(flat, 0, 2)?.contiguous).toBe(true);
    expect(resolveSpan(flat, 0, 4)?.contiguous).toBe(false);
    expect(resolveSpan(flat, 1, 2)).toMatchObject({ start: 1, end: 2, contiguous: true });
  });
});

describe('point mapping', () => {
  it('maps DOM points back to flat offsets', () => {
    const el = host('<p>Ho<b>la</b></p><p>món</p>');
    const flat = flatten(el);
    expect(flat.text).toBe('Hola\nmón');
    const b = el.querySelector('b')!.firstChild!;
    const mon = el.querySelectorAll('p')[1]!.firstChild!;
    expect(pointToOffset(flat, b, 1)).toBe(3);
    expect(pointToOffset(flat, mon, 0)).toBe(5);
    expect(pointToOffset(flat, el.querySelectorAll('p')[1]!, 0)).toBe(5);
    expect(pointToOffset(flat, el, el.childNodes.length)).toBe(flat.text.length);

    const range = document.createRange();
    range.setStart(b, 0);
    range.setEnd(mon, 2);
    expect(rangeToOffset(flat, range)).toEqual({ offset: 2, length: 5 });
  });

  it('maps offsets to caret points with a bias inside virtual runs', () => {
    const el = host('<p>ab</p><p>cd</p>');
    const flat = flatten(el);
    const [p1, p2] = Array.from(el.querySelectorAll('p'));
    expect(offsetToPoint(flat, 1)).toEqual({ node: p1!.firstChild, offset: 1 });
    expect(offsetToPoint(flat, 2, 'before')).toEqual({ node: p1!.firstChild, offset: 2 });
    expect(offsetToPoint(flat, 2, 'after')).toEqual({ node: p2!.firstChild, offset: 0 });
    expect(offsetToPoint(flat, 5)).toEqual({ node: p2!.firstChild, offset: 2 });
    expect(offsetToPoint(flat, 6)).toBeNull();
  });
});
