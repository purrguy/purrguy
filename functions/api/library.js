/* purrguy.me — movie library API, stored in Workers KV under a 6-digit code */

const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

const TOKEN_RE = /^\d{6}$/;
const MAX_ITEMS = 200;
const MAX_BODY = 250000;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: HEADERS });
}

function str(v, max) {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function normalizeLibrary(input) {
  const items = [];
  const arr = input && Array.isArray(input.items) ? input.items.slice(0, MAX_ITEMS) : [];
  for (const raw of arr) {
    if (!raw || typeof raw !== 'object') continue;
    const key = str(raw.key || raw.url, 500).trim();
    if (!key) continue;
    const kind = raw.kind === 'series' ? 'series' : 'movie';
    const watchedRaw = raw.watchedEpisodes && typeof raw.watchedEpisodes === 'object'
      ? raw.watchedEpisodes : {};
    const watchedEpisodes = {};
    let n = 0;
    for (const k of Object.keys(watchedRaw)) {
      if (n >= 500) break;
      if (/^\d+:\d+$/.test(k) && watchedRaw[k]) {
        watchedEpisodes[k] = true;
        n++;
      }
    }
    items.push({
      key,
      url: str(raw.url || key, 500),
      title: str(raw.title, 200),
      poster: str(raw.poster, 600),
      year: str(raw.year, 12),
      genre: str(raw.genre, 120),
      quality: str(raw.quality, 80),
      kind,
      season: kind === 'series' ? str(String(raw.season == null ? '' : raw.season), 8) : '',
      episode: kind === 'series' ? str(String(raw.episode == null ? '' : raw.episode), 8) : '',
      episodeTitle: str(raw.episodeTitle, 240),
      time: num(raw.time),
      duration: num(raw.duration),
      watched: raw.watched === true,
      watchedEpisodes,
      dub: str(raw.dub, 120),
      updatedAt: num(raw.updatedAt) || Date.now()
    });
  }
  items.sort((a, b) => b.updatedAt - a.updatedAt);
  return { items };
}

function randomToken() {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return String(100000 + (a[0] % 900000));
}

async function readBody(request) {
  const text = await request.text();
  if (text.length > MAX_BODY) return { tooBig: true };
  if (!text.trim()) return { data: {} };
  try {
    const data = JSON.parse(text);
    return { data: data && typeof data === 'object' ? data : {} };
  } catch {
    return { badJson: true };
  }
}

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: HEADERS });
  }
  const kv = env && env.MOVIE_LIBRARY;
  if (!kv) return json({ error: 'Library storage unavailable' }, 503);

  if (request.method === 'GET') {
    const url = new URL(request.url);
    const token = String(url.searchParams.get('token') || '').trim();
    if (!TOKEN_RE.test(token)) return json({ error: 'bad-token' }, 400);
    let raw;
    try {
      raw = await kv.get('lib:' + token);
    } catch (e) {
      return json({ error: 'storage-error' }, 502);
    }
    if (!raw) return json({ error: 'not-found' }, 404);
    let stored;
    try { stored = JSON.parse(raw); } catch { return json({ error: 'storage-error' }, 502); }
    return json({
      ok: true,
      token,
      library: {
        created: stored.created || 0,
        updated: stored.updated || 0,
        items: normalizeLibrary(stored).items
      }
    });
  }

  if (request.method === 'POST' || request.method === 'PUT') {
    const parsed = await readBody(request);
    if (parsed.tooBig) return json({ error: 'too-big' }, 413);
    if (parsed.badJson) return json({ error: 'bad-json' }, 400);
    const body = parsed.data;
    const token = String(body.token || '').trim();
    const now = Date.now();

    if (token) {
      if (!TOKEN_RE.test(token)) return json({ error: 'bad-token' }, 400);
      let raw;
      try {
        raw = await kv.get('lib:' + token);
      } catch (e) {
        return json({ error: 'storage-error' }, 502);
      }
      if (!raw) return json({ error: 'not-found' }, 404);
      let stored;
      try { stored = JSON.parse(raw); } catch { stored = { created: now }; }
      const lib = normalizeLibrary(body.library);
      const next = { created: stored.created || now, updated: now, items: lib.items };
      try {
        await kv.put('lib:' + token, JSON.stringify(next));
      } catch (e) {
        return json({ error: 'storage-error' }, 502);
      }
      return json({ ok: true, token, library: next });
    }

    // No token -> mint a new 6-digit library code.
    const initial = normalizeLibrary(body.library);
    for (let attempt = 0; attempt < 12; attempt++) {
      const fresh = randomToken();
      const key = 'lib:' + fresh;
      let existing;
      try {
        existing = await kv.get(key);
      } catch (e) {
        return json({ error: 'storage-error' }, 502);
      }
      if (existing) continue;
      const next = { created: now, updated: now, items: initial.items };
      try {
        await kv.put(key, JSON.stringify(next));
      } catch (e) {
        return json({ error: 'storage-error' }, 502);
      }
      return json({ ok: true, token: fresh, library: next });
    }
    return json({ error: 'try-again' }, 503);
  }

  return json({ error: 'method-not-allowed' }, 405);
}
