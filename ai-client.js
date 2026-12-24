const ARCHIVE_AI_ENDPOINT = '/api/archive-ai';
export const publicAiDemo = typeof __ARCHIVE_AI_PUBLIC_DEMO__ !== 'undefined' && __ARCHIVE_AI_PUBLIC_DEMO__;

async function requestDeepSeek(accessCode, body, signal) {
  return requestArchiveAi(accessCode, { action:'text', body }, signal);
}

const PDF_GUIDE = [
  '生成 PDF 时，reply 简短说明整理了什么，把可直接交付给读者的完整成稿放在 document.content 字符串里。title 用具体、简短的纯文本标题，正文不要重复标题、用户指令或下载提示。',
  '遵循用户指定的文体和原文要求。复盘、报告等先写一两句核心发现，可用 > 标出，再用 ## 具体小标题分节，必要时用 ### 分层。简历突出行动和成果。信件、文书或短文保留自然段落，不强加摘要、分节或列表。',
  '每个段落或标题单独一行。并列要点用 - ，步骤用 1. 等编号，少量关键词可用 **加粗**。仅在有可比信息时使用带表头和分隔行的 Markdown 表格，控制在 2 至 4 列，单元格写短语。',
  '只使用材料支持的事实，保留不确定性，不为排版编造日期、数字、引语或成果。不要输出 HTML、代码围栏、装饰符、页码或排版说明。'
].join('\n');

function boundedContext(items, budget, project) {
  const selected = [];
  for (const item of items) {
    const entry = project(item);
    const cost = JSON.stringify(entry).length + 1;
    if (cost > budget) continue;
    selected.push(entry);
    budget -= cost;
  }
  return selected;
}
function clearArchiveAiAuth() {
  localStorage.removeItem('ji-ai-auth-expiry-v1');
  sessionStorage.removeItem('ji-ai-access-code-v1');
  try {
    const settings = JSON.parse(localStorage.getItem('ji-settings-v1') || '{}');
    delete settings.deepseek;
    delete settings.glm;
    localStorage.setItem('ji-settings-v1', JSON.stringify(settings));
  } catch {
    localStorage.removeItem('ji-settings-v1');
  }
}

function handleArchiveAiUnauthorized() {
  clearArchiveAiAuth();
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('archive-ai-auth-expired'));
}

export async function loginArchiveAi(accessCode) {
  const code = String(accessCode || '').trim();
  if (!/^[!-~]{32,128}$/.test(code)) throw new Error('请输入站点 AI 访问码');
  const response = await fetch(ARCHIVE_AI_ENDPOINT, {
    method:'POST',
    headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer ' + code, 'X-Archive-AI':'1' },
    credentials:'same-origin',
    body:JSON.stringify({ action:'login' })
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !Number.isFinite(result?.expiresAt) || result.expiresAt <= Date.now()) {
    throw new Error(result?.message || '站点 AI 登录失败');
  }
  localStorage.setItem('ji-ai-auth-expiry-v1', String(Math.floor(result.expiresAt)));
  sessionStorage.removeItem('ji-ai-access-code-v1');
  return result;
}

export async function logoutArchiveAi() {
  const response = await fetch(ARCHIVE_AI_ENDPOINT, {
    method:'POST',
    headers:{ 'Content-Type':'application/json', 'X-Archive-AI':'1' },
    credentials:'same-origin',
    body:JSON.stringify({ action:'logout' })
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.message || '站点 AI 退出失败');
  clearArchiveAiAuth();
  return result;
}

async function requestArchiveAi(accessCode, body, signal) {
  const token = publicAiDemo || accessCode === 'session' ? '' : String(accessCode || '').trim();
  if (!publicAiDemo && !token && accessCode !== 'session') throw new Error('请先在设置页登录 AI');
  const multipart = body instanceof FormData;
  const headers = { 'X-Archive-AI':'1' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (!multipart) headers['Content-Type'] = 'application/json';
  const options = {
    method:'POST', headers, credentials:publicAiDemo ? 'omit' : 'same-origin',
    mode:'same-origin', redirect:'error', body:multipart ? body : JSON.stringify(body)
  };
  if (signal) options.signal = signal;
  const response = await fetch(ARCHIVE_AI_ENDPOINT, options);
  const result = await response.json().catch(() => null);
  if (response.status === 401 && !publicAiDemo) {
    handleArchiveAiUnauthorized();
    throw new Error('AI 登录已过期，请到设置页重新登录');
  }
  if (!response.ok || !result) throw new Error(result?.message || result?.error || '站点 AI 服务暂不可用');
  return result;
}

export async function analyzeTextWithDeepSeek(accessCode, prompt) {
  const data = await requestDeepSeek(accessCode, {
    messages: [
      { role: 'system', content: '你是一名严谨的学生经历档案整理助手。只使用输入中的事实，不确定内容必须明确标注。请输出结构化 JSON。' },
      { role: 'user', content: prompt }
    ],
    response_format: { type: 'json_object' },
    temperature: 0.2
  });
  return data.choices?.[0]?.message?.content || '';
}

export async function chatWithDeepSeek(accessCode, messages, records, notes = [], selectedRecordIds = [], signal) {
  const referenced = new Set(selectedRecordIds);
  const orderedRecords = [...(records || [])].sort((a, b) =>
    Number(referenced.has(b.id)) - Number(referenced.has(a.id))
  );
  const recordContext = boundedContext(orderedRecords, 42_000, (record) => ({
    id: record.id,
    title: record.title,
    category: record.category,
    date: record.date,
    summary: String(record.aiDescription || record.description || '').slice(0, 2500),
    keywords: record.keywords || []
  }));
  const noteContext = boundedContext(notes || [], 12_000, (note) => ({
    id: note.id,
    date: note.date,
    createdAt: note.createdAt,
    content: String(note.content || '').slice(0, 1600)
  }));
  const history = messages.slice(-12).map((message) => ({
    role:message.role,
    content:String(message.content || '').slice(0, 3000)
  }));
  const pdfInstructions = /pdf/i.test(history.at(-1)?.content) ? PDF_GUIDE + '\n' : '';
  const data = await requestDeepSeek(accessCode, {
    messages: [
      {
        role: 'system',
        content: '你是 MyArchive 的长期经历助手。你可以同时参考用户的正式事件经历和随手记来理解用户，但只有用户明确需要筛选、回顾或改写经历时才推荐正式事件记录。不要把随手记编造成正式事件，也不要为随手记返回 recordId。用户在本轮明确引用的事件必须优先回答，并允许一次引用多个事件。需求不清楚时，一次只追问一个最有帮助的问题。如果用户想新建或记录一段经历，先自然回应并简短复述已经听到的信息，再用温和、容易展开的方式一次只问一个具体问题；按“发生了什么、用户做了什么、结果或影响”逐步了解，已经说过的不要重复询问。禁止一次列出标题、主题、角色、收获等信息清单，也不要像填写问卷一样连续发问。当用户要求 Word 或 PDF 时，先正常完成内容，再返回可下载文档描述。请输出 JSON：{"reply":"给用户看的自然语言回复","intent":"chat|retrieve|rewrite|document","recordIds":["匹配的正式事件 id"],"document":{"format":"word|pdf","title":"文档标题","content":"完整文档正文"}|null}。\n' + pdfInstructions + '本轮明确引用的事件 id：' + JSON.stringify(selectedRecordIds) + '。正式事件经历如下：' + JSON.stringify(recordContext) + '。用户随手记如下：' + JSON.stringify(noteContext)
      },
      ...history
    ],
    response_format: { type: 'json_object' },
    temperature: 0.55
  }, signal);
  return data.choices?.[0]?.message?.content || '';
}

export async function synthesizeEventForRetrieval(accessCode, event, analyses = []) {
  const prompt = [
    '请把以下学生事件资料整理为供经历库检索和后续对话理解使用的结构化摘要。',
    '输出 JSON，字段必须为：title、category、date、aiDescription、keywords、uncertainties。',
    'aiDescription 要求：',
    '1. 用第三人称客观复述事件本身，写清时间、地点、参与对象、发生了什么、学生做了什么、结果、感受和后续意向；',
    '2. 只写资料中能确认的事实，原文中的“可能、应该、记不清”等不确定性必须保留；',
    '3. 适合未来按人物、活动、物品、行为、主题、情绪和目标检索；',
    '4. 不评价学生，不使用“体现了、展现了、说明了……能力、这段经历可以”等评语或建议；',
    '5. 不要求用户补充信息，缺失项放进 uncertainties；正文控制在 120 至 350 个汉字。',
    '6. 活动日期已由前端按“用户手动选择 > 文字中的明确日期证据 > 默认今天”的规则确定。必须原样返回输入 date；当 dateSource 为 default-today 时，不得仅凭模糊措辞改成其他日期，也不要把日期列为不确定项。',
    '可选分类：' + event.categories.join('、'),
    '事件基本信息：' + JSON.stringify({ title:event.title, category:event.category, date:event.date, dateSource:event.dateSource, description:event.description }),
    '各输入项的独立分析：' + JSON.stringify(analyses)
  ].join('\n');
  return analyzeTextWithDeepSeek(accessCode, prompt);
}

export async function analyzeMediaWithGlm(accessCode, input) {
  if (input.mediaType === 'audio') throw new Error('音频必须使用专用语音转写接口');
  const content = [{ type: 'text', text: input.prompt }];
  if (input.dataUrl) content.push({ type: 'image_url', image_url: { url: input.dataUrl } });
  const data = await requestArchiveAi(accessCode, { action:'vision', body:{ messages:[{ role:'user', content }], temperature:0.1 } });
  return data.choices?.[0]?.message?.content || '';
}

export async function transcribeAudioWithGlm(accessCode, audioBlob, filename = 'experience-recording.wav') {
  const form = new FormData();
  form.append('action', 'transcription');
  form.append('file', audioBlob, filename);
  const data = await requestArchiveAi(accessCode, form);
  const transcript = data.text || data.result || data.transcript || data.choices?.[0]?.message?.content;
  if (!transcript) throw new Error('接口没有返回转写文字');
  return transcript;
}

function wavSegment(source, dataStart, dataEnd, format) {
  const payload = source.slice(dataStart, dataEnd);
  const buffer = new ArrayBuffer(44 + payload.byteLength);
  const view = new DataView(buffer);
  const write = (offset, value) => Array.from(value).forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  write(0, 'RIFF');
  view.setUint32(4, 36 + payload.byteLength, true);
  write(8, 'WAVE'); write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, format.channels, true);
  view.setUint32(24, format.sampleRate, true);
  view.setUint32(28, format.byteRate, true);
  view.setUint16(32, format.blockAlign, true);
  view.setUint16(34, format.bitsPerSample, true);
  write(36, 'data');
  view.setUint32(40, payload.byteLength, true);
  new Uint8Array(buffer, 44).set(new Uint8Array(payload));
  return new Blob([buffer], { type: 'audio/wav' });
}


export async function extractDocumentWithGlm(accessCode, file) {
  const form = new FormData();
  form.append('action', 'document');
  form.append('file', file, file.name);
  const data = await requestArchiveAi(accessCode, form);
  if (typeof data.text !== 'string' || !data.text.trim()) throw new Error('接口没有返回文档正文');
  return data.text;
}

export async function transcribeAudioSequentially(apiKey, wavBlob, options = {}) {
  const source = await wavBlob.arrayBuffer();
  const view = new DataView(source);
  if (source.byteLength < 44 || String.fromCharCode(...new Uint8Array(source, 0, 4)) !== 'RIFF') {
    return transcribeAudioWithGlm(apiKey, wavBlob, options.filename || 'experience-recording.wav');
  }
  const channels = view.getUint16(22, true);
  const sampleRate = view.getUint32(24, true);
  const byteRate = view.getUint32(28, true);
  const blockAlign = view.getUint16(32, true);
  const bitsPerSample = view.getUint16(34, true);
  const bytesPerSegment = Math.max(blockAlign, Math.floor(byteRate * 29 / blockAlign) * blockAlign);
  const dataStart = 44;
  const dataLength = Math.max(0, Math.min(view.getUint32(40, true), source.byteLength - dataStart));
  const total = Math.max(1, Math.ceil(dataLength / bytesPerSegment));
  const transcripts = [];
  for (let index = 0; index < total; index += 1) {
    const start = dataStart + index * bytesPerSegment;
    const end = Math.min(dataStart + dataLength, start + bytesPerSegment);
    const segment = wavSegment(source, start, end, { channels, sampleRate, byteRate, blockAlign, bitsPerSample });
    if (options.onProgress) options.onProgress(index + 1, total);
    transcripts.push(await transcribeAudioWithGlm(apiKey, segment, 'recording-' + String(index + 1).padStart(2, '0') + '-of-' + String(total).padStart(2, '0') + '.wav'));
  }
  return transcripts.map((part) => String(part || '').trim()).filter(Boolean).join('\n');
}

// Media requests are intentionally awaited one by one so the same key is never
// used for concurrent analysis. The final synthesis runs only after they finish.
export async function analyzeEventSequentially(event, keys) {
  const analyses = [];
  if (event.description) {
    analyses.push({ type: 'text', result: await analyzeTextWithDeepSeek(keys.deepseek, '分析以下活动原始记录：\n' + event.description) });
  }
  for (const document of event.documents || []) {
    analyses.push({ type: 'document', name: document.name, result: await analyzeMediaWithGlm(keys.glm, { prompt: '读取这份活动文档，提取活动名称、日期、参与者行动和可核实结果。', dataUrl: document.dataUrl }) });
  }
  for (const photo of event.photos || []) {
    analyses.push({ type: 'photo', name: photo.name, result: await analyzeMediaWithGlm(keys.glm, { prompt: '分析这张活动照片。描述可见事实，并指出不能确认的信息。', dataUrl: photo.dataUrl }) });
  }
  if (event.transcript) {
    analyses.push({ type: 'voice', result: await analyzeMediaWithGlm(keys.glm, { prompt: '整理这段语音转写，提取事件事实、学生行动和个人感受。\n' + event.transcript }) });
  }
  const synthesisPrompt = '根据以下分项分析生成事件标题、活动分类、活动时间、详细描述和待补充信息。只输出 JSON：\n' + JSON.stringify(analyses);
  return analyzeTextWithDeepSeek(keys.deepseek, synthesisPrompt);
}
