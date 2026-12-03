(function (global) {
  'use strict';
  var pending = new Map();
  var sequence = 0;

  global.onArchiveProxyResponse = function (id, status, raw) {
    var request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    clearTimeout(request.timer);
    var data;
    try { data = JSON.parse(raw); } catch (_) {}
    if (status >= 200 && status < 300 && data) request.resolve(data);
    else request.reject(new Error(data?.message || (status === 401 ? '请检查档案访问码' : '档案服务暂时不可用（' + status + '）')));
  };

  global.postArchive = async function (target, body) {
    if (!global.AndroidBridge?.hasArchiveAccessCode()) throw new Error('请先填写档案访问码');
    var request = new Request('https://www.my-archive.top', {
      method:'POST',
      headers:body instanceof FormData ? {} : { 'Content-Type':'application/json' },
      body:body instanceof FormData ? body : JSON.stringify(body)
    });
    var blob = await request.blob();
    if (blob.size > 4000000) throw new Error('发送的内容超过 4 MB');
    var encoded = await new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result.slice(reader.result.indexOf(',') + 1)); };
      reader.onerror = function () { reject(new Error('无法读取请求数据')); };
      reader.readAsDataURL(blob);
    });
    return new Promise(function (resolve, reject) {
      var id = String(++sequence);
      var timer = setTimeout(function () { pending.delete(id); reject(new Error('档案服务响应超时')); }, 90000);
      pending.set(id, { resolve:resolve, reject:reject, timer:timer });
      try { global.AndroidBridge.postArchive(id, target, request.headers.get('Content-Type'), encoded); }
      catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
    });
  };
}(window));
