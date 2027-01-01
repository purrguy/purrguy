/* purrguy.me — media guard.
   interkh's CDN injects ad reels onto raw video segment URLs. The source's own
   player avoids them by routing media through its /x-en-x/<cipher(base64(hour + path))>
   proxy path; we do the same for every interkh media request from the Movies page. */

self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()); });

let timeOffset = 0;

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'cdn-time' && Number.isFinite(Number(data.unixTime))) {
    timeOffset = Number(data.unixTime) * 1000 - Date.now();
  }
});

const R = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const J = 'DlChEXitLONYRkFjAsnBbymWzSHMqKPgQZpvwerofJTVdIuUcxaG';
const MEDIA_RE = /\.(mpd|m3u8|webm|ts)$/i;

function cipher(e) {
  let out = '';
  for (let i = 0; i < e.length; i++) {
    const c = e[i];
    const idx = R.indexOf(c);
    out += idx >= 0 ? J[idx] : c;
  }
  return out;
}

function encodeMediaUrl(urlStr) {
  let u;
  try { u = new URL(urlStr); } catch (e) { return urlStr; }
  if (u.pathname.indexOf('/x-en-x/') !== -1) return urlStr;
  const hour = Math.round((Date.now() + timeOffset) / 1000 / 60 / 60);
  const raw = hour + '/' + u.pathname + u.search;
  let b64;
  try { b64 = btoa(raw); } catch (e) { return urlStr; }
  return u.origin + '/x-en-x/' + cipher(b64);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let u;
  try { u = new URL(req.url); } catch (e) { return; }
  if (!/(^|\.)interkh\.com$/i.test(u.hostname)) return;
  if (!MEDIA_RE.test(u.pathname)) return;
  if (u.pathname.indexOf('/x-en-x/') !== -1) return;
  event.respondWith(handleMedia(req));
});

async function handleMedia(req) {
  const encoded = encodeMediaUrl(req.url);
  try {
    const res = await fetch(encoded, { method: 'GET', credentials: 'omit', cache: 'no-store', mode: 'cors', redirect: 'follow' });
    if (res.ok) return res;
  } catch (e) {}
  try {
    return await fetch(req, { method: 'GET', credentials: 'omit', cache: 'no-store' });
  } catch (e) {
    return new Response('', { status: 502 });
  }
}
