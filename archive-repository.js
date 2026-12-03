import { createClient } from '@supabase/supabase-js';

const PAGE_SIZE = 500;

function failIfError(result, context) {
  if (result?.status === 0) throw new Error('暂时无法连接 Supabase');
  if (result && result.error) throw new Error(context + '：' + result.error.message);
  return result ? result.data : null;
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? String(value) : null;
}

function validTimestamp(value) {
  var parsed = new Date(value || Date.now());
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : new Date().toISOString();
}

function recordToRow(record) {
  return {
    id:String(record.id),
    title:String(record.title || ''),
    category:String(record.category || ''),
    occurred_on:validDate(record.date),
    description:String(record.description || ''),
    ai_description:String(record.aiDescription || ''),
    keywords:Array.isArray(record.keywords) ? record.keywords.map(String) : [],
    uncertainties:Array.isArray(record.uncertainties) ? record.uncertainties.map(String) : [],
    files:Array.isArray(record.files) ? record.files : [],
    photos:Array.isArray(record.photos) ? record.photos : [],
    needs_date:Boolean(record.needsDate),
    created_via:record.createdVia ? String(record.createdVia) : null,
    created_at:validTimestamp(record.createdAt)
  };
}

function noteToRow(note) {
  return {
    id:String(note.id),
    content:String(note.content || '').trim(),
    note_date:validDate(note.date),
    created_at:validTimestamp(note.createdAt)
  };
}

function rowToRecord(row) {
  return {
    id:row.id,
    title:row.title || '',
    category:row.category || '',
    date:row.occurred_on || '',
    description:row.description || '',
    aiDescription:row.ai_description || '',
    keywords:Array.isArray(row.keywords) ? row.keywords : [],
    uncertainties:Array.isArray(row.uncertainties) ? row.uncertainties : [],
    files:Array.isArray(row.files) ? row.files : [],
    photos:Array.isArray(row.photos) ? row.photos : [],
    createdAt:row.created_at,
    needsDate:Boolean(row.needs_date),
    ...(row.created_via ? { createdVia:row.created_via } : {})
  };
}

function rowToNote(row) {
  return { id:row.id, content:row.content, date:row.note_date || '', createdAt:row.created_at };
}

export function createArchiveRepository(url, key, requestUpstream = fetch) {
  const client = createClient(url, key, {
    auth:{ persistSession:false, autoRefreshToken:false, detectSessionInUrl:false },
    db:{ timeout:8_000, retry:false },
    global:{ fetch:requestUpstream }
  });

  async function readRows(table, context, { columns = '*', ascending = false, tieBreaker = 'id' } = {}) {
    const rows = [];
    for (;;) {
      const offset = rows.length;
      const query = client.from(table).select(columns, { count:'exact' })
        .order('created_at', { ascending }).order(tieBreaker).range(offset, offset + PAGE_SIZE - 1);
      const result = await query;
      if (offset > 0 && result.status === 416) return rows;
      const page = failIfError(result, context) || [];
      rows.push(...page);
      if (!page.length || (result.count == null ? page.length < PAGE_SIZE : rows.length >= result.count)) return rows;
    }
  }

  async function readArchive() {
    const [records, notes, categories] = await Promise.all([
      readRows('records', '读取云端事件失败'),
      readRows('notes', '读取云端随手记失败'),
      readRows('categories', '读取云端分类失败', { columns:'name', ascending:true, tieBreaker:'name' })
    ]);
    return { records:records.map(rowToRecord), notes:notes.map(rowToNote), categories:categories.map((row) => row.name) };
  }

  async function readMigrationState() {
    const result = await client.from('archive_meta').select('value').eq('key', 'initial_archive_import').maybeSingle();
    return failIfError(result, '读取云端迁移状态失败')?.value ?? null;
  }

  async function markMigrationComplete(value) {
    const result = await client.from('archive_meta').upsert({ key:'initial_archive_import', value:value || {} }, { onConflict:'key' });
    failIfError(result, '保存云端迁移状态失败');
  }

  async function upsertCollection(collection, items, ignoreDuplicates = false) {
    if (!items.length) return;
    const rows = collection === 'records' ? items.map(recordToRow) : items.map(noteToRow);
    const result = await client.from(collection).upsert(rows, { onConflict:'id', ignoreDuplicates });
    failIfError(result, '写入云端' + (collection === 'records' ? '事件' : '随手记') + '失败');
  }

  async function applyCollectionPatch(collection, patch) {
    const upsert = Array.isArray(patch?.upsert) ? patch.upsert : [];
    const deleteIds = Array.isArray(patch?.deleteIds) ? patch.deleteIds.map(String) : [];
    await upsertCollection(collection, upsert);
    for (let offset = 0; offset < deleteIds.length; offset += 20) {
      failIfError(await client.from(collection).delete().in('id', deleteIds.slice(offset, offset + 20)), '删除云端数据失败');
    }
  }

  async function upsertCategories(names) {
    const uniqueNames = Array.from(new Set((names || []).map((name) => String(name).trim()).filter(Boolean)));
    if (!uniqueNames.length) return;
    const rows = uniqueNames.map((name) => ({ name }));
    failIfError(await client.from('categories').upsert(rows, { onConflict:'name', ignoreDuplicates:true }), '写入云端分类失败');
  }

  async function migrateArchive(archive, categoryNames) {
    const records = Array.isArray(archive?.records) ? archive.records.filter((item) => item?.id) : [];
    const notes = Array.isArray(archive?.notes) ? archive.notes.filter((item) => item?.id && String(item.content || '').trim()) : [];
    await upsertCollection('records', records, true);
    await upsertCollection('notes', notes, true);
    await upsertCategories(categoryNames);
    return readArchive();
  }

  return { readArchive, readMigrationState, markMigrationComplete, applyCollectionPatch, upsertCategories, migrateArchive };
}
