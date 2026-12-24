const chapter = /^([一二三四五六七八九十百]+[、.．]|第[一二三四五六七八九十百零〇\d]+(?:章|节|篇|部分)|[（(][一二三四五六七八九十]+[）)])\s*(.+)$/;
const numbered = /^(\d+[.．](?!\d)|\d+[、)）]|[（(]\d+[）)])\s*(.+)$/;

function unbold(text) {
  const match = text.match(/^\*\*(.+)\*\*$/);
  return match && !match[1].includes('**') ? match[1].trim() : text;
}

function heading(text, type = 'heading') {
  const title = unbold(text);
  const parts = title.match(chapter) || title.match(numbered);
  return parts ? { type, marker:parts[1], text:unbold(parts[2]) } : { type, text:title };
}

function cells(line) {
  return line.replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll('\\|', '|'));
}

function readTable(lines, index) {
  if (!lines[index].includes('|') || !lines[index + 1]?.includes('|')) return null;
  const separator = cells(lines[index + 1]);
  if (separator.length < 2 || !separator.every(cell => /^:?-+:?$/.test(cell))) return null;
  const rows = [cells(lines[index])];
  if (rows[0].length !== separator.length) return null;
  for (let i = index + 2; lines[i]?.includes('|'); i++) {
    const row = cells(lines[i]);
    if (row.length !== separator.length) break;
    rows.push(row);
  }
  return { type:'table', rows };
}

function parseLine(line) {
  const hash = line.match(/^(#{1,6})\s+(.+)$/);
  if (hash) return heading(hash[2], hash[1].length > 2 ? 'subheading' : 'heading');
  if (/^(我|助手)$/.test(line)) return { type:'speaker', text:line };
  if (/^>\s*\S/.test(line)) return { type:'quote', text:line.slice(1).trim() };
  if (/^[-*+•]\s+/.test(line)) return { type:'bullet', text:line.slice(1).trim() };
  const title = unbold(line);
  if (title.length <= 48 && !/[。！？；!?;]$/.test(title)) {
    if (chapter.test(title)) return heading(title, /^[（(]/.test(title) ? 'subheading' : 'heading');
    if (title !== line) return heading(title, 'subheading');
  }
  const item = line.match(numbered);
  if (item) return { type:'number', marker:item[1], text:item[2] };
  return { type:'paragraph', text:line };
}

// Both the original chat artifacts and new Markdown documents are plain text.
export function parsePdfContent({ title, content }) {
  const lines = String(content || '').trim().split(/\r\n?|\n/).map(line => line.trim());
  if (/^```(?:markdown|md)$/i.test(lines[0]) && lines.at(-1) === '```') {
    lines.shift();
    lines.pop();
  }
  const blocks = [];
  const documentTitle = String(title || '').trim();
  const hasRecordInfo = i => /^日期[：:]/.test(lines[i]) && /^分类[：:]/.test(lines[i + 1]);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || /^(?:-{3,}|\*{3,}|_{3,})$/.test(line)) continue;
    if (!blocks.length && unbold(line.replace(/^#{1,6}\s+/, '')) === documentTitle) continue;
    // artifactFromRecords writes a numbered record title immediately before the date and category.
    if (hasRecordInfo(i + 1) && numbered.test(line)) {
      const record = heading(line);
      if (blocks.length || record.text !== documentTitle) blocks.push(record);
    } else if (hasRecordInfo(i)) {
      blocks.push({ type:'meta', text:line + '  ·  ' + lines[++i] });
    } else {
      const table = readTable(lines, i);
      blocks.push(table || parseLine(line));
      if (table) i += table.rows.length; // Include the separator after the header.
    }
  }
  return blocks;
}
