import { getArchiveAccessCode } from './archive-access.js';
import { createArchiveRepository } from './archive-repository.js';

const proxyEnabled = import.meta.env.VITE_ARCHIVE_CLOUD_PROXY === 'true';
const url = proxyEnabled ? '' : String(import.meta.env.VITE_SUPABASE_URL || '').trim();
const key = proxyEnabled ? '' : String(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim();
let repository;

export function isCloudProxyEnabled() { return proxyEnabled; }
export function isCloudConfigured() { return proxyEnabled || Boolean(url && key); }

async function requestArchive(action, ...args) {
  if (!proxyEnabled) {
    if (!isCloudConfigured()) throw new Error('尚未配置 Supabase');
    repository ||= createArchiveRepository(url, key);
    return repository[action](...args);
  }
  const code = getArchiveAccessCode();
  if (!code) throw Object.assign(new Error('请在设置中输入访问码以读取云端数据'), { status:401 });
  let response;
  try {
    response = await fetch('/api/archive-cloud', {
      method:'POST',
      headers:{ Authorization:'Bearer ' + code, 'Content-Type':'application/json' },
      body:JSON.stringify({ action, args }),
      signal:AbortSignal.timeout(20_000)
    });
  } catch {
    throw new Error('暂时无法访问云端数据');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw Object.assign(new Error(result?.message || '暂时无法访问云端数据'), { status:response.status });
  }
  return result.data;
}

export const readCloudArchive = () => requestArchive('readArchive');
export const readCloudMigrationState = () => requestArchive('readMigrationState');
export const markCloudMigrationComplete = (value) => requestArchive('markMigrationComplete', value);
export const applyCloudCollectionPatch = (collection, patch) => requestArchive('applyCollectionPatch', collection, patch);
export const upsertCloudCategories = (names) => requestArchive('upsertCategories', names);
export const migrateArchiveToCloud = (archive, categoryNames) => requestArchive('migrateArchive', archive, categoryNames);
