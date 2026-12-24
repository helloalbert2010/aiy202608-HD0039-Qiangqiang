// jsPDF's splitTextToSize breaks Chinese punctuation and long Latin words
// indiscriminately. Measure with the embedded font that will actually be printed.
const opening = /[（《【「『“‘([{]$/;
const closing = /^[，。；：？！、）》】」』”’…,.:;!?%)\]}]/;
const latin = /^[a-zA-Z0-9_]+$/;
const graphemes = Intl.Segmenter && new Intl.Segmenter('zh', { granularity:'grapheme' });
const words = Intl.Segmenter && new Intl.Segmenter('zh', { granularity:'word' });

// When a title or pull quote spills onto a second line, prefer a balanced
// break at a clause or word boundary instead of leaving a few orphan glyphs.
function balancePair(lines, maxWidth, size) {
  const chars = lines.flat();
  const source = chars.map(c => c.text).join('');
  const total = chars.reduce((sum, c) => sum + c.width, 0);
  const boundaries = new Set(Array.from(words.segment(source), word => word.index));
  let width = 0, offset = 0, best = Infinity;
  for (let i = 1; i < chars.length; i++) {
    const prev = chars[i - 1];
    const next = chars[i];
    width += prev.width;
    offset += prev.text.length;
    if (width > maxWidth || total - width > maxWidth || !boundaries.has(offset)) continue;
    if (opening.test(prev.text) || closing.test(next.text) || next.text === ' ') continue;
    const cost = Math.abs(total / 2 - width) - (/[。！？；：，]/.test(prev.text) ? size * 3 : 0);
    if (cost < best) {
      best = cost;
      lines[0] = chars.slice(0, i);
      lines[1] = chars.slice(i);
    }
  }
}

function drawFallback(pdf, glyph, x, y, size, color) {
  // Identity-H in jsPDF cannot encode supplementary characters such as emoji.
  // Rasterize only the missing grapheme, never the surrounding line.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.textAlign = 'center';
  ctx.font = '96px "Microsoft YaHei", "Apple Color Emoji", "Segoe UI Emoji", sans-serif';
  ctx.fillStyle = color;
  ctx.fillText(glyph, 64, 100, 112);
  pdf.addImage(canvas, 'PNG', x - size / 6, y - size * 100 / 96, size * 4 / 3, size * 4 / 3);
}

export function createTypography(pdf) {
  const font = pdf.getFont().metadata;
  const measure = (str, size) => pdf.getStringUnitWidth(str) * size;

  function wrap(text, maxWidth, size, balance = false) {
    const lines = [];
    let line = [];
    let used = 0;
    // Break at grapheme boundaries, preferring intact words and keeping brackets
    // and sentence-ending punctuation with the adjacent character.
    const parts = text.replace(/\t/g, '    ').split(/(\*\*[^*]+\*\*)/g);
    for (const [index, part] of parts.entries()) {
      const bold = index % 2 === 1;
      const source = bold ? part.slice(2, -2) : part;
      for (const item of graphemes ? graphemes.segment(source) : source) {
        const segment = item.segment ?? item;
        const bitmap = segment.length > 1 || !font.characterToGlyph(segment.charCodeAt(0));
        const width = bitmap ? size : measure(segment, size);
        while (used + width > maxWidth && line.length) {
          let cut = line.length;
          let next = segment;
          while (cut > 0) {
            const prev = line[cut - 1].text;
            if (!opening.test(prev) && !closing.test(next) && !(latin.test(next) && latin.test(prev))) break;
            next = prev;
            cut--;
          }
          // A long identifier with no break points must still make progress.
          if (!cut) cut = line.length;
          lines.push(line.slice(0, cut));
          line = line.slice(cut);
          used = line.reduce((sum, run) => sum + run.width, 0);
        }
        line.push({ text:segment, width, bitmap, bold });
        used += width;
      }
    }
    if (line.length) lines.push(line);
    if (balance && words && lines.length === 2) balancePair(lines, maxWidth, size);
    // Coalesce consecutive glyphs for compact, selectable lines of PDF text.
    return lines.map(chars => {
      const runs = [];
      for (const char of chars) {
        if (!runs.length && char.text === ' ') continue;
        const last = runs.at(-1);
        if (last && !last.bitmap && !char.bitmap && last.bold === char.bold) {
          last.text += char.text;
          last.width += char.width;
        } else runs.push(char);
      }
      return runs;
    });
  }

  function draw(line, x, baseline, size, color, weight = 0) {
    pdf.setFontSize(size);
    for (const run of line) {
      if (run.bitmap) {
        drawFallback(pdf, run.text, x, baseline, size, color);
      } else {
        // A small matching stroke adds weight without fetching a second CJK font.
        const stroke = weight || (run.bold ? size * 0.035 : 0);
        const ink = !weight && run.bold ? '#332b76' : color;
        if (stroke) pdf.setDrawColor(ink).setLineWidth(stroke);
        pdf.setTextColor(ink).text(run.text, x, baseline, { renderingMode:stroke ? 'fillThenStroke' : 'fill' });
      }
      x += run.width;
    }
  }
  return { measure, wrap, draw };
}
