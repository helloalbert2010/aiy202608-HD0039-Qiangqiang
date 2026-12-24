import { jsPDF } from 'jspdf';
import fontUrl from '@expo-google-fonts/noto-sans-sc/400Regular/NotoSansSC_400Regular.ttf?url';
import { parsePdfContent } from './pdf-content.js';
import { createTypography } from './pdf-text.js';

const ink = '#1f2238';
const purple = '#5b49cc';
const muted = '#697087';
const rule = '#dfe1ed';
const left = 50;
const twoDigits = n => String(n).padStart(2, '0');

async function registerFont(pdf) {
  // Keep the TTF out of the chat bundle. jsPDF subsets it to the glyphs used.
  const response = await fetch(fontUrl, { cache:'force-cache' });
  if (!response.ok) throw new Error('中文字体加载失败，请稍后重试');
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 16384) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  }
  pdf.addFileToVFS('NotoSansSC.ttf', binary);
  pdf.addFont('NotoSansSC.ttf', 'NotoSansSC', 'normal');
  pdf.setFont('NotoSansSC');
  if (!pdf.getFont().metadata.characterToGlyph?.(0x4e2d)) throw new Error('无法读取中文字体');
}

// A small orbital illustration echoes the archive atlas. All coordinates are in pt.
function drawOrbit(pdf, x, y) {
  const dot = (dx, dy, radius, color) => pdf.setFillColor(color).circle(x + dx, y + dy, radius, 'F');
  dot(0, 0, 34, '#f3f1ff');
  pdf.setDrawColor('#c9c3fa').setLineWidth(0.8)
    .moveTo(x - 59, y + 15).curveTo(x - 68, y - 16, x + 49, y - 39, x + 59, y - 15)
    .curveTo(x + 69, y + 11, x - 49, y + 42, x - 59, y + 15).stroke();
  pdf.setDrawColor('#aca0fa').moveTo(x - 43, y + 34)
    .curveTo(x - 59, y + 12, x + 19, y - 46, x + 40, y - 33)
    .curveTo(x + 60, y - 17, x - 23, y + 52, x - 43, y + 34).stroke();
  dot(0, 0, 20, '#6a59dc');
  pdf.setFillColor('#9081f6').moveTo(x - 19, y + 6)
    .curveTo(x - 24, y - 11, x - 5, y - 27, x + 11, y - 16)
    .curveTo(x, y - 15, x - 13, y - 5, x - 19, y + 6).fill();
  pdf.setDrawColor('#ffffff').setLineWidth(1.4).moveTo(x - 18, y + 10)
    .curveTo(x - 8, y + 16, x + 16, y + 1, x + 20, y - 6).stroke();
  dot(-47, 2, 4.3, '#f4ae3d');
  dot(36, 8, 3.4, '#5eacef');
  dot(17, -28, 2.5, purple);
  dot(-32, -22, 1.6, '#aca0fa');
  dot(48, 26, 1.6, '#aca0fa');
}

function masthead(pdf, type, title, width, blocks) {
  pdf.setTextColor(purple).setFontSize(11).setFont('helvetica', 'bold').text('MyArchive', left, 48);
  pdf.setFont('NotoSansSC', 'normal');
  const titleWidth = width - 140;
  const size = type.measure(title, 26) <= titleWidth ? 26 : 22;
  const lines = type.wrap(title, titleWidth, size, true);
  // Imported record titles have no length limit. Flow unusually long titles
  // through the regular paginator so they can never run into the footer.
  if (lines.length > 3) {
    blocks.unshift({ ...styles.heading, size:17, leading:27, inset:0, lines:type.wrap(title, width, 17) });
    return 69;
  }
  drawOrbit(pdf, left + width - 61, 75);
  const y = lines.length === 1 ? 99 : 87;
  lines.forEach((line, i) => type.draw(line, left, y + i * 31, size, ink, size * 0.044));
  const edge = Math.max(132, y + (lines.length - 1) * 31 + 24);
  pdf.setDrawColor(rule).setLineWidth(0.7).line(left, edge, left + width, edge);
  pdf.setDrawColor(purple).setLineWidth(2.6).line(left, edge, left + 38, edge);
  return edge + 20;
}

const styles = {
  paragraph: { size:11, leading:19.5, before:7, color:'#35394d' },
  heading: { size:15, leading:23, before:19, color:ink, weight:0.58, keep:true },
  subheading: { size:12, leading:19, before:12, color:ink, weight:0.4, keep:true },
  quote: { size:11.5, leading:20, before:12, color:'#36315d', pad:11, inset:16 },
  speaker: { size:10, leading:15, before:12, color:purple, weight:0.35, inset:12, keep:true },
  meta: { size:9.5, leading:15, before:4, color:muted, keep:true },
  bullet: { size:11, leading:19, before:5, color:'#35394d', inset:17 },
  number: { size:11, leading:19, before:5, color:'#35394d' }
};

function textBlock(block, type, width, section) {
  const style = styles[block.type];
  let marker = block.marker;
  if (block.type === 'heading') {
    marker = marker || twoDigits(section);
    if (/^\d+[.．、]$/.test(marker)) marker = twoDigits(marker.slice(0, -1));
  }
  const markerSize = block.type === 'heading' ? 12 : 10;
  let text = block.text;
  if (marker && type.measure(marker, markerSize) > 80) {
    text = marker + ' ' + text;
    marker = '';
  }
  const inset = marker ? type.measure(marker, markerSize) + 10 : style.inset || 0;
  const available = width - inset - (block.type === 'quote' ? inset : 0);
  const balance = ['quote', 'heading', 'subheading'].includes(block.type);
  const lines = type.wrap(text, available, style.size, balance);
  return { ...style, kind:block.type, marker, markerSize, inset, lines };
}

function tableBlocks(rows, type, width) {
  const size = 10;
  const columns = rows[0].length;
  // Reserve space for every column, then allocate the balance by content length.
  const weights = rows[0].map((_, i) => Math.sqrt(Math.min(300,
    rows.reduce((max, row) => Math.max(max, type.measure(row[i], size)), 1))));
  const total = weights.reduce((a, b) => a + b);
  const widths = weights.map(w => 50 + (width - 50 * columns) * w / total);
  const blocks = [];
  for (const [i, row] of rows.entries()) {
    const cells = row.map((cell, j) => type.wrap(cell, widths[j] - 20, size));
    const count = Math.max(1, ...cells.map(cell => cell.length));
    const lines = Array.from({ length:count }, (_, n) => cells.map(cell => cell[n] || []));
    blocks.push({
      kind:'table', size, leading:16, pad:7, before:i ? 0 : 10, keep:i === 0 && rows.length > 1,
      header:blocks[0], shade:i % 2 === 0, widths, lines
    });
  }
  return blocks;
}

function layoutBlocks(content, type, width) {
  let section = 0;
  const blocks = [];
  for (const block of content) {
    if (block.type === 'heading') section++;
    if (block.type !== 'table') {
      blocks.push(textBlock(block, type, width, section));
      continue;
    }
    // An oversized header cannot be repeated. Keep all cells legible as rows of text.
    const table = block.rows[0].length <= 6 && tableBlocks(block.rows, type, width);
    if (table && table[0].lines.length <= 6) blocks.push(...table);
    else for (const row of block.rows) blocks.push(textBlock({ type:'paragraph', text:row.join('  |  ') }, type, width));
  }
  return blocks.filter(block => block.lines.length);
}

function height(block, count = block.lines.length) {
  return (block.pad || 0) * 2 + count * block.leading;
}

function drawFragment(pdf, type, block, width, y, start, count) {
  const { kind, size, leading, pad = 0 } = block;
  const h = height(block, count);
  if (kind === 'quote') {
    pdf.setFillColor('#f4f2ff').roundedRect(left, y, width, h, 4, 4, 'F');
    pdf.setFillColor('#8271ea').rect(left, y + 7, 2.5, h - 14, 'F');
  }
  if (kind === 'table') {
    if (block.shade) pdf.setFillColor(block.header ? '#f8f9fc' : '#eeecfc').rect(left, y, width, h, 'F');
    pdf.setDrawColor(rule).setLineWidth(0.5).line(left, y + h, left + width, y + h);
  }
  const baseline = y + pad + leading / 2 + size * 0.36;
  if (!start && block.marker) {
    type.draw(type.wrap(block.marker, width, block.markerSize)[0], left, baseline, block.markerSize, purple, 0.36);
  }
  if (!start && (kind === 'bullet' || kind === 'speaker')) {
    pdf.setFillColor(purple).circle(left + 4, baseline - 4, kind === 'bullet' ? 2.1 : 3, 'F');
  }
  for (let n = 0; n < count; n++) {
    const line = block.lines[start + n];
    const at = baseline + n * leading;
    if (kind === 'table') {
      let x = left;
      line.forEach((cell, i) => {
        type.draw(cell, x + 10, at, size, block.header ? ink : '#413789', block.header ? 0 : 0.32);
        x += block.widths[i];
      });
    } else type.draw(line, left + block.inset, at, size, block.color, block.weight);
  }
  return y + h;
}

function paginate(pdf, type, blocks, width, top, bottom) {
  // Preflight headings with the start of their text, and table headers with a row.
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    block.minimum = height(block, block.lines.length <= (block.kind === 'table' ? 8 : 4) ? block.lines.length : 2);
    const next = blocks[i + 1];
    if (block.keep && next) block.minimum += Math.min(200, next.before + next.minimum);
  }
  let y = top;
  function nextPage(block) {
    pdf.addPage();
    y = 72;
    if (block.header) y = drawFragment(pdf, type, block.header, width, y, 0, block.header.lines.length);
  }
  for (const block of blocks) {
    const gap = y === top ? 0 : block.before;
    if (y + gap + block.minimum > bottom) nextPage(block);
    else y += gap;
    for (let start = 0; start < block.lines.length;) {
      const remaining = block.lines.length - start;
      const fits = Math.floor((bottom - y - 2 * (block.pad || 0)) / block.leading);
      let count = Math.min(remaining, fits);
      if (remaining - count === 1 && count > 2) count--;
      y = drawFragment(pdf, type, block, width, y, start, count);
      start += count;
      if (start < block.lines.length) nextPage(block);
    }
  }
}

function pageFurniture(pdf, type, title, width, pageHeight) {
  const total = pdf.getNumberOfPages();
  const right = left + width;
  const date = new Date();
  const stamp = '导出于  ' + date.getFullYear() + '.' + twoDigits(date.getMonth() + 1) + '.' + twoDigits(date.getDate());
  const short = Array.from(title).length > 32 ? Array.from(title).slice(0, 31).join('') + '…' : title;
  for (let i = 1; i <= total; i++) {
    pdf.setPage(i);
    if (i > 1) {
      pdf.setFont('helvetica', 'bold').setFontSize(11).setTextColor(purple).text('MyArchive', left, 43);
      pdf.setFont('NotoSansSC', 'normal');
      type.draw(type.wrap(short, width, 9)[0], right - type.measure(short, 9), 43, 9, muted);
      pdf.setDrawColor(rule).setLineWidth(0.7).line(left, 55, right, 55);
    }
    const y = pageHeight - 42;
    pdf.setDrawColor(rule).setLineWidth(0.7).line(left, y - 16, right, y - 16);
    pdf.setFontSize(9).setTextColor(muted).text(stamp, left, y);
    pdf.setTextColor(purple).text(twoDigits(i) + '   /   ' + twoDigits(total), right, y, { align:'right' });
  }
}

export async function createChatPdf(artifact) {
  const pdf = new jsPDF({ unit:'pt', format:'a4', compress:true, putOnlyUsedFonts:true, precision:3 });
  await registerFont(pdf);
  const type = createTypography(pdf);
  const width = pdf.internal.pageSize.getWidth() - 2 * left;
  const pageHeight = pdf.internal.pageSize.getHeight();
  const title = String(artifact.title || '').trim().replace(/\s+/g, ' ').replace(/^#{1,6} /, '').replace(/^\*\*(.+)\*\*$/, '$1') || 'MyArchive 对话整理';
  const content = parsePdfContent({ title, content:artifact.content });
  pdf.setProperties({ title, creator:'MyArchive' });
  pdf.setLanguage('zh-CN');
  const blocks = layoutBlocks(content, type, width);
  const top = masthead(pdf, type, title === 'MyArchive 对话整理' ? '对话整理' : title, width, blocks);
  paginate(pdf, type, blocks, width, top, pageHeight - 74);
  pageFurniture(pdf, type, title, width, pageHeight);
  return pdf.output('blob');
}
