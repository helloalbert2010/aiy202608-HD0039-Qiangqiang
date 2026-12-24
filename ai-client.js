const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/chat/completions';
const GLM_ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
const GLM_TRANSCRIPTION_ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/audio/transcriptions';
const GLM_FILES_ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/files';

async function requestModel(action, url, credentials, body, signal) {
  const accessCode = credentials?.accessCode;
  const token = accessCode || credentials;
  if (!token) throw new Error('请先在设置中配置模型');

  const headers = { Authorization: 'Bearer ' + token };
  if (body instanceof FormData) {
    if (accessCode) body.set('action', action);
  } else {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(accessCode ? { action, body } : body);
    if (accessCode && new TextEncoder().encode(body).byteLength > 4000000) {
      throw new Error('发送给模型的内容超过 4 MB');
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });

  try {
    const response = await fetch(accessCode ? '/api/archive-ai' : url, {
      method: 'POST',
      headers,
      body,
      signal: controller.signal
    });
    if (response.status === 401 || response.status === 403) {
      throw new Error(accessCode ? '请在设置中检查 AI 访问码' : '请在设置中检查 API Key');
    }
    if (response.status === 413) throw new Error('发送给模型的内容超过大小限制');
    if (!response.ok) throw new Error('模型请求失败（' + response.status + '）');
    return await response.json();
  } catch (error) {
    if (signal?.aborted) throw error;
    if (controller.signal.aborted) throw new Error('模型响应超时，请重试');
    if (error instanceof TypeError) throw new Error('无法连接模型服务');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

function modelContent(data) {
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('模型没有返回有效内容');
  return content;
}

export async function analyzeTextWithDeepSeek(apiKey, prompt) {
  const data = await requestModel('text', DEEPSEEK_ENDPOINT, apiKey, {
    model: 'deepseek-v4-pro',
    messages: [
      { role: 'system', content: '你是一名严谨的学生经历档案整理助手。只使用输入中的事实，不确定内容必须明确标注。请输出结构化 JSON。' },
      { role: 'user', content: prompt }
    ],
    thinking: { type: 'disabled' },
    response_format: { type: 'json_object' },
    max_tokens: 3000,
    temperature: 0.2
  });
  return modelContent(data);
}

const PDF_GUIDE = [
  '生成 PDF 时，reply 简短说明整理了什么，把可直接交付给读者的完整成稿放在 document.content 字符串里。title 用具体、简短的纯文本标题，正文不要重复标题、用户指令或下载提示。',
  '遵循用户指定的文体和原文要求。复盘、报告等先写一两句核心发现，可用 > 标出，再用 ## 具体小标题分节，必要时用 ### 分层。简历突出行动和成果。信件、文书或短文保留自然段落，不强加摘要、分节或列表。',
  '每个段落或标题单独一行。并列要点用 - ，步骤用 1. 等编号，少量关键词可用 **加粗**。仅在有可比信息时使用带表头和分隔行的 Markdown 表格，控制在 2 至 4 列，单元格写短语。',
  '只使用材料支持的事实，保留不确定性，不为排版编造日期、数字、引语或成果。不要输出 HTML、代码围栏、装饰符、页码或排版说明。'
].join('\n');

export async function chatWithDeepSeek(apiKey, messages, records, notes = [], selectedRecordIds = [], signal) {
  const selectedIds = new Set(selectedRecordIds);
  const orderedRecords = (records || []).slice().sort((a, b) => Number(selectedIds.has(b.id)) - Number(selectedIds.has(a.id)));
  const history = messages.slice(-12).map((message) => ({
    role:message.role,
    content:String(message.content || '').slice(-4000)
  }));
  const recordContext = [];
  let recordBudget = 75000;
  for (const record of orderedRecords) {
    const item = {
      id: record.id,
      title: record.title,
      category: record.category,
      date: record.date,
      summary: String(record.aiDescription || record.description || '').slice(0, selectedIds.has(record.id) ? 2500 : 500),
      keywords: (record.keywords || []).slice(0, 12)
    };
    const size = JSON.stringify(item).length + 1;
    if (size > recordBudget) continue;
    recordBudget -= size;
    recordContext.push(item);
  }
  const noteContext = [];
  let noteBudget = 22000;
  for (const note of notes || []) {
    const item = { id:note.id, date:note.date, createdAt:note.createdAt, content:String(note.content || '').slice(0, 500) };
    const size = JSON.stringify(item).length + 1;
    if (size > noteBudget) continue;
    noteBudget -= size;
    noteContext.push(item);
  }
  const pdfInstructions = /pdf/i.test(history.at(-1)?.content) ? PDF_GUIDE + '\n' : '';
  const data = await requestModel('text', DEEPSEEK_ENDPOINT, apiKey, {
    model: 'deepseek-v4-pro',
    messages: [
      {
        role: 'system',
        content: '你是 MyArchive 的长期经历助手。你可以同时参考用户的正式事件经历和随手记来理解用户，但只有用户明确需要筛选、回顾或改写经历时才推荐正式事件记录。不要把随手记编造成正式事件，也不要为随手记返回 recordId。用户在本轮明确引用的事件必须优先回答，并允许一次引用多个事件。需求不清楚时，一次只追问一个最有帮助的问题。如果用户想新建或记录一段经历，先自然回应并简短复述已经听到的信息，再用温和、容易展开的方式一次只问一个具体问题；按“发生了什么、用户做了什么、结果或影响”逐步了解，已经说过的不要重复询问。禁止一次列出标题、主题、角色、收获等信息清单，也不要像填写问卷一样连续发问。当用户要求 Word 或 PDF 时，先正常完成内容，再返回可下载文档描述。请输出 JSON：{"reply":"给用户看的自然语言回复","intent":"chat|retrieve|rewrite|document","recordIds":["匹配的正式事件 id"],"document":{"format":"word|pdf","title":"文档标题","content":"完整文档正文"}|null}。\n' + pdfInstructions + '本轮明确引用的事件 id：' + JSON.stringify(selectedRecordIds) + '。正式事件经历如下：' + JSON.stringify(recordContext) + '。用户随手记如下：' + JSON.stringify(noteContext)
      },
      ...history
    ],
    thinking: { type: 'disabled' },
    response_format: { type: 'json_object' },
    max_tokens: 4000,
    temperature: 0.55
  }, signal);
  return modelContent(data);
}

export async function synthesizeEventForRetrieval(apiKey, event, analyses = []) {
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
  return analyzeTextWithDeepSeek(apiKey, prompt);
}

export async function analyzeMediaWithGlm(apiKey, input) {
  if (input.mediaType === 'audio') throw new Error('音频必须使用专用语音转写接口');
  const content = [{ type: 'text', text: input.prompt }];
  if (input.dataUrl) content.push({ type: 'image_url', image_url: { url: input.dataUrl } });
  const data = await requestModel('vision', GLM_ENDPOINT, apiKey, {
    model: 'glm-5v-turbo',
    messages: [{ role: 'user', content }],
    temperature: 0.1
  });
  return modelContent(data);
}

export async function extractDocumentWithGlm(credentials, file) {
  const form = new FormData();
  form.append('file', file, file.name || 'document');
  if (credentials?.accessCode) {
    if (file.size > 3900000) throw new Error('文档超过 3.9 MB，已跳过正文分析');
    const data = await requestModel('document', GLM_FILES_ENDPOINT, credentials, form);
    if (typeof data.text !== 'string' || !data.text.trim()) throw new Error('文档未返回可读文字');
    return data.text.trim();
  }

  form.append('purpose', 'file-extract');
  const upload = await requestModel('document', GLM_FILES_ENDPOINT, credentials, form);
  const id = upload.id || upload.file_id || upload.data?.id || upload.data?.file_id;
  if (!id) throw new Error('文件服务未返回文档编号');

  const url = GLM_FILES_ENDPOINT + '/' + encodeURIComponent(id);
  const headers = { Authorization: 'Bearer ' + credentials };
  try {
    const response = await fetch(url + '/content', { headers, signal: AbortSignal.timeout(45000) });
    if (!response.ok) throw new Error('文档正文读取失败（' + response.status + '）');
    const raw = await response.text();
    let text = raw;
    if (response.headers.get('content-type')?.includes('application/json')) {
      const data = JSON.parse(raw);
      text = data.content || data.text || data.result || data.data?.content || data.data?.text;
    }
    if (typeof text !== 'string' || !text.trim()) throw new Error('文档未返回可读文字');
    return text.trim();
  } finally {
    await fetch(url, { method: 'DELETE', headers, signal: AbortSignal.timeout(5000) }).catch(() => {});
  }
}

export async function transcribeAudioWithGlm(apiKey, audioBlob, filename = 'experience-recording.wav') {
  const form = new FormData();
  form.append('model', 'glm-asr-2512');
  form.append('file', audioBlob, filename);
  const data = await requestModel('transcription', GLM_TRANSCRIPTION_ENDPOINT, apiKey, form);
  const transcript = data.text || data.result || data.transcript || data.choices?.[0]?.message?.content;
  if (typeof transcript !== 'string' || !transcript.trim()) throw new Error('接口没有返回转写文字');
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
