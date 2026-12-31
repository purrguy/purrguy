/* purrguy.me — send mail through Brevo, gated by a TOTP code (Authy).
   Secrets come from Cloudflare Pages env vars only:
     MAIL_TOTP_SECRET  — base32 TOTP secret (shared with Authy)
     BREVO_API_KEY     — Brevo API key
     MAIL_FROM         — sender address (default me@purrguy.me)
     MAIL_FROM_NAME    — sender display name (default purrguy)
   KV binding MOVIE_LIBRARY is reused for rate limits + TOTP replay protection. */

const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store'
};

const EMAIL_RE = /^[^\s@<>()"',;:]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const ATTEMPT_LIMIT = 10;
const ATTEMPT_TTL = 600;
const DAILY_LIMIT = 40;
const DAILY_TTL = 172800;
const ALLOWED_ORIGINS = ['https://purrguy.me', 'https://www.purrguy.me', 'https://purrguy.pages.dev'];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: HEADERS });
}

function originAllowed(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    const u = new URL(origin);
    return u.protocol === 'https:' && u.hostname.endsWith('.purrguy.pages.dev');
  } catch {
    return false;
  }
}

function decodeBase32(input) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(input || '').toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) throw new Error('bad base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

async function totpAt(secretBytes, counter) {
  const msg = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) {
    msg[i] = c & 0xff;
    c = Math.floor(c / 256);
  }
  const key = await crypto.subtle.importKey('raw', secretBytes, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const off = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 1000000).padStart(6, '0');
}

function timingSafeEqualStr(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyTotp(secret, code, nowMs) {
  let key;
  try {
    key = decodeBase32(secret);
  } catch {
    return null;
  }
  if (!key.length) return null;
  const counter = Math.floor(nowMs / 30000);
  for (const delta of [-1, 0, 1]) {
    const step = counter + delta;
    const expected = await totpAt(key, step);
    if (timingSafeEqualStr(expected, code)) return step;
  }
  return null;
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest).slice(0, 12))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function kvGetJson(kv, key) {
  if (!kv) return null;
  try {
    return await kv.get(key, 'json');
  } catch {
    return null;
  }
}

async function kvPutJson(kv, key, value, ttl) {
  if (!kv) return;
  try {
    const opts = ttl ? { expirationTtl: ttl } : undefined;
    await kv.put(key, JSON.stringify(value), opts);
  } catch {
    /* KV best-effort; never fail the request on it */
  }
}

async function bumpAttempts(kv, key) {
  if (!kv) return { ok: true };
  const now = Date.now();
  const rec = await kvGetJson(kv, key);
  if (!rec || typeof rec.reset !== 'number' || rec.reset <= now) {
    await kvPutJson(kv, key, { count: 1, reset: now + ATTEMPT_TTL * 1000 }, ATTEMPT_TTL);
    return { ok: true };
  }
  if (rec.count >= ATTEMPT_LIMIT) {
    return { ok: false, retry: Math.max(1, Math.ceil((rec.reset - now) / 1000)) };
  }
  const ttl = Math.max(60, Math.ceil((rec.reset - now) / 1000));
  await kvPutJson(kv, key, { count: rec.count + 1, reset: rec.reset }, ttl);
  return { ok: true };
}

export async function onRequestPost({ request, env }) {
  try {
    if (!originAllowed(request)) return json({ ok: false, error: 'Forbidden' }, 403);

    let data;
    try {
      data = await request.json();
    } catch {
      return json({ ok: false, error: 'Invalid request' }, 400);
    }
    if (!data || typeof data !== 'object') return json({ ok: false, error: 'Invalid request' }, 400);

    const to = typeof data.to === 'string' ? data.to.trim() : '';
    const subject = typeof data.subject === 'string' ? data.subject.replace(/[\r\n]+/g, ' ').trim() : '';
    const body = typeof data.body === 'string' ? data.body.slice(0, 5000) : '';
    const code = typeof data.code === 'string' ? data.code.trim() : '';

    if (!EMAIL_RE.test(to) || to.length > 254) return json({ ok: false, error: 'Invalid request' }, 400);
    if (!subject || subject.length > 200) return json({ ok: false, error: 'Invalid request' }, 400);
    if (!body.trim()) return json({ ok: false, error: 'Invalid request' }, 400);
    if (!/^\d{6}$/.test(code)) return json({ ok: false, error: 'Invalid code' }, 401);

    const kv = env && env.MOVIE_LIBRARY;
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const ipKey = await sha256Hex('purrguy-mail:' + ip);
    const attempt = await bumpAttempts(kv, 'mail:attempt:' + ipKey);
    if (!attempt.ok) {
      return new Response(JSON.stringify({ ok: false, error: 'Too many attempts' }), {
        status: 429,
        headers: { ...HEADERS, 'Retry-After': String(attempt.retry || 600) }
      });
    }

    const secret = env && env.MAIL_TOTP_SECRET;
    const apiKey = env && env.BREVO_API_KEY;
    const from = (env && env.MAIL_FROM) || 'me@purrguy.me';
    const fromName = (env && env.MAIL_FROM_NAME) || 'purrguy';
    if (!secret || !apiKey) return json({ ok: false, error: 'Mail is not configured' }, 503);

    const step = await verifyTotp(secret, code, Date.now());
    if (step === null) return json({ ok: false, error: 'Invalid code' }, 401);

    const last = await kvGetJson(kv, 'mail:totp:last');
    if (last && typeof last.step === 'number' && step <= last.step) {
      return json({ ok: false, error: 'Invalid code' }, 401);
    }

    const dayKey = 'mail:daily:' + new Date().toISOString().slice(0, 10);
    const daily = await kvGetJson(kv, dayKey);
    const used = daily && typeof daily.count === 'number' ? daily.count : 0;
    if (used >= DAILY_LIMIT) return json({ ok: false, error: 'Daily limit reached' }, 429);

    await kvPutJson(kv, 'mail:totp:last', { step }, DAILY_TTL);
    await kvPutJson(kv, dayKey, { count: used + 1 }, DAILY_TTL);

    let upstream;
    try {
      upstream = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': apiKey,
          'content-type': 'application/json',
          accept: 'application/json'
        },
        body: JSON.stringify({
          sender: { name: fromName, email: from },
          replyTo: { email: from, name: fromName },
          to: [{ email: to }],
          subject,
          textContent: body
        })
      });
    } catch {
      return json({ ok: false, error: 'Could not send' }, 502);
    }
    if (!upstream.ok) return json({ ok: false, error: 'Could not send' }, 502);

    return json({ ok: true }, 200);
  } catch {
    return json({ ok: false, error: 'Invalid request' }, 400);
  }
}
