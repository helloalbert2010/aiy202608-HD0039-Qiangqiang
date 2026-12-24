const TABLE = 'conversations';
const LEGACY_KEY = 'ji-chat-v2';

export async function openChatHistory() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('ji-chat-history-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(TABLE, { keyPath:'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject(new Error('聊天历史数据库正在其他标签页升级'));
    };
  });
  db.onversionchange = () => db.close();

  function read(id) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(TABLE, 'readonly');
      const table = tx.objectStore(TABLE);
      const request = id === undefined ? table.getAll() : table.get(id);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || new Error('读取聊天记录失败'));
    });
  }

  // Keep the read and the synchronous change in one transaction across tabs.
  function mutate(id, change) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(TABLE, 'readwrite');
      const table = tx.objectStore(TABLE);
      const request = table.get(id);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error || new Error('保存聊天记录失败'));
      request.onsuccess = () => {
        try {
          result = change(request.result);
          if (result === null) table.delete(id);
          else if (result !== undefined) {
            if (result.id !== id) throw new Error('对话编号不一致');
            table.put(result);
          }
        } catch (error) {
          tx.abort();
          reject(error);
        }
      };
    });
  }
  return { list:() => read(), read, mutate };
}

export function createConversation(id, messages) {
  const items = Array.isArray(messages) ? messages : [];
  const first = items.find(m => m?.role === 'user' && typeof m.text === 'string' && m.text.trim());
  const title = Array.from(first?.text.trim().replace(/\s+/g, ' ') || '新对话').slice(0, 32).join('');
  let last;
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i] && Number.isFinite(Date.parse(items[i].createdAt))) { last = items[i]; break; }
  }
  const updatedAt = new Date(last?.createdAt ?? Date.now()).toISOString();
  return { id, title, updatedAt, pinned:false, messages:items };
}

// Two tabs may ask questions in the same thread and finish in either order.
// Attach the answer to the message that actually initiated the request.
export function insertChatReply(row, messageId, reply) {
  if (!row) return;
  const index = row.messages.findIndex(message => message.id === messageId);
  if (index < 0) return;
  const messages = row.messages.slice();
  messages.splice(index + 1, 0, reply);
  return { ...row, messages, updatedAt:reply.createdAt };
}

export async function migrateLegacyChat(store, session) {
  const raw = session.getItem(LEGACY_KEY);
  if (!raw) return '';
  let legacy;
  try { legacy = JSON.parse(raw); } catch { return ''; }
  if (!Array.isArray(legacy)) return '';
  const messages = legacy.filter(m => m && !m.typing && (m.role === 'user' || m.role === 'assistant')
    && typeof m.text === 'string' && (m.text.trim() || m.artifact));
  if (!messages.length) return '';

  // A refresh after commit or a duplicated tab can present the same legacy
  // messages twice. Check the full prefix before reusing a candidate ID.
  const encoded = JSON.stringify(messages);
  let hash = 0;
  for (let i = 0; i < encoded.length; i++) hash = Math.imul(hash, 31) + encoded.charCodeAt(i) | 0;
  const base = 'legacy-' + (hash >>> 0).toString(36);
  for (let index = 0; ; index++) {
    const id = index ? base + '-' + index : base;
    let conflict = false;
    await store.mutate(id, row => {
      if (!row) return createConversation(id, messages);
      const previous = Array.isArray(row.messages) ? row.messages : [];
      conflict = JSON.stringify(previous.slice(0, messages.length)) !== encoded;
    });
    if (conflict) continue;
    if (session.getItem(LEGACY_KEY) === raw) session.removeItem(LEGACY_KEY);
    return id;
  }
}
