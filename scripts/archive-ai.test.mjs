import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createArchiveAiHandler } from '../api/archive-ai.js';

const testAccessCode = 'authorized-test-code-for-mock-deepseek';
const testProviderKey = 'mock-provider-authorization-never-valid';
const testInput = '这里是测试正文';
const testMessages = [{ role:'user', content:testInput }];
const usage = {
  prompt_tokens:10,
  completion_tokens:4,
  total_tokens:14,
  prompt_cache_hit_tokens:8,
  prompt_cache_miss_tokens:2,
  completion_tokens_details:{ reasoning_tokens:1, other:'filtered' }
};

function request(body = { messages:testMessages }, { code = testAccessCode, method = 'POST', headers = {} } = {}) {
  return new Request('https://example.test/api/archive-ai', {
    method,
    headers:{
      'Content-Type':'application/json',
      ...(code ? { Authorization:'Bearer ' + code } : {}),
      ...headers
    },
    body:method === 'POST' ? JSON.stringify(body) : undefined
  });
}

function fixture(overrides = {}) {
  const calls = [];
  const logs = [];
  const handler = createArchiveAiHandler({
    env:{ ARCHIVE_AI_ACCESS_CODE:testAccessCode, DEEPSEEK_API_KEY:testProviderKey },
    log:(event) => logs.push(event),
    fetchUpstream:async (...args) => {
      calls.push(args);
      return Response.json({
        id:'24085b4c-5831-4e96-b00b-8bdc8be4e41f',
        choices:[{ message:{ content:'模拟模型回答', debug:'filtered' } }],
        usage
      });
    },
    ...overrides
  });
  return { calls, logs, handler };
}

test('requires the access code before inspecting the paid upstream key', async () => {
  const { handler, calls } = fixture({ env:{ ARCHIVE_AI_ACCESS_CODE:testAccessCode } });
  assert.equal((await handler(request(undefined, { code:'' }))).status, 401);
  assert.equal((await handler(request(undefined, { code:'incorrect-test-code-xxxxxxxxxxxxxxxx' }))).status, 401);
  assert.equal((await handler(request())).status, 503);
  assert.equal(calls.length, 0);
});

test('keeps the provider credential, model, and output limits under server control', async () => {
  const { handler, calls, logs } = fixture();
  const response = await handler(request({
    messages:[{ ...testMessages[0], nested:{ data:'ignored' } }],
    response_format:{ type:'json_object', other:'ignored' },
    model:'model-from-client',
    max_tokens:1_000_000,
    temperature:0.25,
    stream:true
  }, { headers:{ 'x-vercel-id':'hkg1::hnd1::abc-1767225600000-ab0123456789' } }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { choices:[{ message:{ content:'模拟模型回答' } }] });
  assert.equal(calls.length, 1);
  const [[url, options]] = calls;
  assert.equal(url, 'https://api.deepseek.com/chat/completions');
  assert.equal(options.headers.Authorization, 'Bearer ' + testProviderKey);
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(options.body), {
    model:'deepseek-v4-pro',
    messages:testMessages,
    max_tokens:4096,
    thinking:{ type:'disabled' },
    response_format:{ type:'json_object' },
    temperature:0.25
  });

  assert.equal(logs[0].status, 200);
  assert.equal(logs[0].vercelId, 'hkg1::hnd1::abc-1767225600000-ab0123456789');
  assert.equal(logs[0].providerRequestId, '24085b4c-5831-4e96-b00b-8bdc8be4e41f');
  assert.equal(logs[0].prompt_cache_hit_tokens, 8);
  assert.equal(logs[0].reasoning_tokens, 1);
  for (const value of [testAccessCode, testProviderKey, testInput, 'filtered', '模拟模型回答']) {
    assert.equal(JSON.stringify(logs).includes(value), false);
  }
});

test('rejects invalid methods, media types, message arrays and oversized request bodies', async () => {
  const { handler, calls } = fixture();
  const get = await handler(request(undefined, { method:'GET' }));
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
  assert.equal((await handler(request(undefined, { headers:{ 'Content-Type':'text/plain' } }))).status, 415);
  assert.equal((await handler(request({ messages:[{ role:'tool', content:'unsupported' }] }))).status, 400);
  assert.equal((await handler(request({ messages:[{ role:'system', content:'no user' }] }))).status, 400);
  assert.equal((await handler(request({ messages:Array(17).fill(testMessages[0]) }))).status, 400);
  assert.equal((await handler(request({ messages:[{ role:'user', content:'a'.repeat(100_001) }] }))).status, 413);
  assert.equal((await handler(request({ messages:testMessages, ignored:'x'.repeat(650 * 1024) }))).status, 413);
  assert.equal(calls.length, 0);
});

test('counts authorized calls across requests and resets in the next UTC window', async () => {
  let time = Date.parse('2026-12-15T00:00:00.000Z');
  const { handler, calls } = fixture({ now:() => time });
  for (let minute = 0; minute < 10; minute++) {
    for (let index = 0; index < 6; index++) {
      assert.equal((await handler(request())).status, 200);
    }
    const limited = await handler(request());
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('retry-after')) >= 60);
    time += 60_000;
  }
  assert.equal(calls.length, 60);
  assert.equal((await handler(request())).status, 429);
  time = Date.parse('2026-12-16T00:00:00.000Z');
  assert.equal((await handler(request())).status, 200);
  assert.equal(calls.length, 61);
});

test('hides provider error details and records only status metadata', async () => {
  const { handler, logs } = fixture({
    fetchUpstream:async () => new Response('secret error ' + testProviderKey, { status:401 })
  });
  const response = await handler(request());
  assert.equal(response.status, 502);
  assert.equal((await response.text()).includes(testProviderKey), false);
  assert.equal(logs[0].providerStatus, 401);
  assert.equal(JSON.stringify(logs).includes(testProviderKey), false);
});

test('returns a timeout without reporting the upstream exception', async () => {
  const { handler, logs } = fixture({
    fetchUpstream:async () => { throw new DOMException(testProviderKey, 'TimeoutError'); }
  });
  const response = await handler(request());
  assert.equal(response.status, 504);
  assert.equal((await response.text()).includes(testProviderKey), false);
  assert.equal(logs[0].status, 504);
});

test('limits upstream response size', async () => {
  const { handler } = fixture({
    fetchUpstream:async () => Response.json({
      choices:[{ message:{ content:'x'.repeat(300 * 1024) } }]
    })
  });
  const response = await handler(request());
  assert.equal(response.status, 502);
});
