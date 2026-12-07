'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createServer, resolveStaticPath, validatePayload, countryToCode } = require('../server.js');

/** Starts a server on a random port with an optional stubbed upstream. */
function startServer(request) {
  return new Promise((resolve) => {
    const server = createServer(request ? { request } : {});
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

/** Raw HTTP call so paths such as /../x are sent exactly as written. */
function call(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const post = (port, payload) => call(port, {
  method: 'POST',
  path: '/api/curly-search',
  headers: { 'Content-Type': 'application/json' },
  body: typeof payload === 'string' ? payload : JSON.stringify(payload)
});

test('static files: app pages and src are served', async () => {
  const { server, port } = await startServer();
  try {
    const home = await call(port, { path: '/' });
    assert.equal(home.status, 200);
    assert.match(home.headers['content-type'], /text\/html/);
    assert.match(home.text, /GlobalHunt/);

    const tester = await call(port, { path: '/curly-search.html' });
    assert.equal(tester.status, 200);

    const engine = await call(port, { path: '/src/services/matchEngine.js' });
    assert.equal(engine.status, 200);
    assert.match(engine.headers['content-type'], /javascript/);
  } finally {
    server.close();
  }
});

test('static files: sensitive and out-of-scope paths are not served', async () => {
  const { server, port } = await startServer();
  try {
    const blocked = [
      '/server.js',
      '/package.json',
      '/package-lock.json',
      '/.gitignore',
      '/.git/config',
      '/.env',
      '/node_modules/x.js',
      '/src/../server.js',
      '/../server.js',
      '/%2e%2e/server.js',
      '/src/%2e%2e/server.js',
      '/src/..%2fserver.js',
      '/src/%00.js',
      '/tests/server.test.js'
    ];
    for (const p of blocked) {
      const res = await call(port, { path: p });
      assert.equal(res.status, 404, `${p} should be 404 but was ${res.status}`);
      assert.doesNotMatch(res.text, /createServer|API_TOKEN/, `${p} leaked source`);
    }
  } finally {
    server.close();
  }
});

test('resolveStaticPath only returns files inside the allowed set', () => {
  assert.ok(resolveStaticPath('/')?.endsWith('index.html'));
  assert.ok(resolveStaticPath('/src/App.jsx')?.endsWith('App.jsx'));
  assert.equal(resolveStaticPath('/server.js'), null);
  assert.equal(resolveStaticPath('/src/../server.js'), null);
  assert.equal(resolveStaticPath('/src/unknown.exe'), null);
});

test('CORS is only granted to the local origin', async () => {
  const { server, port } = await startServer();
  try {
    const foreign = await call(port, { method: 'OPTIONS', path: '/api/curly-search', headers: { Origin: 'https://evil.example' } });
    assert.equal(foreign.status, 204);
    assert.equal(foreign.headers['access-control-allow-origin'], undefined);

    const local = await call(port, { method: 'OPTIONS', path: '/api/curly-search', headers: { Origin: `http://localhost:3000` } });
    assert.equal(local.headers['access-control-allow-origin'], 'http://localhost:3000');
  } finally {
    server.close();
  }
});

test('proxy rejects bad input with 400 and wrong method with 405', async () => {
  const { server, port } = await startServer(() => assert.fail('upstream must not be called'));
  try {
    assert.equal((await post(port, '{not json')).status, 400);
    assert.equal((await post(port, { query: 'x'.repeat(201) })).status, 400);
    assert.equal((await post(port, { query: 123 })).status, 400);
    assert.equal((await post(port, { country: 'Germany; DROP' })).status, 400);
    assert.equal((await post(port, { recency: 'Past Week' })).status, 400);
    assert.equal((await post(port, { apifyToken: 'abc def' })).status, 400);
    assert.equal((await call(port, { path: '/api/curly-search' })).status, 405);
  } finally {
    server.close();
  }
});

test('proxy rejects oversized bodies', async () => {
  const { server, port } = await startServer(() => assert.fail('upstream must not be called'));
  try {
    const big = JSON.stringify({ query: 'a', filler: 'x'.repeat(200 * 1024) });
    let status;
    try {
      status = (await post(port, big)).status;
    } catch (err) {
      status = 'connection closed';
    }
    assert.ok(status === 400 || status === 'connection closed');
  } finally {
    server.close();
  }
});

test('Apify path: token goes in a header, country code is mapped, results are passed through', async () => {
  let seen;
  const stub = (options, body, cb) => {
    seen = { options, body: JSON.parse(body) };
    cb(null, { statusCode: 201, text: JSON.stringify([{ title: 'Job A' }, { title: 'Job B' }]) });
  };
  const { server, port } = await startServer(stub);
  try {
    const res = await post(port, { query: 'react developer', country: 'Germany', apifyToken: 'tok_123' });
    assert.equal(res.status, 200);
    const data = JSON.parse(res.text);
    assert.equal(data.status, 'success');
    assert.equal(data.total_results, 2);
    assert.equal(data.results[0].title, 'Job A');

    assert.equal(seen.options.hostname, 'api.apify.com');
    assert.ok(!seen.options.path.includes('tok_123'), 'token must not be in the URL');
    assert.equal(seen.options.headers.Authorization, 'Bearer tok_123');
    assert.equal(seen.body.countryCode, 'de');
    assert.equal(seen.body.queries, 'react developer');
  } finally {
    server.close();
  }
});

test('Apify path: upstream failure returns 502 instead of hanging', async () => {
  const stub = (options, body, cb) => cb(new Error('socket hang up'));
  const { server, port } = await startServer(stub);
  try {
    const res = await post(port, { apifyToken: 'tok_123' });
    assert.equal(res.status, 502);
    assert.equal(JSON.parse(res.text).status, 'error');
  } finally {
    server.close();
  }
});

test('Curly path: non-JSON upstream response is an error, never made-up results', async () => {
  const stub = (options, body, cb) => cb(null, { statusCode: 200, text: '<html>captcha</html>' });
  const { server, port } = await startServer(stub);
  try {
    const res = await post(port, { query: 'react developer' });
    assert.equal(res.status, 502);
    const data = JSON.parse(res.text);
    assert.equal(data.status, 'error');
    assert.equal(data.results, undefined);
    assert.equal(data.raw_response, undefined);
  } finally {
    server.close();
  }
});

test('Curly path: valid JSON is passed through as raw_response', async () => {
  const stub = (options, body, cb) => cb(null, { statusCode: 200, text: JSON.stringify({ results: [{ title: 'X' }] }) });
  const { server, port } = await startServer(stub);
  try {
    const res = await post(port, { query: 'react developer', country: 'Netherlands' });
    assert.equal(res.status, 200);
    const data = JSON.parse(res.text);
    assert.equal(data.status, 'success');
    assert.equal(data.raw_response.results[0].title, 'X');
  } finally {
    server.close();
  }
});

test('validatePayload applies defaults; countryToCode maps known countries', () => {
  const { value } = validatePayload({});
  assert.equal(value.country, 'Germany');
  assert.equal(value.recency, 'past_week');
  assert.ok(value.query.length > 0);

  assert.equal(countryToCode('UK'), 'gb');
  assert.equal(countryToCode('Netherlands'), 'nl');
  assert.equal(countryToCode('Global'), undefined);
});
