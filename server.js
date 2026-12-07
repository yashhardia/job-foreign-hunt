'use strict';

/**
 * GlobalHunt AI local dev server.
 *
 * - Serves the app (index.html, curly-search.html and the src/ folder) as static files.
 * - Exposes POST /api/curly-search, which proxies a search to the Curly Apify Actor
 *   (when an Apify token is supplied) or to the Curly web-search endpoint.
 *
 * Meant for local use: it listens on 127.0.0.1 only.
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '127.0.0.1';
const ROOT = __dirname;

const MAX_BODY_BYTES = 100 * 1024;
const UPSTREAM_TIMEOUT_MS = 20000;
const MAX_QUERY_LENGTH = 200;

const DEFAULTS = {
  query: 'Senior Full Stack Engineer React Node.js Germany',
  country: 'Germany',
  recency: 'past_week'
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.jsx': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml'
};

// Only these root files are served; everything else must live under /src/.
const ROOT_FILES = new Set(['index.html', 'curly-search.html']);

// Two-letter codes for the countries offered in the UI. Anything else is omitted.
const COUNTRY_CODES = {
  germany: 'de',
  netherlands: 'nl',
  usa: 'us',
  'united states': 'us',
  uk: 'gb',
  'united kingdom': 'gb',
  japan: 'jp',
  canada: 'ca',
  sweden: 'se',
  ireland: 'ie'
};

function countryToCode(country) {
  const key = String(country || '').trim().toLowerCase();
  if (COUNTRY_CODES[key]) return COUNTRY_CODES[key];
  if (/^[a-z]{2}$/.test(key)) return key;
  return undefined;
}

/**
 * Maps a request URL to a file that is allowed to be served, or null.
 * Rejects dot-segments, dotfiles, node_modules, unknown extensions and anything
 * outside the project folder.
 */
function resolveStaticPath(rawUrl) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(rawUrl, 'http://localhost').pathname);
  } catch (err) {
    return null;
  }
  if (pathname.includes('\0')) return null;
  if (pathname === '/') pathname = '/index.html';

  const segments = pathname.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  if (segments.some((s) => s.startsWith('.') || s === 'node_modules')) return null;

  const allowed = segments.length === 1 ? ROOT_FILES.has(segments[0]) : segments[0] === 'src';
  if (!allowed) return null;

  const filePath = path.resolve(ROOT, ...segments);
  if (!filePath.startsWith(ROOT + path.sep)) return null;
  if (!MIME_TYPES[path.extname(filePath).toLowerCase()]) return null;
  return filePath;
}

/**
 * Validates and normalises the /api/curly-search payload.
 * Returns { value } or { error }.
 */
function validatePayload(payload) {
  const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};

  const query = body.query === undefined || body.query === '' ? DEFAULTS.query : body.query;
  if (typeof query !== 'string' || !query.trim()) return { error: 'query must be a non-empty string' };
  if (query.length > MAX_QUERY_LENGTH) return { error: `query must be at most ${MAX_QUERY_LENGTH} characters` };

  const country = body.country === undefined || body.country === '' ? DEFAULTS.country : body.country;
  if (typeof country !== 'string' || country.length > 60 || !/^[\p{L} .'-]+$/u.test(country)) {
    return { error: 'country must be a short text value' };
  }

  const recency = body.recency === undefined || body.recency === '' ? DEFAULTS.recency : body.recency;
  if (typeof recency !== 'string' || !/^[a-z0-9_]{1,20}$/.test(recency)) {
    return { error: 'recency must be a short lowercase identifier such as past_week' };
  }

  const apifyToken = body.apifyToken || process.env.APIFY_API_TOKEN;
  if (apifyToken !== undefined && (typeof apifyToken !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(apifyToken))) {
    return { error: 'apifyToken has an invalid format' };
  }

  return { value: { query: query.trim(), country, recency, apifyToken } };
}

/** HTTPS request helper with a timeout. Calls back with (err, { statusCode, text }). */
function httpsRequest(options, body, callback) {
  let finished = false;
  const done = (err, result) => {
    if (finished) return;
    finished = true;
    callback(err, result);
  };

  const req = https.request({ ...options, port: 443 }, (res) => {
    let text = '';
    res.on('data', (chunk) => { text += chunk.toString(); });
    res.on('end', () => done(null, { statusCode: res.statusCode, text }));
  });
  req.setTimeout(UPSTREAM_TIMEOUT_MS, () => req.destroy(new Error('Upstream request timed out')));
  req.on('error', (err) => done(err));
  if (body) req.write(body);
  req.end();
}

function tryParseJson(text) {
  try {
    return { json: JSON.parse(text) };
  } catch (err) {
    return { json: undefined };
  }
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readJsonBody(req, callback) {
  let size = 0;
  const chunks = [];
  let aborted = false;
  req.on('data', (chunk) => {
    if (aborted) return;
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      aborted = true;
      callback(new Error('Request body too large'));
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (aborted) return;
    const text = Buffer.concat(chunks).toString('utf8');
    try {
      callback(null, text ? JSON.parse(text) : {});
    } catch (err) {
      callback(new Error('Request body must be valid JSON'));
    }
  });
  req.on('error', () => { aborted = true; });
}

function handleCurlySearch(req, res, request) {
  readJsonBody(req, (err, payload) => {
    if (err) return sendJson(res, 400, { status: 'error', message: err.message });

    const parsed = validatePayload(payload);
    if (parsed.error) return sendJson(res, 400, { status: 'error', message: parsed.error });
    const { query, country, recency, apifyToken } = parsed.value;

    // Path 1: Curly's official Actor on Apify (token sent in a header, not in the URL).
    if (apifyToken) {
      const countryCode = countryToCode(country);
      const apifyBody = JSON.stringify({
        queries: query,
        ...(countryCode ? { countryCode } : {}),
        maxPagesPerQuery: 1
      });
      const source = 'Curly Official Apify Actor (curly/simple-serp-api)';

      return request({
        hostname: 'api.apify.com',
        path: '/v2/acts/curly~simple-serp-api/run-sync-get-dataset-items',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(apifyBody),
          Authorization: `Bearer ${apifyToken}`
        }
      }, apifyBody, (upErr, upRes) => {
        if (upErr) {
          return sendJson(res, 502, { status: 'error', source, message: `Apify request failed: ${upErr.message}` });
        }
        const { json } = tryParseJson(upRes.text);
        if (upRes.statusCode < 200 || upRes.statusCode >= 300 || !Array.isArray(json)) {
          const detail = json && json.error && typeof json.error.message === 'string' ? json.error.message.slice(0, 200) : undefined;
          return sendJson(res, 502, {
            status: 'error',
            source,
            upstream_status: upRes.statusCode,
            message: detail || 'Apify did not return a list of results'
          });
        }
        return sendJson(res, 200, { status: 'success', source, query, total_results: json.length, results: json });
      });
    }

    // Path 2: Curly's public web-search endpoint.
    const source = 'Live trycurly.xyz endpoint';
    const searchPath = `/api/search?q=${encodeURIComponent(query)}&country=${encodeURIComponent(country)}&recency=${encodeURIComponent(recency)}`;
    return request({
      hostname: 'trycurly.xyz',
      path: searchPath,
      method: 'GET',
      headers: {
        'User-Agent': 'GlobalHunt-AI/1.0 (local dev tool)',
        Accept: 'application/json',
        Referer: 'https://trycurly.xyz/llm-web-search-api'
      }
    }, null, (upErr, upRes) => {
      if (upErr) {
        return sendJson(res, 502, { status: 'error', source, message: `Curly request failed: ${upErr.message}` });
      }
      const { json } = tryParseJson(upRes.text);
      if (upRes.statusCode < 200 || upRes.statusCode >= 300 || json === undefined) {
        return sendJson(res, 502, {
          status: 'error',
          source,
          upstream_status: upRes.statusCode,
          message: 'Curly did not return JSON (it may be rate limiting or showing a captcha page). No results were substituted.'
        });
      }
      return sendJson(res, 200, { status: 'success', source, query, country, recency, raw_response: json });
    });
  });
}

function handleStatic(req, res) {
  const filePath = resolveStaticPath(req.url);
  if (!filePath) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
  fs.readFile(filePath, (err, content) => {
    if (err) {
      const notFound = err.code === 'ENOENT' || err.code === 'EISDIR';
      res.writeHead(notFound ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(notFound ? 'Not found' : 'Server error');
    }
    res.writeHead(200, { 'Content-Type': MIME_TYPES[path.extname(filePath).toLowerCase()] });
    return res.end(content);
  });
}

/**
 * Builds the HTTP server. `request` can be replaced in tests to stub the upstream APIs.
 */
function createServer({ request = httpsRequest } = {}) {
  return http.createServer((req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');

    // CORS is only granted to the app's own local origin.
    const origin = req.headers.origin;
    const localOrigins = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);
    if (origin && localOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    const pathname = (req.url || '').split('?')[0];
    if (pathname === '/api/curly-search') {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST, OPTIONS');
        return sendJson(res, 405, { status: 'error', message: 'Use POST' });
      }
      return handleCurlySearch(req, res, request);
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD, POST, OPTIONS');
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Method not allowed');
    }
    return handleStatic(req, res);
  });
}

module.exports = { createServer, resolveStaticPath, validatePayload, countryToCode };

if (require.main === module) {
  createServer().listen(PORT, HOST, () => {
    const url = `http://localhost:${PORT}`;
    console.log('\n==================================================');
    console.log(' GlobalHunt AI dev server running (local only)');
    console.log(` App URL: ${url}`);
    console.log(` Curly API tester page: ${url}/curly-search.html`);
    console.log(` Curly API proxy: ${url}/api/curly-search`);
    console.log('==================================================\n');
  });
}
