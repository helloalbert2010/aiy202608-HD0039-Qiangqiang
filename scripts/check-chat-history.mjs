import assert from 'node:assert/strict';
import { createConversation, insertChatReply, migrateLegacyChat } from '../chat-history.js';

const old = [
  { role:'user', text:'  活动复盘\n  旧书交换会  ', refs:['books'], createdAt:'2026-12-01T02:00:00Z' },
  { role:'assistant', text:'已整理好', recs:['books'], artifact:{ format:'pdf', title:'复盘', content:'现场记录' },
    context:{ mode:'document' }, createdAt:'2026-12-01T02:00:10Z' },
  { role:'assistant', typing:true }
];
const data = new Map();
const session = {
  value:JSON.stringify(old),
  getItem(key) { assert.equal(key, 'ji-chat-v2'); return this.value; },
  removeItem(key) { assert.equal(key, 'ji-chat-v2'); this.value = null; }
};
const store = {
  async mutate(id, change) {
    const result = change(data.get(id));
    if (result) data.set(id, result);
    return result;
  }
};
await assert.rejects(migrateLegacyChat({ mutate:async () => { throw new Error('full'); } }, session));
assert.equal(session.value, JSON.stringify(old));
const id = await migrateLegacyChat(store, session);
assert.equal(session.value, null);
const saved = data.get(id);
assert.equal(saved.title, '活动复盘 旧书交换会');
assert.equal(saved.updatedAt, '2026-12-01T02:00:10.000Z');
assert.deepEqual(saved.messages, old.slice(0, 2));
saved.title = '改过的标题';
session.value = JSON.stringify(old);
assert.equal(await migrateLegacyChat(store, session), id);
assert.equal(data.size, 1);
assert.equal(data.get(id).title, '改过的标题');
assert.equal(await migrateLegacyChat(store, session), '');

const chat = createConversation('a', [
  { id:'one', role:'user', text:'第一个问题' }, { id:'two', role:'user', text:'第二个问题' }
]);
const one = { role:'assistant', text:'第一个回答', createdAt:'2026-12-03T01:00:05Z' };
const two = { role:'assistant', text:'第二个回答', createdAt:'2026-12-03T01:00:08Z' };
for (const order of [[['one', one], ['two', two]], [['two', two], ['one', one]]]) {
  const result = order.reduce((row, [key, message]) => insertChatReply(row, key, message), chat);
  assert.deepEqual(result.messages.map(m => m.text), ['第一个问题', '第一个回答', '第二个问题', '第二个回答']);
}
assert.equal(insertChatReply(undefined, 'one', one), undefined);
assert.equal(insertChatReply(chat, 'other', one), undefined);
console.log('Local chat migration, metadata, document and reply isolation checks passed.');
