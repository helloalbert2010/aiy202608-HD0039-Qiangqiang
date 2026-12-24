import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { jsPDF } from 'jspdf';
import { parsePdfContent } from '../pdf-content.js';
import { createTypography } from '../pdf-text.js';

const parse = (content, title = '项目复盘') => parsePdfContent({ title, content });
assert.deepEqual(parse([
  '# **项目复盘**', '', '> 先验证需求。', '## 一、**现场观察**', '这次有 **三组** 同学参与。',
  '### 下一步', '- 检查记录', '2. 约访同学', '---', '## 对照',
  '| 方案 | 结果 |', '| :--- | ---: |', '| A \\| B | 通过 |', '表格之后的文字。'
].join('\r\n')), [
  { type:'quote', text:'先验证需求。' },
  { type:'heading', marker:'一、', text:'现场观察' },
  { type:'paragraph', text:'这次有 **三组** 同学参与。' },
  { type:'subheading', text:'下一步' },
  { type:'bullet', text:'检查记录' },
  { type:'number', marker:'2.', text:'约访同学' },
  { type:'heading', text:'对照' },
  { type:'table', rows:[['方案', '结果'], ['A | B', '通过']] },
  { type:'paragraph', text:'表格之后的文字。' }
]);

const record = '1. 春季调研\n日期：2026 / 03 / 05\n分类：探索类活动\n\n走访社区。';
assert.deepEqual(parse('春季调研\n\n' + record, '春季调研'), [
  { type:'meta', text:'日期：2026 / 03 / 05  ·  分类：探索类活动' },
  { type:'paragraph', text:'走访社区。' }
]);
const comparison = parse(record + '\n\n2. 秋季调研\n日期：待补充时间\n分类：待分类\n\n复访。');
assert.deepEqual(comparison.map(block => block.type), ['heading', 'meta', 'paragraph', 'heading', 'meta', 'paragraph']);
assert.deepEqual(comparison[3], { type:'heading', marker:'2.', text:'秋季调研' });
assert.deepEqual(parse('我\n申请材料怎么写？\n\n助手\n第一章 活动经历\n（一）背景').map(block => block.type),
  ['speaker', 'paragraph', 'speaker', 'heading', 'subheading']);

const plain = ['2026.04.03', '3.14 是近似值。', 'A | B', '<img src=x>', '**开头** 和 **结尾**', '项目复盘'];
assert.deepEqual(parse(plain.join('\n')), plain.map(text => ({ type:'paragraph', text })));
assert.deepEqual(parse('```markdown\n# 项目复盘\n（1）2026 年调研\n```'), [
  { type:'number', marker:'（1）', text:'2026 年调研' }
]);
assert.deepEqual(parse('   '), []);

// Use the same glyph metrics as the downloaded document, including narrow cells.
const pdf = new jsPDF({ unit:'pt' });
const font = import.meta.resolve('@expo-google-fonts/noto-sans-sc/400Regular/NotoSansSC_400Regular.ttf');
pdf.addFileToVFS('NotoSansSC.ttf', readFileSync(new URL(font), 'latin1'));
pdf.addFont('NotoSansSC.ttf', 'NotoSansSC', 'normal');
pdf.setFont('NotoSansSC');
const { wrap } = createTypography(pdf);
const textOf = line => line.map(run => run.text).join('');
for (const sample of ['.WWWWWWWWWWWW', '英文MyArchive混排', '前🌱后', '2026年春季调研（初稿）']) {
  const lines = wrap(sample, 30, 10);
  assert.equal(lines.map(textOf).join(''), sample);
  for (const line of lines) assert.ok(line.reduce((sum, run) => sum + run.width, 0) <= 30);
}
assert.deepEqual(wrap('城市观察，做好记录', 40, 10).map(textOf), ['城市观', '察，做好', '记录']);
assert.deepEqual(wrap('第一组。第二组。', 70, 10, true).map(textOf), ['第一组。', '第二组。']);
const emphasis = wrap('共**三组**同学', 100, 10)[0];
assert.equal(textOf(emphasis), '共三组同学');
assert.equal(emphasis[1].bold, true);
console.log('PDF content and typography checks passed.');
