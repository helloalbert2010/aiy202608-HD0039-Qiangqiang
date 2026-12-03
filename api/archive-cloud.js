import { createArchiveRepository } from '../archive-repository.js';
import { isAuthorized } from '../server/archive-access.js';

const MAX_BODY_BYTES = 4_000_000;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validId(value) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return false;
  const id = String(value).trim();
  return id.length > 0 && id.length <= 120;
}

function validItems(items) {
  return Array.isArray(items) && items.every((item) => isObject(item) && validId(item.id));
}

function validNames(names) {
  return Array.isArray(names) && names.every((name) => typeof name === 'string' && name.trim().length <= 80);
}

function validAction(action, args) {
  if (!Array.isArray(args)) return false;
  const [first, second] = args;
  switch (action) {
    case 'readArchive':
    case 'readMigrationState':
      return args.length === 0;
    case 'markMigrationComplete':
      return args.length === 1 && isObject(first);
    case 'applyCollectionPatch':
      return args.length === 2 && ['records', 'notes'].includes(first) && isObject(second)
        && validItems(second.upsert) && Array.isArray(second.deleteIds) && second.deleteIds.every(validId);
    case 'upsertCategories':
      return args.length === 1 && validNames(first);
    case 'migrateArchive':
      return args.length === 2 && isObject(first) && validItems(first.records)
        && validItems(first.notes) && validNames(second);
    default:
      return false;
  }
}

export async function handleArchiveCloud(request, env = process.env, requestUpstream = fetch) {
  const json = (body, status) => Response.json(body, { status, headers:{ 'Cache-Control':'no-store' } });
  if (request.method !== 'POST') return new Response(null, { status:405, headers:{ Allow:'POST' } });
  const { ARCHIVE_AI_ACCESS_CODE:accessCode, SUPABASE_URL:url, ARCHIVE_AI_SUPABASE_KEY:key } = env;
  if ((accessCode || '').length < 32 || !url || !key || !URL.canParse(url) || new URL(url).protocol !== 'https:') {
    return json({ message:'线上云端存储尚未配置' }, 503);
  }
  if (!isAuthorized(request, accessCode)) return json({ message:'访问码无效，请在设置中重新输入' }, 401);
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) {
    return json({ message:'数据超过请求大小限制' }, 413);
  }
  const body = await request.text().catch(() => '');
  if (Buffer.byteLength(body) > MAX_BODY_BYTES) return json({ message:'数据超过请求大小限制' }, 413);
  let payload;
  try { payload = JSON.parse(body); } catch { return json({ message:'数据请求无效' }, 400); }
  if (!validAction(payload?.action, payload?.args)) return json({ message:'数据请求无效' }, 400);
  try {
    const repository = createArchiveRepository(url, key, (input, options) => {
      const headers = new Headers(options.headers);
      if (key.startsWith('sb_secret_')) headers.delete('Authorization');
      return requestUpstream(input, { ...options, headers, redirect:'error' });
    });
    const data = await repository[payload.action](...payload.args);
    return json({ data:data ?? null }, 200);
  } catch {
    return json({ message:'暂时无法访问 Supabase，请稍后重试' }, 502);
  }
}

export default { fetch:request => handleArchiveCloud(request) };
