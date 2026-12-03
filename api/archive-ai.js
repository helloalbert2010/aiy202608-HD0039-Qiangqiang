import { isAuthorized } from '../server/archive-access.js';

const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';
const GLM_URL = 'https://open.bigmodel.cn/api/paas/v4';
const MAX_BODY_BYTES = 4_000_000;
const MAX_FILE_BYTES = 3_900_000;
const RATE_LIMIT_PER_MINUTE = 36;

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function limitBody(request) {
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) {
    throw new RequestError(413, '文件或消息超过上传大小限制');
  }
  if (!request.body) throw new RequestError(400, '请求正文为空');

  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new RequestError(413, '文件或消息超过上传大小限制');
    }
    chunks.push(value);
  }
  return new Response(new Blob(chunks), { headers:request.headers });
}

function parseChat(action, body, model) {
  if (!Array.isArray(body?.messages) || !body.messages.length || body.messages.length > 16) {
    throw new RequestError(400, '消息格式无效');
  }
  const messages = body.messages.map((message) => {
    const { role, content } = message || {};
    if (action === 'text' && ['user', 'assistant', 'system'].includes(role) && typeof content === 'string') {
      return { role, content };
    }
    if (action === 'vision' && role === 'user' && Array.isArray(content) && content.length >= 1 && content.length <= 2) {
      const parts = content.map((part) => {
        if (part?.type === 'text' && typeof part.text === 'string' && part.text.length <= 40_000) {
          return { type:'text', text:part.text };
        }
        const url = part?.image_url?.url;
        if (part?.type === 'image_url' && typeof url === 'string' &&
            /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url)) {
          return { type:'image_url', image_url:{ url } };
        }
        throw new RequestError(400, '图片必须是 JPEG、PNG 或 WebP');
      });
      return { role, content:parts };
    }
    throw new RequestError(400, '消息格式无效');
  });
  if (action === 'text' && messages.reduce((length, message) => length + message.content.length, 0) > 160_000) {
    throw new RequestError(413, '消息和引用资料超过大小限制');
  }
  const result = { model, messages, max_tokens:4096 };
  if (action === 'text') result.thinking = { type:'disabled' };
  if (action === 'text' && body.response_format?.type === 'json_object') result.response_format = { type:'json_object' };
  if (Number.isFinite(body.temperature) && body.temperature >= 0 && body.temperature <= 1) result.temperature = body.temperature;
  return result;
}

function parseFile(form, action) {
  const file = form.get('file');
  if (!(file instanceof File) || !file.size) throw new RequestError(400, '请上传有效文件');
  if (file.size > MAX_FILE_BYTES) throw new RequestError(413, '文件超过上传大小限制');
  const allowedExtension = action === 'transcription'
    ? /\.(?:wav|webm|mp3|m4a|ogg|mp4)$/i
    : /\.(?:pdf|docx?)$/i;
  if (!allowedExtension.test(file.name)) throw new RequestError(400, '文件格式不受支持');
  return file;
}

async function prepareRequest(request, env) {
  const body = await limitBody(request);
  const contentType = body.headers.get('content-type') || '';
  if (contentType.startsWith('application/json')) {
    const payload = await body.json().catch(() => null);
    const action = payload?.action;
    if (action !== 'text' && action !== 'vision') throw new RequestError(400, '请求类型无效');
    const model = action === 'text' ? env.DEEPSEEK_MODEL || 'deepseek-v4-pro' : env.GLM_VISION_MODEL || 'glm-5v-turbo';
    const data = parseChat(action, payload.body, model);
    return { action, data };
  }
  if (contentType.startsWith('multipart/form-data;')) {
    const form = await body.formData().catch(() => null);
    const action = form?.get('action');
    if (action !== 'transcription' && action !== 'document') throw new RequestError(400, '请求类型无效');
    return { action, data:parseFile(form, action) };
  }
  throw new RequestError(415, '请求格式不受支持');
}

async function checkQuota(env, requestUpstream) {
  const url = new URL('/rest/v1/rpc/consume_archive_ai_quota', env.SUPABASE_URL);
  if (url.protocol !== 'https:') throw new RequestError(503, 'AI 限流服务尚未配置');
  const headers = { apikey:env.ARCHIVE_AI_SUPABASE_KEY, 'Content-Type':'application/json' };
  if (!env.ARCHIVE_AI_SUPABASE_KEY.startsWith('sb_secret_')) {
    headers.Authorization = 'Bearer ' + env.ARCHIVE_AI_SUPABASE_KEY;
  }
  let response;
  try {
    response = await requestUpstream(url, {
      method:'POST', headers, body:JSON.stringify({ request_limit:RATE_LIMIT_PER_MINUTE }),
      signal:AbortSignal.timeout(4_000)
    });
    if (!response.ok) throw new Error();
    const allowed = await response.json();
    if (allowed === false) throw new RequestError(429, 'AI 请求过于频繁，请稍后重试');
    if (allowed !== true) throw new Error();
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError(503, 'AI 限流服务暂不可用');
  }
}

async function providerResponse(requestUpstream, url, key, options) {
  const response = await requestUpstream(url, {
    ...options,
    headers:{ ...options.headers, Authorization:'Bearer ' + key },
    signal:AbortSignal.timeout(22_000)
  });
  if (!response.ok) throw new RequestError(502, '模型服务请求失败，请稍后重试');
  return response;
}

function extractedText(raw) {
  let result;
  try { result = JSON.parse(raw); } catch { return raw.trim(); }
  const text = result?.content ?? result?.text ?? result?.result ?? result?.data?.content ?? result?.data?.text;
  return typeof text === 'string' ? text.trim() : '';
}

async function extractDocument(file, key, requestUpstream) {
  const form = new FormData();
  form.append('purpose', 'file-extract');
  form.append('file', file);
  const upload = await providerResponse(requestUpstream, GLM_URL + '/files', key, { method:'POST', body:form });
  const result = await upload.json();
  const id = result?.id ?? result?.file_id ?? result?.data?.id ?? result?.data?.file_id;
  if (typeof id !== 'string' || !id) throw new RequestError(502, '模型服务未返回文件标识');
  const url = GLM_URL + '/files/' + encodeURIComponent(id);
  try {
    const response = await providerResponse(requestUpstream, url + '/content', key, { method:'GET' });
    const text = extractedText(await response.text());
    if (!text) throw new RequestError(422, '文档没有可提取的正文');
    return { text:text.slice(0, 40_000) };
  } finally {
    const removal = await requestUpstream(url, {
      method:'DELETE', headers:{ Authorization:'Bearer ' + key }, signal:AbortSignal.timeout(4_000)
    }).catch(() => null);
    if (!removal?.ok && removal?.status !== 404) throw new RequestError(502, '模型服务未确认临时文件已清理');
  }
}

async function callProvider(action, data, key, requestUpstream) {
  if (action === 'document') return extractDocument(data, key, requestUpstream);
  if (action === 'transcription') {
    const form = new FormData();
    form.append('model', 'glm-asr-2512');
    form.append('file', data);
    const response = await providerResponse(requestUpstream, GLM_URL + '/audio/transcriptions', key, { method:'POST', body:form });
    return response.json();
  }
  const url = action === 'text' ? DEEPSEEK_URL : GLM_URL + '/chat/completions';
  const response = await providerResponse(requestUpstream, url, key, {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(data)
  });
  const result = await response.json();
  return { choices:[{ message:{ content:result.choices?.[0]?.message?.content || '' } }] };
}

export async function handleArchiveAi(request, env = process.env, requestUpstream = fetch) {
  const json = (body, status) => Response.json(body, { status, headers:{ 'Cache-Control':'no-store' } });
  try {
    if (request.method !== 'POST') return new Response(null, { status:405, headers:{ Allow:'POST' } });
    if ((env.ARCHIVE_AI_ACCESS_CODE || '').length < 32 || !env.SUPABASE_URL || !env.ARCHIVE_AI_SUPABASE_KEY) {
      throw new RequestError(503, '线上 AI 服务尚未配置');
    }
    if (!isAuthorized(request, env.ARCHIVE_AI_ACCESS_CODE)) throw new RequestError(401, 'AI 访问码无效');
    const { action, data } = await prepareRequest(request, env);
    const key = action === 'text' ? env.DEEPSEEK_API_KEY : env.GLM_API_KEY;
    if (!key) throw new RequestError(503, '此模型服务尚未配置');
    await checkQuota(env, requestUpstream);
    return json(await callProvider(action, data, key, requestUpstream), 200);
  } catch (error) {
    if (error instanceof RequestError) return json({ message:error.message }, error.status);
    if (error?.name === 'TimeoutError') return json({ message:'模型请求超时，请稍后重试' }, 504);
    return json({ message:'AI 服务暂不可用，请稍后重试' }, 502);
  }
}

export default { fetch:request => handleArchiveAi(request) };
