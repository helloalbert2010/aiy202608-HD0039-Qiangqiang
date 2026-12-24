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
  const payload = body?.action ? body : { action:'text', body };
  return new Request('https://example.test/api/archive-ai', {
    method,
    headers:{
      'Content-Type':'application/json',
      ...(code ? { Authorization:'Bearer ' + code } : {}),
      ...headers
    },
    body:method === 'POST' ? JSON.stringify(payload) : undefined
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

function glmFixture(overrides = {}) {
  const calls = [];
  const logs = [];
  const handler = createArchiveAiHandler({
    env:{ ARCHIVE_AI_ACCESS_CODE:testAccessCode, GLM_API_KEY:'mock-glm-authorization-never-valid' },
    log:(event) => logs.push(event),
    fetchUpstream:async (...args) => {
      calls.push(args);
      return Response.json({ choices:[{ message:{ content:'模拟 GLM 回答' } }], text:'模拟转写文字' });
    },
    ...overrides
  });
  return { calls, logs, handler };
}

function multipartRequest(action, name = 'recording.wav', headers = { Authorization:'Bearer ' + testAccessCode }) {
  const form = new FormData();
  form.append('action', action);
  form.append('file', new Blob(['mock file']), name);
  return new Request('https://example.test/api/archive-ai', {
    method:'POST',
    headers,
    body:form
  });
}

const publicDemoEnv = {
  ARCHIVE_AI_PUBLIC_DEMO:'true',
  DEEPSEEK_API_KEY:testProviderKey,
  GLM_API_KEY:'mock-glm-authorization-never-valid'
};
const publicHeaders = { Origin:'https://example.test', 'X-Archive-AI':'1' };

function publicRequest(body, headers = publicHeaders) {
  return request(body, { code:'', headers });
}

test('public demo accepts same-origin text and vision without login, even with a stale cookie', async () => {
  const { handler, calls, logs } = fixture({ env:publicDemoEnv });
  const text = await handler(publicRequest());
  assert.equal(text.status, 200);
  assert.deepEqual(await text.json(), { choices:[{ message:{ content:'模拟模型回答' } }] });
  const vision = await handler(publicRequest({
    action:'vision',
    body:{ messages:[{ role:'user', content:[
      { type:'text', text:'描述图片' },
      { type:'image_url', image_url:{ url:'data:image/png;base64,AA==' } }
    ] }] }
  }, { ...publicHeaders, 'Sec-Fetch-Site':'same-origin' }));
  assert.equal(vision.status, 200);
  const returning = await handler(publicRequest(undefined, { ...publicHeaders, Cookie:'archive_ai_session=expired' }));
  assert.equal(returning.status, 200);
  assert.deepEqual(logs.map((event) => event.action), ['text', 'vision', 'text']);
  assert.equal(calls[0][1].headers.Authorization, 'Bearer ' + testProviderKey);
  assert.equal(calls[1][1].headers.Authorization, 'Bearer ' + publicDemoEnv.GLM_API_KEY);
});

test('public demo accepts same-origin audio and documents without login', async () => {
  const { handler, logs } = glmFixture({
    env:publicDemoEnv,
    fetchUpstream:async (url, options) => {
      if (url.endsWith('/audio/transcriptions')) return Response.json({ text:'转写文字' });
      if (url.endsWith('/files')) return Response.json({ id:'file-demo' });
      if (url.endsWith('/files/file-demo/content')) return Response.json({ text:'文档正文' });
      if (options.method === 'DELETE') return new Response(null, { status:204 });
      throw new Error('unexpected upstream URL');
    }
  });
  const audio = await handler(multipartRequest('transcription', 'note.wav', publicHeaders));
  assert.equal(audio.status, 200);
  assert.deepEqual(await audio.json(), { text:'转写文字' });
  const document = await handler(multipartRequest('document', 'activity.pdf', publicHeaders));
  assert.equal(document.status, 200);
  assert.deepEqual(await document.json(), { text:'文档正文' });
  assert.deepEqual(logs.map((event) => event.action), ['transcription', 'document']);
});

test('public demo requires a matching origin and marker for JSON and multipart requests', async () => {
  const { handler, calls } = fixture({ env:publicDemoEnv });
  for (const headers of [
    { 'X-Archive-AI':'1' },
    { Origin:publicHeaders.Origin },
    { ...publicHeaders, Origin:'https://other.test' },
    { ...publicHeaders, 'Sec-Fetch-Site':'cross-site' }
  ]) {
    assert.equal((await handler(publicRequest(undefined, headers))).status, 403);
    assert.equal((await handler(multipartRequest('transcription', 'note.wav', headers))).status, 403);
  }
  assert.equal(calls.length, 0);
});

test('public demo preserves input validation and the six-call model limit before contacting providers', async () => {
  const { handler, calls } = fixture({ env:publicDemoEnv, now:() => Date.UTC(2026, 11, 15) });
  assert.equal((await handler(publicRequest({ messages:[] }))).status, 400);
  assert.equal(calls.length, 0);
  for (let count = 0; count < 6; count++) {
    assert.equal((await handler(publicRequest())).status, 200);
  }
  const limited = await handler(multipartRequest('document', 'activity.pdf', publicHeaders));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.equal((await handler(publicRequest())).status, 429);
  assert.equal(calls.length, 6);
});

test('same-origin headers alone do not enable public access when the demo flag is absent or false', async () => {
  for (const flags of [{}, { ARCHIVE_AI_PUBLIC_DEMO:'false' }]) {
    const { handler, calls } = fixture({
      env:{ ARCHIVE_AI_ACCESS_CODE:testAccessCode, DEEPSEEK_API_KEY:testProviderKey, ...flags }
    });
    assert.equal((await handler(publicRequest())).status, 401);
    assert.equal((await handler(multipartRequest('transcription', 'note.wav', publicHeaders))).status, 401);
    assert.equal(calls.length, 0);
    assert.equal((await handler(request())).status, 200);
  }
});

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

test('routes GLM vision through the server key and fixed model', async () => {
  const { handler, calls, logs } = glmFixture();
  const response = await handler(request({ action:'vision', body:{ messages:[{ role:'user', content:[{ type:'text', text:'描述图片' }, { type:'image_url', image_url:{ url:'data:image/png;base64,AA==' } }] }], temperature:0.1, model:'client-model' } }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { choices:[{ message:{ content:'模拟 GLM 回答' } }] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
  assert.equal(calls[0][1].headers.Authorization, 'Bearer mock-glm-authorization-never-valid');
  const body = JSON.parse(calls[0][1].body);
  assert.equal(body.model, 'glm-5v-turbo');
  assert.equal(logs[0].action, 'vision');
});

test('routes GLM transcription and removes extracted document files', async () => {
  const { handler, calls } = glmFixture({
    fetchUpstream:async (url, options) => {
      calls.push([url, options]);
      if (String(url).endsWith('/files')) return Response.json({ id:'file-test-1' });
      if (String(url).endsWith('/content')) return new Response(JSON.stringify({ text:'文档正文' }), { headers:{ 'Content-Type':'application/json' } });
      if (options?.method === 'DELETE') return new Response(null, { status:204 });
      if (String(url).includes('/audio/transcriptions')) return Response.json({ text:'转写文字' });
      throw new Error('unexpected upstream URL');
    }
  });
  const transcription = await handler(multipartRequest('transcription'));
  assert.equal(transcription.status, 200);
  assert.deepEqual(await transcription.json(), { text:'转写文字' });
  const document = await handler(multipartRequest('document', 'activity.pdf'));
  assert.equal(document.status, 200);
  assert.deepEqual(await document.json(), { text:'文档正文' });
  assert.equal(calls.filter(([url]) => String(url).endsWith('/files')).length, 1);
  assert.equal(calls.filter(([url]) => String(url).endsWith('/content')).length, 1);
  assert.equal(calls.filter(([, options]) => options?.method === 'DELETE').length, 1);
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


function bareTextRequest({ code = testAccessCode, cookie = '', marker = false, body = { messages:testMessages }, method = 'POST' } = {}) {
  const headers = {
    'Content-Type':'application/json',
    ...(code ? { Authorization:'Bearer ' + code } : {}),
    ...(cookie ? { Cookie:cookie } : {}),
    ...(marker ? { 'X-Archive-AI':'1' } : {})
  };
  return new Request('https://example.test/api/archive-ai', {
    method, headers, body:method === 'POST' ? JSON.stringify(body) : undefined
  });
}

function cookieValue(response) {
  const value = response.headers.get('set-cookie') || '';
  assert.ok(value, 'expected a Set-Cookie response header');
  return value.split(';', 1)[0];
}

function jsonCookieRequest(action, options = {}) {
  const { code = testAccessCode, cookie = '', marker = true } = options;
  return bareTextRequest({
    code,
    cookie,
    marker,
    body:{ action }
  });
}

test('accepts a vision JSON body above the text limit up to the 4 MB JSON limit', async () => {
  const { handler, calls } = glmFixture();
  const image = 'data:image/png;base64,' + 'A'.repeat(3_500_000);
  const response = await handler(request({
    action:'vision',
    body:{ messages:[{ role:'user', content:[
      { type:'text', text:'描述这张图片' },
      { type:'image_url', image_url:{ url:image } }
    ] }] }
  }));
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0][1].body).messages[0].content[1].image_url.url.length, image.length);
});

test('rejects a JSON vision body above 4,000,000 bytes', async () => {
  const { handler, calls } = glmFixture();
  const image = 'data:image/png;base64,' + 'A'.repeat(4_000_000);
  const response = await handler(request({
    action:'vision',
    body:{ messages:[{ role:'user', content:[
      { type:'text', text:'描述这张图片' },
      { type:'image_url', image_url:{ url:image } }
    ] }] }
  }));
  assert.equal(response.status, 413);
  assert.equal(calls.length, 0);
});

test('rejects multipart bodies above 4,000,000 bytes even without content-length', async () => {
  const form = new FormData();
  form.append('action', 'transcription');
  form.append('file', new Blob(['A'.repeat(4_000_001)]), 'recording.wav');
  const { handler, calls } = glmFixture();
  const response = await handler(new Request('https://example.test/api/archive-ai', {
    method:'POST',
    headers:{ Authorization:'Bearer ' + testAccessCode },
    body:form
  }));
  assert.equal(response.headers.get('content-type')?.startsWith('application/json'), true);
  assert.equal(response.status, 413);
  assert.equal(calls.length, 0);
});

test('rejects unsupported request media with 415', async () => {
  const { handler, calls } = glmFixture();
  const response = await handler(new Request('https://example.test/api/archive-ai', {
    method:'POST',
    headers:{ Authorization:'Bearer ' + testAccessCode, 'Content-Type':'text/plain' },
    body:'not json'
  }));
  assert.equal(response.status, 415);
  assert.equal(calls.length, 0);
});

test('keeps GLM transcription responses to the text field', async () => {
  const { handler } = glmFixture({
    fetchUpstream:async () => Response.json({ text:'只返回这段转写', choices:[{ message:{ content:'不应透传' } }], usage:{ total_tokens:99 } })
  });
  const response = await handler(multipartRequest('transcription'));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text:'只返回这段转写' });
});

test('allows 21 transcription segments and 6 regular requests per minute, with 60 shared per UTC day', async () => {
  let time = Date.parse('2026-12-15T00:00:00.000Z');
  const glm = glmFixture({ now:() => time });
  const deepseek = fixture({ now:() => time });
  for (let index = 0; index < 21; index++) {
    assert.equal((await glm.handler(multipartRequest('transcription'))).status, 200);
  }
  assert.equal((await glm.handler(multipartRequest('transcription'))).status, 429);
  for (let index = 0; index < 6; index++) {
    assert.equal((await deepseek.handler(request())).status, 200);
  }
  assert.equal((await deepseek.handler(request())).status, 429);
  time += 60_000;
  const calls = [];
  const unified = createArchiveAiHandler({
    env:{ ARCHIVE_AI_ACCESS_CODE:testAccessCode, DEEPSEEK_API_KEY:testProviderKey, GLM_API_KEY:'mock-glm-authorization-never-valid' },
    now:() => time,
    log:() => {},
    fetchUpstream:async (...args) => { calls.push(args); return Response.json({ choices:[{ message:{ content:'ok' } }], text:'ok' }); }
  });
  for (let index = 0; index < 21; index++) assert.equal((await unified(multipartRequest('transcription'))).status, 200);
  for (let index = 0; index < 6; index++) assert.equal((await unified(request())).status, 200);
  assert.equal(calls.length, 27);
  assert.equal((await unified(multipartRequest('transcription'))).status, 429);
  assert.equal((await unified(request())).status, 429);
  // A new minute does not reset the shared UTC-day budget. Advance one
  // minute per six ordinary calls while consuming the remaining 33 calls.
  time += 60_000;
  for (let index = 0; index < 33; index++) {
    if (index && index % 6 === 0) time += 60_000;
    assert.equal((await unified(request())).status, 200);
  }
  assert.equal(calls.length, 60);
  assert.equal((await unified(request())).status, 429);
  time = Date.parse('2026-12-16T00:00:00.000Z');
  assert.equal((await unified(request())).status, 200);
  assert.equal(calls.length, 61);
});

test('returns 502 for document cleanup failures without leaking upstream details', async () => {
  const secret = 'document-cleanup-upstream-detail-never-returned';
  const { handler, logs } = glmFixture({
    fetchUpstream:async (url, options) => {
      if (String(url).endsWith('/files')) return Response.json({ id:'file-cleanup-error' });
      if (String(url).endsWith('/content')) return new Response(JSON.stringify({ text:'文档正文' }), { headers:{ 'Content-Type':'application/json' } });
      if (options?.method === 'DELETE') throw new Error(secret);
      throw new Error('unexpected upstream URL');
    }
  });
  const response = await handler(multipartRequest('document', 'activity.pdf'));
  assert.equal(response.status, 502);
  assert.equal((await response.text()).includes(secret), false);
  assert.equal(JSON.stringify(logs).includes(secret), false);
});

test('accepts legacy bare messages without an action wrapper', async () => {
  const { handler, calls } = fixture();
  const response = await handler(bareTextRequest({ body:{ messages:testMessages } }));
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
});

test('supports an HttpOnly 30-day cookie session while preserving bearer compatibility', async () => {
  let time = Date.parse('2026-12-15T00:00:00.000Z');
  const calls = [];
  const handler = createArchiveAiHandler({
    env:{ ARCHIVE_AI_ACCESS_CODE:testAccessCode, DEEPSEEK_API_KEY:testProviderKey, GLM_API_KEY:'mock-glm-authorization-never-valid' },
    now:() => time,
    log:() => {},
    fetchUpstream:async (...args) => { calls.push(args); return Response.json({ choices:[{ message:{ content:'cookie model' } }] }); }
  });
  const login = await handler(jsonCookieRequest('login'));
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  assert.ok(Number.isInteger(loginBody.expiresAt));
  assert.ok(loginBody.expiresAt > time + 29 * 24 * 60 * 60 * 1000);
  assert.ok(loginBody.expiresAt <= time + 30 * 24 * 60 * 60 * 1000 + 1000);
  const setCookie = login.headers.get('set-cookie') || '';
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Secure/i);
  assert.match(setCookie, /SameSite=Strict/i);
  assert.match(setCookie, /(?:Max-Age=2592000|Expires=)/i);
  const sessionCookie = cookieValue(login);

  const missingMarker = await handler(bareTextRequest({ code:'', cookie:sessionCookie, marker:false }));
  assert.ok([401,403].includes(missingMarker.status));
  assert.equal(calls.length, 0);

  const cookieModel = await handler(bareTextRequest({ code:'', cookie:sessionCookie, marker:true }));
  assert.equal(cookieModel.status, 200);
  assert.equal(calls.length, 1);

  const logout = await handler(jsonCookieRequest('logout', { code:'', cookie:sessionCookie }));
  assert.equal(logout.status, 200);
  const clearCookie = logout.headers.get('set-cookie') || '';
  assert.match(clearCookie, /(?:Max-Age=0|Expires=Thu, 01 Jan 1970)/i);

  // Logout clears the browser cookie. The signed token is stateless, so a
  // replayed old cookie is not a server-side revocation test.
  assert.equal(calls.length, 1);

  const loginAgain = await handler(jsonCookieRequest('login'));
  assert.equal(loginAgain.status, 200);
  const expiredCookie = cookieValue(loginAgain);
  time += 30 * 24 * 60 * 60 * 1000 + 1;
  const expired = await handler(bareTextRequest({ code:'', cookie:expiredCookie, marker:true }));
  assert.ok([401,403].includes(expired.status));
  assert.equal(calls.length, 1);

  const bearerCompatibility = await handler(request());
  assert.equal(bearerCompatibility.status, 200);
  assert.equal(calls.length, 2);
});
