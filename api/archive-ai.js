import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/chat/completions';
const GLM_BASE = 'https://open.bigmodel.cn/api/paas/v4';
const DEFAULT_DEEPSEEK_MODEL = 'deepseek-v4-pro';
const DEFAULT_GLM_VISION_MODEL = 'glm-5v-turbo';
const DEFAULT_GLM_TRANSCRIPTION_MODEL = 'glm-asr-2512';
const MAX_TEXT_JSON_BODY_BYTES = 640 * 1024;
const MAX_VISION_JSON_BODY_BYTES = 4_000_000;
const MAX_MULTIPART_BODY_BYTES = 4_000_000;
const MAX_FILE_BYTES = 3_900_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_INPUT_CHARACTERS = 100_000;
const MAX_MESSAGES = 16;
const MAX_OUTPUT_TOKENS = 4096;
const REQUESTS_PER_MINUTE = 6;
const TRANSCRIPTION_REQUESTS_PER_MINUTE = 21;
const REQUESTS_PER_DAY = 60;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const SESSION_COOKIE = 'archive_ai_session';
const SESSION_TTL_MS = 30 * DAY_MS;
const BODY_TIMEOUT_MS = 8_000;
const PROVIDER_TIMEOUT_MS = 25_000;
const ROLES = new Set(['system', 'user', 'assistant']);
const USAGE_FIELDS = [
  'prompt_tokens', 'completion_tokens', 'total_tokens',
  'prompt_cache_hit_tokens', 'prompt_cache_miss_tokens'
];

class ArchiveAiError extends Error {
  constructor(status, message, options = {}) {
    super(message);
    this.status = status;
    this.headers = options.headers;
    this.providerStatus = options.providerStatus;
  }
}

function json(body, status, extraHeaders = {}) {
  return Response.json(body, { status, headers:{ ...extraHeaders, 'Cache-Control':'no-store' } });
}

// Restrict browser use to the demo site. These headers are not an identity
// check, so anonymous traffic must pass the same cost and input limits.
function isDemoRequest(request) {
  const site = request.headers.get('sec-fetch-site');
  return request.headers.get('x-archive-ai') === '1' &&
    request.headers.get('origin') === new URL(request.url).origin &&
    (!site || site === 'same-origin');
}

function isAuthorized(request, expectedCode) {
  const match = /^Bearer ([!-~]{32,128})$/i.exec(request.headers.get('authorization') ?? '');
  if (!match) return false;
  const digest = (value) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(match[1]), digest(expectedCode));
}

function parseCookies(value) {
  const cookies = new Map();
  for (const part of String(value || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    cookies.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
  }
  return cookies;
}

function sessionSignature(expiresAt, accessCode) {
  return createHmac('sha256', accessCode).update(String(expiresAt)).digest('base64url');
}

function createSessionToken(expiresAt, accessCode) {
  return `${expiresAt}.${sessionSignature(expiresAt, accessCode)}`;
}

function hasValidSession(request, accessCode, now) {
  if (request.headers.get('x-archive-ai') !== '1') return false;
  const token = parseCookies(request.headers.get('cookie')).get(SESSION_COOKIE) || '';
  const match = /^(\d+)\.([A-Za-z0-9_-]{20,128})$/.exec(token);
  if (!match) return false;
  const expiresAt = Number(match[1]);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) return false;
  const received = Buffer.from(match[2]);
  const expected = Buffer.from(sessionSignature(expiresAt, accessCode));
  return received.length === expected.length && timingSafeEqual(received, expected);
}

function sessionCookie(token, maxAge) {
  return `${SESSION_COOKIE}=${token}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Strict`;
}

function sessionHeaders(expiresAt, accessCode) {
  return { 'Set-Cookie':sessionCookie(createSessionToken(expiresAt, accessCode), Math.floor(SESSION_TTL_MS / 1000)) };
}

function clearSessionHeaders() {
  return { 'Set-Cookie':sessionCookie('', 0) };
}

function abortError(status, message) {
  return new ArchiveAiError(status, message);
}

async function readBytes(message, limit, signal) {
  if (Number(message.headers.get('content-length')) > limit) throw abortError(413, '请求正文超过大小限制');
  const reader = message.body?.getReader();
  if (!reader) throw abortError(400, '请求正文格式无效');
  const chunks = [];
  let length = 0;
  const cancelRead = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancelRead, { once:true });
  try {
    signal.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        cancelRead();
        throw abortError(413, '请求正文超过大小限制');
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener('abort', cancelRead);
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
}

async function readJson(message, limit, signal, withBytes = false) {
  const bytes = await readBytes(message, limit, signal);
  let value;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal:true }).decode(bytes)); }
  catch { throw abortError(400, '请求正文格式无效'); }
  return withBytes ? { value, bytes:bytes.byteLength } : value;
}

function validateTextMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > MAX_MESSAGES) {
    throw abortError(400, '消息格式无效');
  }
  let length = 0;
  let hasUserMessage = false;
  const result = messages.map((message) => {
    if (!ROLES.has(message?.role) || typeof message.content !== 'string' || !message.content.trim()) {
      throw abortError(400, '消息格式无效');
    }
    if (message.role === 'user') hasUserMessage = true;
    length += message.content.length;
    if (length > MAX_INPUT_CHARACTERS) throw abortError(413, '消息和引用资料超过大小限制');
    return { role:message.role, content:message.content };
  });
  if (!hasUserMessage) throw abortError(400, '消息中缺少用户输入');
  return result;
}

function prepareJsonRequest(action, body, env) {
  if (action !== 'text' && action !== 'vision') throw abortError(400, '请求类型无效');
  const payload = body?.body || body;
  if (action === 'text') {
    const messages = validateTextMessages(payload?.messages);
    const result = {
      model:env.DEEPSEEK_MODEL || DEFAULT_DEEPSEEK_MODEL,
      messages, max_tokens:MAX_OUTPUT_TOKENS, thinking:{ type:'disabled' }
    };
    if (payload.response_format?.type === 'json_object') result.response_format = { type:'json_object' };
    if (Number.isFinite(payload.temperature) && payload.temperature >= 0 && payload.temperature <= 1) result.temperature = payload.temperature;
    return { action, model:result.model, data:result };
  }
  const messages = payload?.messages;
  if (!Array.isArray(messages) || messages.length !== 1 || messages[0]?.role !== 'user' ||
      !Array.isArray(messages[0].content) || messages[0].content.length < 1 || messages[0].content.length > 2) {
    throw abortError(400, '图片消息格式无效');
  }
  const content = messages[0].content.map((part) => {
    if (part?.type === 'text' && typeof part.text === 'string' && part.text.length <= 40_000) {
      return { type:'text', text:part.text };
    }
    const url = part?.image_url?.url;
    if (part?.type === 'image_url' && typeof url === 'string' &&
        /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url)) {
      if (url.length > MAX_MULTIPART_BODY_BYTES) throw abortError(413, '图片超过大小限制');
      return { type:'image_url', image_url:{ url } };
    }
    throw abortError(400, '图片消息格式无效');
  });
  if (!content.some((part) => part.type === 'text')) throw abortError(400, '图片消息缺少提示文字');
  const result = { model:env.GLM_VISION_MODEL || DEFAULT_GLM_VISION_MODEL, messages:[{ role:'user', content }], max_tokens:MAX_OUTPUT_TOKENS };
  if (Number.isFinite(payload.temperature) && payload.temperature >= 0 && payload.temperature <= 1) result.temperature = payload.temperature;
  return { action, model:result.model, data:result };
}

function createRateLimiter() {
  let minute = -1;
  let day = -1;
  const minuteRequests = new Map();
  let dayRequests = 0;
  return (now, kind = 'model') => {
    const minuteWindow = Math.floor(now / MINUTE_MS);
    const dayWindow = Math.floor(now / DAY_MS);
    if (minuteWindow !== minute) { minute = minuteWindow; minuteRequests.clear(); }
    if (dayWindow !== day) { day = dayWindow; dayRequests = 0; }
    const minuteLimit = kind === 'transcription' ? TRANSCRIPTION_REQUESTS_PER_MINUTE : REQUESTS_PER_MINUTE;
    const count = minuteRequests.get(kind) || 0;
    const waitMs = dayRequests >= REQUESTS_PER_DAY ? (day + 1) * DAY_MS - now
      : count >= minuteLimit ? (minute + 1) * MINUTE_MS - now : 0;
    if (waitMs > 0) throw new ArchiveAiError(429, '已达到 AI 请求上限，请稍后重试', { headers:{ 'Retry-After':String(Math.ceil(waitMs / 1000)) } });
    minuteRequests.set(kind, count + 1);
    dayRequests += 1;
  };
}

function usageMetadata(usage) {
  const safeUsage = {};
  for (const key of USAGE_FIELDS) if (Number.isSafeInteger(usage?.[key]) && usage[key] >= 0) safeUsage[key] = usage[key];
  const reasoningTokens = usage?.completion_tokens_details?.reasoning_tokens;
  if (Number.isSafeInteger(reasoningTokens) && reasoningTokens >= 0) safeUsage.reasoning_tokens = reasoningTokens;
  return safeUsage;
}

function parseFile(form, action) {
  const file = form.get('file');
  if (!(file instanceof File) || !file.size) throw abortError(400, '请上传有效文件');
  const allowed = action === 'transcription' ? /\.(?:wav|webm|mp3|m4a|ogg|mp4)$/i : /\.(?:pdf|docx?)$/i;
  if (file.size > MAX_FILE_BYTES) throw abortError(413, '文件超过上传大小限制');
  if (!allowed.test(file.name)) throw abortError(400, '文件格式不受支持');
  return file;
}

async function providerResponse(fetchUpstream, url, key, options) {
  const response = await fetchUpstream(url, {
    ...options,
    headers:{ ...(options.headers || {}), Authorization:'Bearer ' + key },
    redirect:'error',
    signal:AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
  });
  if (!response.ok) {
    if (response.body) await response.body.cancel().catch(() => {});
    throw new ArchiveAiError(502, '模型服务请求失败，请稍后重试', { providerStatus:response.status });
  }
  return response;
}

function extractedText(raw) {
  let result;
  try { result = JSON.parse(raw); } catch { return raw.trim(); }
  const text = result?.content ?? result?.text ?? result?.result ?? result?.data?.content ?? result?.data?.text;
  return typeof text === 'string' ? text.trim() : '';
}

async function callDocument(file, key, fetchUpstream) {
  const form = new FormData();
  form.append('purpose', 'file-extract');
  form.append('file', file, file.name);
  const upload = await providerResponse(fetchUpstream, GLM_BASE + '/files', key, { method:'POST', body:form });
  const result = await readJson(upload, MAX_RESPONSE_BYTES, AbortSignal.timeout(PROVIDER_TIMEOUT_MS)).catch(() => null);
  const id = result?.id ?? result?.file_id ?? result?.data?.id ?? result?.data?.file_id;
  if (typeof id !== 'string' || !id) throw new ArchiveAiError(502, '模型服务未返回文件标识');
  const fileUrl = GLM_BASE + '/files/' + encodeURIComponent(id);
  try {
    const content = await providerResponse(fetchUpstream, fileUrl + '/content', key, { method:'GET' });
    const text = extractedText(new TextDecoder().decode(await readBytes(content, MAX_RESPONSE_BYTES, AbortSignal.timeout(PROVIDER_TIMEOUT_MS))));
    if (!text) throw new ArchiveAiError(422, '文档没有可提取的正文');
    return { text:text.slice(0, 40_000) };
  } finally {
    let removal;
    try {
      removal = await fetchUpstream(fileUrl, { method:'DELETE', headers:{ Authorization:'Bearer ' + key }, redirect:'error', signal:AbortSignal.timeout(4_000) });
    } catch { throw new ArchiveAiError(502, '模型服务未确认临时文件已清理'); }
    if (!removal.ok && removal.status !== 404) throw new ArchiveAiError(502, '模型服务未确认临时文件已清理');
  }
}

export function createArchiveAiHandler({
  env = process.env,
  fetchUpstream = globalThis.fetch,
  now = Date.now,
  log = (event) => console.info(JSON.stringify(event))
} = {}) {
  const checkLimit = createRateLimiter();
  return async function handleArchiveAi(request) {
    if (request.method !== 'POST') return json({ message:'此接口仅接受 POST 请求' }, 405, { Allow:'POST' });
    const publicDemo = env.ARCHIVE_AI_PUBLIC_DEMO === 'true';
    const accessCode = env.ARCHIVE_AI_ACCESS_CODE || '';
    if (publicDemo && !isDemoRequest(request)) return json({ message:'请从站内使用 AI 功能' }, 403);
    if (!publicDemo && !/^[!-~]{32,128}$/.test(accessCode)) return json({ message:'线上 AI 服务尚未配置' }, 503);
    const bearerAuthorized = !publicDemo && isAuthorized(request, accessCode);
    const authorized = publicDemo || bearerAuthorized || hasValidSession(request, accessCode, now());
    const canLogout = request.headers.get('x-archive-ai') === '1' &&
      /^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '');
    if (!authorized && !canLogout) return json({ message:'AI 访问码无效' }, 401);
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '') &&
        !/^multipart\/form-data(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
      return json({ message:'请求格式不受支持' }, 415);
    }
    let call;
    let status = 502;
    try {
      const contentType = request.headers.get('content-type') || '';
      let action, model, data, key;
      if (/^multipart\/form-data/i.test(contentType)) {
        const bytes = await readBytes(request, MAX_MULTIPART_BODY_BYTES, AbortSignal.timeout(BODY_TIMEOUT_MS));
        const form = await new Request(request.url, { method:'POST', headers:{ 'Content-Type':contentType }, body:bytes }).formData();
        action = form.get('action');
        if (action !== 'transcription' && action !== 'document') throw abortError(400, '请求类型无效');
        data = parseFile(form, action);
        model = action === 'transcription' ? (env.GLM_TRANSCRIPTION_MODEL || DEFAULT_GLM_TRANSCRIPTION_MODEL) : 'glm-file-extract';
        key = env.GLM_API_KEY?.trim();
        if (!key) throw abortError(503, '此模型服务尚未配置');
      } else {
        const { value:body, bytes } = await readJson(request, authorized ? MAX_VISION_JSON_BODY_BYTES : 1024, AbortSignal.timeout(BODY_TIMEOUT_MS), true);
        if ((body?.action || 'text') === 'text' && bytes > MAX_TEXT_JSON_BODY_BYTES) throw abortError(413, '请求正文超过大小限制');
        action = body?.action || 'text';
        if (!publicDemo && action === 'login') {
          if (!bearerAuthorized) throw abortError(401, 'AI 访问码无效');
          const expiresAt = now() + SESSION_TTL_MS;
          return json({ expiresAt }, 200, sessionHeaders(expiresAt, accessCode));
        }
        if (action === 'logout') return json({ ok:true }, 200, clearSessionHeaders());
        if (!authorized) throw abortError(401, 'AI 访问码无效');
        ({ action, model, data } = prepareJsonRequest(body?.action || 'text', body, env));
        key = action === 'text' ? env.DEEPSEEK_API_KEY?.trim() : env.GLM_API_KEY?.trim();
        if (!key) throw abortError(503, '此模型服务尚未配置');
      }
      checkLimit(now(), action === 'transcription' ? 'transcription' : 'model');
      const vercelId = request.headers.get('x-vercel-id') ?? '';
      call = { requestId:randomUUID(), startedAt:now(), action, model,
        vercelId:/^(?:[a-z]{3}\d::){1,2}[a-z0-9]{1,12}-\d{13}-[a-f0-9]{12}$/i.test(vercelId) ? vercelId : undefined };
      let result;
      if (action === 'document') result = await callDocument(data, key, fetchUpstream);
      else if (action === 'transcription') {
        const form = new FormData();
        form.append('model', model);
        form.append('file', data, data.name);
        const response = await providerResponse(fetchUpstream, GLM_BASE + '/audio/transcriptions', key, { method:'POST', body:form });
        const transcription = await readJson(response, MAX_RESPONSE_BYTES, AbortSignal.timeout(PROVIDER_TIMEOUT_MS));
        const text = transcription?.text ?? transcription?.result ?? transcription?.transcript ?? transcription?.data?.text;
        if (typeof text !== 'string' || !text.trim()) throw abortError(502, '模型服务返回异常，请稍后重试');
        result = { text:text.trim().slice(0, 100_000) };
      } else {
        const endpoint = action === 'text' ? DEEPSEEK_ENDPOINT : GLM_BASE + '/chat/completions';
        const response = await providerResponse(fetchUpstream, endpoint, key, { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(data) });
        let raw;
        try {
          raw = await readJson(response, MAX_RESPONSE_BYTES, AbortSignal.timeout(PROVIDER_TIMEOUT_MS));
        } catch (error) {
          if (error instanceof ArchiveAiError && (error.status === 400 || error.status === 413)) {
            throw abortError(502, '模型服务返回异常，请稍后重试');
          }
          throw error;
        }
        const content = raw?.choices?.[0]?.message?.content;
        if (typeof content !== 'string' || !content.trim()) throw abortError(502, '模型服务返回异常，请稍后重试');
        result = { choices:[{ message:{ content } }] };
        call.usage = usageMetadata(raw.usage);
        if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(raw.id ?? '')) call.providerRequestId = raw.id;
      }
      status = 200;
      return json(result, status);
    } catch (error) {
      if (error instanceof ArchiveAiError) {
        status = error.status;
        if (call && error.providerStatus !== undefined) call.providerStatus = error.providerStatus;
        return json({ message:error.message }, status, error.headers);
      }
      if (error?.name === 'TimeoutError') {
        status = call ? 504 : 408;
        return json({ message:call ? '模型请求超时，请稍后重试' : '读取请求超时，请稍后重试' }, status);
      }
      return json({ message:'AI 服务暂不可用，请稍后重试' }, status);
    } finally {
      if (call) log({ event:'archive_ai_request', time:new Date(call.startedAt).toISOString(), requestId:call.requestId, vercelId:call.vercelId, providerRequestId:call.providerRequestId, model:call.model, action:call.action, status, providerStatus:call.providerStatus, durationMs:Math.max(0, now() - call.startedAt), ...call.usage });
    }
  };
}

const handleArchiveAi = createArchiveAiHandler();
export default { fetch:handleArchiveAi };
