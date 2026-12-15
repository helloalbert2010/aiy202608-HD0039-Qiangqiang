import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/chat/completions';
const DEFAULT_MODEL = 'deepseek-v4-pro';
const MAX_BODY_BYTES = 640 * 1024;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_INPUT_CHARACTERS = 100_000;
const MAX_MESSAGES = 16;
const MAX_OUTPUT_TOKENS = 4096;
const REQUESTS_PER_MINUTE = 6;
const REQUESTS_PER_DAY = 60;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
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

function isAuthorized(request, expectedCode) {
  const match = /^Bearer ([!-~]{32,128})$/i.exec(request.headers.get('authorization') ?? '');
  if (!match) return false;
  const digest = (value) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(match[1]), digest(expectedCode));
}

async function readJson(message, limit, signal, invalid, oversized) {
  if (Number(message.headers.get('content-length')) > limit) throw oversized;
  const reader = message.body?.getReader();
  if (!reader) throw invalid;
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
        throw oversized;
      }
      chunks.push(value);
    }
  } finally {
    signal.removeEventListener('abort', cancelRead);
    reader.releaseLock();
  }
  try {
    const text = new TextDecoder('utf-8', { fatal:true }).decode(Buffer.concat(chunks, length));
    return JSON.parse(text);
  } catch {
    throw invalid;
  }
}

function prepareRequest(body, model) {
  if (!Array.isArray(body?.messages) || body.messages.length < 1 || body.messages.length > MAX_MESSAGES) {
    throw new ArchiveAiError(400, '消息格式无效');
  }
  let length = 0;
  let hasUserMessage = false;
  const messages = body.messages.map((message) => {
    if (!ROLES.has(message?.role) || typeof message.content !== 'string' || !message.content.trim()) {
      throw new ArchiveAiError(400, '消息格式无效');
    }
    if (message.role === 'user') hasUserMessage = true;
    length += message.content.length;
    if (length > MAX_INPUT_CHARACTERS) {
      throw new ArchiveAiError(413, '消息和引用资料超过大小限制');
    }
    return { role:message.role, content:message.content };
  });
  if (!hasUserMessage) throw new ArchiveAiError(400, '消息中缺少用户输入');
  const payload = { model, messages, max_tokens:MAX_OUTPUT_TOKENS, thinking:{ type:'disabled' } };
  if (body.response_format?.type === 'json_object') payload.response_format = { type:'json_object' };
  if (Number.isFinite(body.temperature) && body.temperature >= 0 && body.temperature <= 1) {
    payload.temperature = body.temperature;
  }
  return payload;
}

// One counter per running Vercel instance across all authorized requests.
function createRateLimiter() {
  let minute = -1;
  let day = -1;
  let minuteRequests = 0;
  let dayRequests = 0;
  return (now) => {
    const minuteWindow = Math.floor(now / MINUTE_MS);
    const dayWindow = Math.floor(now / DAY_MS);
    if (minuteWindow !== minute) {
      minute = minuteWindow;
      minuteRequests = 0;
    }
    if (dayWindow !== day) {
      day = dayWindow;
      dayRequests = 0;
    }
    const waitMs = dayRequests >= REQUESTS_PER_DAY ? (day + 1) * DAY_MS - now
      : minuteRequests >= REQUESTS_PER_MINUTE ? (minute + 1) * MINUTE_MS - now : 0;
    if (waitMs > 0) {
      throw new ArchiveAiError(429, '已达到 AI 请求上限，请稍后重试', {
        headers:{ 'Retry-After':String(Math.ceil(waitMs / 1000)) }
      });
    }
    minuteRequests += 1;
    dayRequests += 1;
  };
}

function usageMetadata(usage) {
  const safeUsage = {};
  for (const key of USAGE_FIELDS) {
    if (Number.isSafeInteger(usage?.[key]) && usage[key] >= 0) safeUsage[key] = usage[key];
  }
  const reasoningTokens = usage?.completion_tokens_details?.reasoning_tokens;
  if (Number.isSafeInteger(reasoningTokens) && reasoningTokens >= 0) {
    safeUsage.reasoning_tokens = reasoningTokens;
  }
  return safeUsage;
}

export function createArchiveAiHandler({
  env = process.env,
  fetchUpstream = globalThis.fetch,
  now = Date.now,
  log = (event) => console.info(JSON.stringify(event))
} = {}) {
  const checkLimit = createRateLimiter();

  return async function handleArchiveAi(request) {
    if (request.method !== 'POST') {
      return json({ message:'此接口仅接受 POST 请求' }, 405, { Allow:'POST' });
    }
    const accessCode = env.ARCHIVE_AI_ACCESS_CODE || '';
    if (!/^[!-~]{32,128}$/.test(accessCode)) {
      return json({ message:'线上 AI 服务尚未配置' }, 503);
    }
    if (!isAuthorized(request, accessCode)) {
      return json({ message:'AI 访问码无效' }, 401);
    }
    const key = env.DEEPSEEK_API_KEY?.trim();
    if (!key) {
      return json({ message:'线上 AI 服务尚未配置' }, 503);
    }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) {
      return json({ message:'请求格式不受支持' }, 415);
    }

    let call;
    let status = 502;
    try {
      const body = await readJson(request, MAX_BODY_BYTES, AbortSignal.timeout(BODY_TIMEOUT_MS),
        new ArchiveAiError(400, '请求正文格式无效'), new ArchiveAiError(413, '请求正文超过大小限制'));
      const payload = prepareRequest(body, DEFAULT_MODEL);
      checkLimit(now());
      const vercelId = request.headers.get('x-vercel-id') ?? '';
      call = {
        requestId:randomUUID(),
        startedAt:now(),
        vercelId:/^(?:[a-z]{3}\d::){1,2}[a-z0-9]{1,12}-\d{13}-[a-f0-9]{12}$/i.test(vercelId) ? vercelId : undefined
      };
      const signal = AbortSignal.timeout(PROVIDER_TIMEOUT_MS);
      const upstream = await fetchUpstream(DEEPSEEK_ENDPOINT, {
        method:'POST',
        headers:{ 'Content-Type':'application/json', Authorization:'Bearer ' + key },
        body:JSON.stringify(payload),
        redirect:'error',
        signal
      });
      if (!upstream.ok) {
        void upstream.body?.cancel().catch(() => {});
        throw new ArchiveAiError(502, '模型服务请求失败，请稍后重试', { providerStatus:upstream.status });
      }
      const invalidResponse = new ArchiveAiError(502, '模型服务返回异常，请稍后重试');
      const result = await readJson(upstream, MAX_RESPONSE_BYTES, signal, invalidResponse, invalidResponse);
      call.usage = usageMetadata(result?.usage);
      if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(result?.id ?? '')) {
        call.providerRequestId = result.id;
      }
      const content = result?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) throw invalidResponse;
      status = 200;
      return json({ choices:[{ message:{ content } }] }, status);
    } catch (error) {
      if (error instanceof ArchiveAiError) {
        status = error.status;
        if (call && error.providerStatus) call.providerStatus = error.providerStatus;
        return json({ message:error.message }, status, error.headers);
      }
      if (error?.name === 'TimeoutError') {
        status = call ? 504 : 408;
        return json({ message:call ? '模型请求超时，请稍后重试' : '读取请求超时，请稍后重试' }, status);
      }
      return json({ message:'AI 服务暂不可用，请稍后重试' }, status);
    } finally {
      if (call) {
        log({
          event:'archive_ai_request',
          time:new Date(call.startedAt).toISOString(),
          requestId:call.requestId,
          vercelId:call.vercelId,
          providerRequestId:call.providerRequestId,
          model:DEFAULT_MODEL,
          status,
          providerStatus:call.providerStatus,
          durationMs:Math.max(0, now() - call.startedAt),
          ...call.usage
        });
      }
    }
  };
}

const handleArchiveAi = createArchiveAiHandler();
export default { fetch:handleArchiveAi };
