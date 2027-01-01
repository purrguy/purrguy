/* Movies client logic — search, native HLS playback, and the shared flip-fullscreen player */

(function () {
  'use strict';

  const searchInput = document.getElementById('mv-search');
  const searchBtn = document.getElementById('mv-search-btn');
  const resultsEl = document.getElementById('mv-results');
  const noteEl = document.getElementById('mv-note');
  const placeholder = document.getElementById('mv-placeholder');
  const videoBox = document.getElementById('mv-video-box');
  const video = document.getElementById('mv-video');
  const fullscreenBtn = document.getElementById('mv-fullscreen');
  const resetBtn = document.getElementById('mv-reset');
  const sourceLink = document.getElementById('mv-source');
  const downloadBtn = document.getElementById('mv-download');
  const dlQualitySel = document.getElementById('mv-dl-quality');
  const dlStatusEl = document.getElementById('mv-dl-status');
  const skipBtn = document.getElementById('mv-skip');
  const skipLabel = document.getElementById('mv-skip-label');
  const resizeHandle = document.getElementById('mv-resize-handle');
  const container = document.getElementById('mv-player-container');
  const titleEl = document.getElementById('mv-title');
  const metaEl = document.getElementById('mv-meta');

  /* Episode / season switcher */
  const episodesEl = document.getElementById('mv-episodes');
  const seasonField = document.getElementById('mv-season-field');
  const episodeField = document.getElementById('mv-episode-field');
  const seasonSelect = document.getElementById('mv-season');
  const episodeSelect = document.getElementById('mv-episode');
  const dubField = document.getElementById('mv-dub-field');
  const dubSelect = document.getElementById('mv-dub');
  const epNavEl = document.getElementById('mv-ep-nav');
  const prevEpBtn = document.getElementById('mv-prev-ep');
  const nextEpBtn = document.getElementById('mv-next-ep');
  const epTitleEl = document.getElementById('mv-ep-title');

  /* Library */
  const libCodeRow = document.getElementById('mv-lib-code-row');
  const libCodeEl = document.getElementById('mv-lib-code');
  const libCopyBtn = document.getElementById('mv-lib-copy');
  const libCreateBtn = document.getElementById('mv-lib-create');
  const libLoadInput = document.getElementById('mv-lib-load-input');
  const libLoadBtn = document.getElementById('mv-lib-load-btn');
  const libNote = document.getElementById('mv-lib-note');
  const libItemsEl = document.getElementById('mv-lib-items');
  const LIB_TOKEN_KEY = 'purrguy.movieLibrary.token';

  let currentMovie = null;
  let currentData = null;
  let currentPlayerPage = '';
  let currentStream = '';
  let hls = null;
  let dashPlayer = null;
  let streamKind = '';
  let currentSeasons = null;
  let currentSeason = null;
  let currentEpisode = null;
  let pendingResume = 0;
  let currentAudio = null;
  let currentRootAudio = null;
  let currentDubLabel = '';
  let dubChoices = [];
  let currentSections = [];
  let activeSkipSection = null;
  let downloading = false;
  let ffmpegInstance = null;
  let ffmpegLoading = null;
  let dashManifestUrl = '';
  let hlsManifestUrl = '';
  let dashLoadSeq = 0;
  let hlsLoadSeq = 0;
  let mediaCdnUnix = 0;

  /* Service worker rewrites interkh media URLs through the source's clean
     /x-en-x/ proxy path (the one its own player uses to avoid ad reels). */
  const swReady = (('serviceWorker' in navigator))
    ? navigator.serviceWorker.register('/sw-media.js').then(() => Promise.race([
        navigator.serviceWorker.ready,
        new Promise((r) => setTimeout(() => r(null), 1800))
      ])).then((reg) => {
        if (mediaCdnUnix && navigator.serviceWorker.controller) {
          navigator.serviceWorker.controller.postMessage({ type: 'cdn-time', unixTime: mediaCdnUnix });
        }
        return reg;
      }).catch(() => null)
    : Promise.resolve(null);

  function pushCdnTime(unix) {
    if (!unix) return;
    mediaCdnUnix = unix;
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: 'cdn-time', unixTime: unix });
    }
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (mediaCdnUnix && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({ type: 'cdn-time', unixTime: mediaCdnUnix });
      }
    });
  }

  let libraryToken = '';
  let library = { items: [] };
  let libSaveTimer = null;
  let libSaving = false;
  let libDirty = false;
  let lastProgressSync = 0;

  const isPhone = () =>
    window.matchMedia('(max-width: 820px)').matches ||
    (navigator.maxTouchPoints > 0 && window.innerWidth < 1024);

  const escapeHtml = (s) => {
    const d = document.createElement('div');
    d.textContent = s == null ? '' : s;
    return d.innerHTML;
  };

  /* ---------------- Search ---------------- */

  async function doSearch() {
    const q = searchInput.value.trim();
    if (!q) return;
    searchBtn.disabled = true;
    searchBtn.textContent = 'Searching…';
    noteEl.textContent = '';
    resultsEl.innerHTML = '<div class="yv-empty">Looking through the shelves…</div>';

    try {
      const res = await fetch('/api/movies?q=' + encodeURIComponent(q));
      const data = await res.json();

      if (!data.items || data.items.length === 0) {
        noteEl.textContent = 'Nothing found. Try a shorter or different title.';
        resultsEl.innerHTML = '<div class="yv-empty">No movies found.</div>';
        return;
      }

      noteEl.textContent = data.exact
        ? data.items.length + ' result' + (data.items.length === 1 ? '' : 's')
        : 'No exact match — showing similar movies';

      renderResults(data.items);
    } catch (e) {
      noteEl.textContent = 'Search failed. Try again in a moment.';
      resultsEl.innerHTML = '<div class="yv-empty">Could not search right now.</div>';
    } finally {
      searchBtn.disabled = false;
      searchBtn.textContent = 'Search';
    }
  }

  function renderResults(items) {
    resultsEl.innerHTML = '';
    items.forEach((item) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'mv-item';

      const posterSrc = item.poster ? '/api/img?u=' + encodeURIComponent(item.poster) : '';
      const poster = posterSrc
        ? '<img class="mv-poster" loading="lazy" src="' + escapeHtml(posterSrc) + '" alt="" onerror="this.style.display=\'none\'">'
        : '<span class="mv-poster-empty">&#127916;</span>';

      const sub = [item.year, item.genre, item.quality].filter(Boolean).join(' · ');
      const badge = item.exact
        ? '<span class="mv-badge exact">MATCH</span>'
        : '<span class="mv-badge">SIMILAR</span>';

      el.innerHTML =
        poster +
        '<span class="mv-info">' +
          '<span class="mv-name">' + escapeHtml(item.title) + '</span>' +
          '<span class="mv-sub">' + escapeHtml(sub) + '</span><br>' +
          badge +
        '</span>';

      el.addEventListener('click', () => selectMovie(item, el));
      resultsEl.appendChild(el);
    });
  }

  /* ---------------- Player ---------------- */

  function teardownVideo() {
    hideSkipButton();
    dashLoadSeq++;
    hlsLoadSeq++;
    if (dashManifestUrl) {
      try { URL.revokeObjectURL(dashManifestUrl); } catch (e) {}
      dashManifestUrl = '';
    }
    if (hlsManifestUrl) {
      try { URL.revokeObjectURL(hlsManifestUrl); } catch (e) {}
      hlsManifestUrl = '';
    }
    if (hls) {
      hls.destroy();
      hls = null;
    }
    if (dashPlayer) {
      const player = dashPlayer;
      dashPlayer = null;
      try { player.reset(); } catch (e) {}
    }
    streamKind = '';
    currentStream = '';
    try { video.pause(); } catch (e) {}
    try { video.currentTime = 0; } catch (e) {}
    video.removeAttribute('src');
    try { video.load(); } catch (e) {}
  }

  function showPlaybackError(message) {
    placeholder.innerHTML =
      '<div class="yv-placeholder-icon">&#9888;</div><p>Could not play this movie.</p>' +
      '<p class="yv-hint">' + escapeHtml(message) + '</p>';
    placeholder.classList.remove('hidden');
    videoBox.classList.add('hidden');
    updateDownloadButton();
  }

  async function playStream(url, startAt) {
    teardownVideo();
    await swReady;
    const seq = ++hlsLoadSeq;
    currentStream = url;
    streamKind = 'hls';
    pendingResume = Math.max(0, Number(startAt) || 0);
    resetDubOptions();
    updateDownloadButton();

    let sourceUrl = url;
    if (window.Hls && window.Hls.isSupported()) {
      try {
        const clean = await makeCleanHlsUrl(url);
        if (seq !== hlsLoadSeq) {
          if (clean && clean.startsWith('blob:')) URL.revokeObjectURL(clean);
          return;
        }
        if (clean && clean.startsWith('blob:')) {
          hlsManifestUrl = clean;
          sourceUrl = clean;
        }
      } catch (e) {}
      if (seq !== hlsLoadSeq) return;
    }

    let ready = false;
    const applyResume = () => {
      if (pendingResume > 1) {
        let target = pendingResume;
        const d = video.duration;
        if (Number.isFinite(d) && d > 0 && target > d - 2) target = Math.max(0, d - 2);
        try { video.currentTime = target; } catch (e) {}
        pendingResume = 0;
      }
    };
    const onReady = () => {
      if (ready) return;
      ready = true;
      placeholder.classList.add('hidden');
      video.play().catch(() => { /* autoplay may need a tap — the controls are right there */ });
    };

    video.addEventListener('loadedmetadata', applyResume, { once: true });
    video.addEventListener('loadedmetadata', onReady, { once: true });

    if (window.Hls && window.Hls.isSupported()) {
      hls = new window.Hls({ maxBufferLength: 30, enableWorker: true });
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        buildDubOptions();
        onReady();
      });
      if (window.Hls.Events.AUDIO_TRACKS_UPDATED) {
        hls.on(window.Hls.Events.AUDIO_TRACKS_UPDATED, buildDubOptions);
      }
      hls.on(window.Hls.Events.ERROR, (_, data) => {
        if (!data || !data.fatal) return;
        if (data.type === window.Hls.ErrorTypes.NETWORK_ERROR) {
          hls.startLoad();
          return;
        }
        if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError();
          return;
        }
        showPlaybackError('The video stream stopped responding.');
      });
      hls.loadSource(sourceUrl);
      hls.attachMedia(video);
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url;
    } else {
      showPlaybackError('This browser does not support HLS video.');
    }
  }

  function dashSupported() {
    if (!window.dashjs || !window.dashjs.MediaPlayer) return false;
    try {
      if (typeof window.dashjs.supportsMediaSource === 'function') return window.dashjs.supportsMediaSource();
    } catch (e) {}
    return true;
  }

  /* DASH (VP9/Opus WebM) comes from a separate pipeline than HLS TS, so the
     source's video-track ad replacement on HLS segments doesn't hit it.
     Falls back to HLS when DASH can't start. */
  async function playDashStream(url, startAt, fallbackHlsUrl) {
    teardownVideo();
    await swReady;
    const seq = ++dashLoadSeq;
    currentStream = url;
    streamKind = 'dash';
    pendingResume = Math.max(0, Number(startAt) || 0);
    resetDubOptions();
    updateDownloadButton();

    let sourceUrl = url;
    try {
      const clean = await makeCleanDashUrl(url);
      if (seq !== dashLoadSeq) {
        if (clean && clean.startsWith('blob:')) URL.revokeObjectURL(clean);
        return;
      }
      if (clean && clean.startsWith('blob:')) {
        dashManifestUrl = clean;
        sourceUrl = clean;
      }
    } catch (e) {}
    if (seq !== dashLoadSeq) return;

    let ready = false;
    let failed = false;
    const events = window.dashjs.MediaPlayer.events;

    const fallback = () => {
      if (failed) return;
      failed = true;
      if (dashPlayer) {
        const player = dashPlayer;
        dashPlayer = null;
        try { player.reset(); } catch (e) {}
      }
      if (fallbackHlsUrl) playStream(fallbackHlsUrl, startAt);
      else showPlaybackError('The video stream stopped responding.');
    };

    const onReady = () => {
      if (ready) return;
      ready = true;
      placeholder.classList.add('hidden');
      buildDubOptions();
      video.play().catch(() => { /* autoplay may need a tap — the controls are right there */ });
    };

    try {
      const player = window.dashjs.MediaPlayer().create();
      dashPlayer = player;
      player.on(events.STREAM_INITIALIZED, () => {
        if (dashPlayer !== player || failed) return;
        if (pendingResume > 1) {
          let target = pendingResume;
          let d = 0;
          try { d = Number(player.duration()); } catch (e) {}
          if (Number.isFinite(d) && d > 0 && target > d - 2) target = Math.max(0, d - 2);
          try { player.seek(target); } catch (e) {}
          pendingResume = 0;
        }
        onReady();
      });
      player.on(events.ERROR, () => {
        if (dashPlayer !== player || failed) return;
        if (!ready) fallback();
      });
      player.initialize(video, sourceUrl, false);
    } catch (e) {
      fallback();
    }
  }

  /* ---------------- Skip markers ---------------- */

  const SKIP_LABELS = {
    repeat: 'Skip recap',
    screen: 'Skip intro',
    titer: 'Skip credits'
  };

  function normalizeSections(sections) {
    if (!Array.isArray(sections)) return [];
    return sections
      .filter((s) => s && typeof s === 'object' && s.skip === true)
      .map((s) => ({
        start: Number(s.start),
        end: Number(s.end),
        type: String(s.type || ''),
        title: String(s.title || '')
      }))
      .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
      .sort((a, b) => a.start - b.start);
  }

  function skipLabelFor(section) {
    if (section && section.title) return section.title;
    return (section && SKIP_LABELS[section.type]) || 'Skip';
  }

  function setSkipSection(section) {
    activeSkipSection = section || null;
    if (!skipBtn) return;
    if (!activeSkipSection) {
      skipBtn.classList.add('hidden');
      return;
    }
    const label = skipLabelFor(activeSkipSection);
    if (skipLabel) skipLabel.textContent = label;
    skipBtn.setAttribute('aria-label', label);
    skipBtn.classList.remove('hidden');
  }

  function hideSkipButton() {
    setSkipSection(null);
  }

  function updateSkipButton() {
    if (!currentSections || !currentSections.length || !currentStream) {
      hideSkipButton();
      return;
    }
    const t = Number(video.currentTime) || 0;
    const found = currentSections.find((s) => t >= s.start - 0.1 && t < s.end - 0.15);
    setSkipSection(found || null);
  }

  if (skipBtn) {
    skipBtn.addEventListener('click', () => {
      const sec = activeSkipSection;
      if (!sec) return;
      let target = sec.end;
      const d = Number(video.duration);
      if (Number.isFinite(d) && d > 0) target = Math.min(target, d - 0.1);
      try { video.currentTime = Math.max(0, target); } catch (e) {}
      hideSkipButton();
    });
  }

  /* ---------------- Episode / season switcher ---------------- */

  function normalizeAudio(audio) {
    if (!audio || typeof audio !== 'object') return null;
    const names = Array.isArray(audio.names)
      ? audio.names.map((x) => String(x == null ? '' : x)) : [];
    const order = Array.isArray(audio.order)
      ? audio.order.map((x) => { const n = Number(x); return Number.isFinite(n) ? n : 0; }) : [];
    if (!names.length && !order.length) return null;
    return { names, order };
  }

  function parsePageAudio(html) {
    const re = /audio\s*:\s*(\{[^{}]*"names"\s*:\s*\[[^\]]*\][^{}]*\})/g;
    let m;
    while ((m = re.exec(html))) {
      try {
        const a = normalizeAudio(JSON.parse(m[1]));
        if (a && a.names.length) return a;
      } catch (e) {}
    }
    return null;
  }

  function extractJsonArrayAfter(html, marker) {
    const at = html.indexOf(marker);
    if (at < 0) return null;
    const start = html.indexOf('[', at + marker.length);
    if (start < 0) return null;
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let k = start; k < html.length; k++) {
      const c = html[k];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else {
        if (c === '"') inStr = true;
        else if (c === '[') depth++;
        else if (c === ']') {
          depth--;
          if (depth === 0) { end = k; break; }
        }
      }
    }
    if (end < 0) return null;
    try { return JSON.parse(html.slice(start, end + 1)); } catch (e) { return null; }
  }

  function parsePageSections(html) {
    const arr = extractJsonArrayAfter(html, 'sections:');
    return normalizeSections(arr);
  }

  function parseSeasonsFromHtml(html) {
    const arr = extractJsonArrayAfter(html, 'seasons:');
    if (!Array.isArray(arr)) return null;

    const seasons = arr.map((se) => {
      const eps = se && Array.isArray(se.episodes) ? se.episodes : [];
      return {
        season: String(se && se.season != null ? se.season : ''),
        blocked: !!(se && se.blocked),
        episodes: eps
          .filter((ep) => ep && typeof ep === 'object' && (ep.hls || ep.dash))
          .map((ep) => ({
            episode: String(ep.episode != null ? ep.episode : ''),
            title: ep.title || '',
            hls: ep.hls || '',
            dash: ep.dash || '',
            duration: Number(ep.duration) || 0,
            audio: normalizeAudio(ep.audio),
            sections: normalizeSections(ep.sections)
          }))
      };
    }).filter((se) => se.season !== '' && se.episodes.length);

    seasons.sort((a, b) => Number(a.season) - Number(b.season));
    seasons.forEach((se) => se.episodes.sort((a, b) => Number(a.episode) - Number(b.episode)));
    return seasons.length ? seasons : null;
  }

  /* The embedding player refuses requests that carry a Cloudflare Worker header
     (HTTP 422), but it does allow cross-origin reads from purrguy.me. Pull the
     player page straight from the browser; fall back to the server extractor. */
  async function loadPlayerMedia(playerUrl) {
    try {
      const r = await fetch(playerUrl, {
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer'
      });
      if (r.ok) {
        const html = await r.text();
        const um = html.match(/unixTime\s*=\s*(\d+)/);
        if (um) pushCdnTime(Number(um[1]));
        const audio = parsePageAudio(html);
        const seasons = parseSeasonsFromHtml(html);
        const sections = parsePageSections(html);
        if (seasons) return { seasons, stream: '', audio, sections };
        const m = html.match(/hls\s*:\s*["']([^"']+\.m3u8[^"']*)["']/i)
          || html.match(/["']((?:https?:)?\\?\/\\?\/[^"']+\.m3u8[^"']*)["']/i);
        if (m) return { seasons: null, stream: m[1].replace(/\\\//g, '/'), audio, sections };
      }
    } catch (e) {
      /* fall through to the server-side extractor */
    }

    try {
      const res = await fetch('/api/movies?stream=' + encodeURIComponent(playerUrl));
      const data = await res.json();
      if (data.stream) return { seasons: null, stream: data.stream, audio: null, sections: [] };
    } catch (e) {}

    return { seasons: null, stream: '', audio: null, sections: [] };
  }

  function findSeason(num) {
    if (!currentSeasons) return null;
    return currentSeasons.find((se) => String(se.season) === String(num)) || null;
  }

  function findEpisode(seasonObj, epNum) {
    if (!seasonObj) return null;
    return seasonObj.episodes.find((ep) => String(ep.episode) === String(epNum)) || null;
  }

  function fillSeasonSelect() {
    seasonSelect.innerHTML = '';
    currentSeasons.forEach((se) => {
      const opt = document.createElement('option');
      opt.value = String(se.season);
      opt.textContent = 'Season ' + se.season + ' (' + se.episodes.length + ' episodes)';
      seasonSelect.appendChild(opt);
    });
  }

  function fillEpisodeSelect(seasonObj, selectedEp) {
    episodeSelect.innerHTML = '';
    if (!seasonObj) return;
    seasonObj.episodes.forEach((ep) => {
      const opt = document.createElement('option');
      opt.value = String(ep.episode);
      const mins = ep.duration ? Math.round(ep.duration / 60) : 0;
      opt.textContent = 'Episode ' + ep.episode + (mins ? ' (' + mins + ' min)' : '');
      episodeSelect.appendChild(opt);
    });
    episodeSelect.value = String(selectedEp);
  }

  function resetDubOptions() {
    dubChoices = [];
    if (dubSelect) dubSelect.innerHTML = '';
    if (dubField) dubField.classList.add('hidden');
    if (episodesEl && !(currentSeasons && currentSeasons.length)) {
      episodesEl.classList.add('hidden');
    }
  }

  function setEpisodesVisibility() {
    const hasSeasons = !!(currentSeasons && currentSeasons.length);
    const hasDubs = !!(dubChoices && dubChoices.length > 1);
    if (seasonField) seasonField.classList.toggle('hidden', !hasSeasons);
    if (episodeField) episodeField.classList.toggle('hidden', !hasSeasons);
    if (epNavEl) epNavEl.classList.toggle('hidden', !hasSeasons);
    if (dubField) dubField.classList.toggle('hidden', !hasDubs);
    if (episodesEl) episodesEl.classList.toggle('hidden', !(hasSeasons || hasDubs));
  }

  function buildDubOptions() {
    if (!dubSelect) return;
    const names = currentAudio && Array.isArray(currentAudio.names) ? currentAudio.names : [];
    const order = currentAudio && Array.isArray(currentAudio.order) ? currentAudio.order : [];
    let entries = [];
    let activeHlsTrack = null;

    if (streamKind === 'dash' && dashPlayer) {
      let tracks = [];
      try { tracks = dashPlayer.getTracksFor('audio') || []; } catch (e) {}
      if (!tracks.length) {
        resetDubOptions();
        setEpisodesVisibility();
        return;
      }
      let currentTrack = null;
      try { currentTrack = dashPlayer.getCurrentTrackFor('audio'); } catch (e) {}
      entries = tracks.map((tr, i) => {
        const lang = String(tr && tr.lang ? tr.lang : '');
        const m = lang.match(/(\d+)$/);
        const s = m ? Number(m[1]) : i;
        const label = names.length > s && names[s] ? String(names[s]) : (lang || ('Track ' + (i + 1)));
        const pos = order.length > s && Number.isFinite(Number(order[s]))
          ? Number(order[s])
          : (order.length === tracks.length ? Number(order[i]) : s);
        let isCurrent = false;
        if (currentTrack) {
          isCurrent = currentTrack === tr || (currentTrack.index === tr.index && currentTrack.lang === tr.lang);
        }
        return { original: i, pos: Number.isFinite(pos) ? pos : i, label, track: tr, current: isCurrent };
      });
    } else if (hls && hls.audioTracks) {
      const tracks = Array.prototype.slice.call(hls.audioTracks);
      if (!tracks.length) {
        resetDubOptions();
        setEpisodesVisibility();
        return;
      }
      activeHlsTrack = hls.audioTrack;
      const useNames = names.length === tracks.length;
      entries = tracks.map((tr, s) => {
        const label = useNames && names[s] ? String(names[s]) : (tr.name || ('Track ' + (s + 1)));
        const pos = order.length === tracks.length ? Number(order[s]) : s;
        return { original: s, pos: Number.isFinite(pos) ? pos : s, label };
      });
    } else {
      resetDubOptions();
      setEpisodesVisibility();
      return;
    }

    entries.sort((a, b) => a.pos - b.pos || a.original - b.original);
    dubChoices = entries;

    const prevLabel = currentDubLabel;
    let chosen = prevLabel
      ? entries.find((e) => e.label.toLowerCase() === prevLabel.toLowerCase())
      : null;
    if (!chosen) {
      chosen = entries.find((e) => e.original === 0) || entries.find((e) => e.current) || entries[0];
    }

    dubSelect.innerHTML = '';
    entries.forEach((e) => {
      const opt = document.createElement('option');
      opt.value = String(e.original);
      opt.textContent = e.label;
      dubSelect.appendChild(opt);
    });
    dubSelect.value = String(chosen.original);
    currentDubLabel = chosen.label;

    if (streamKind === 'dash' && dashPlayer) {
      if (chosen.track && !chosen.current) {
        try { dashPlayer.setCurrentTrack(chosen.track); } catch (err) {}
      }
    } else if (hls && activeHlsTrack !== chosen.original) {
      try { hls.audioTrack = chosen.original; } catch (err) {}
    }
    setEpisodesVisibility();
    if (chosen.label !== prevLabel) syncLibrary(false);
  }

  dubSelect.addEventListener('change', () => {
    const idx = parseInt(dubSelect.value, 10);
    if (isNaN(idx)) return;
    if (streamKind === 'dash' && dashPlayer) {
      let track = null;
      try { track = (dashPlayer.getTracksFor('audio') || [])[idx] || null; } catch (e) {}
      if (track) { try { dashPlayer.setCurrentTrack(track); } catch (e) {} }
    } else if (hls) {
      try { hls.audioTrack = idx; } catch (e) {}
    } else {
      return;
    }
    const opt = dubSelect.options[dubSelect.selectedIndex];
    currentDubLabel = opt ? opt.textContent : '';
    syncLibrary(true);
  });

  function findAdjacentEpisode(dir) {
    if (!currentSeasons) return null;
    const flat = [];
    currentSeasons.forEach((se) => se.episodes.forEach((ep) => flat.push({ season: se, ep })));
    const idx = flat.findIndex((x) => String(x.season.season) === String(currentSeason)
      && currentEpisode && String(x.ep.episode) === String(currentEpisode.episode));
    if (idx < 0) return null;
    return flat[idx + dir] || null;
  }

  function updateEpisodeNavButtons() {
    prevEpBtn.disabled = !findAdjacentEpisode(-1);
    nextEpBtn.disabled = !findAdjacentEpisode(1);
  }

  function setupEpisodes(seasons, resume) {
    currentSeasons = seasons;
    currentEpisode = null;
    if (!seasons || !seasons.length) {
      seasonSelect.innerHTML = '';
      episodeSelect.innerHTML = '';
      epTitleEl.textContent = '';
      setEpisodesVisibility();
      return null;
    }
    fillSeasonSelect();
    let seasonObj = null, ep = null;
    if (resume && resume.season != null && resume.episode != null) {
      seasonObj = findSeason(resume.season);
      if (seasonObj) ep = findEpisode(seasonObj, resume.episode);
    }
    if (!seasonObj) {
      seasonObj = seasons[0];
      ep = seasonObj.episodes[0];
    }
    if (!ep) ep = seasonObj.episodes[0];
    currentSeason = String(seasonObj.season);
    currentEpisode = ep;
    seasonSelect.value = currentSeason;
    fillEpisodeSelect(seasonObj, ep.episode);
    updateEpisodeNavButtons();
    setEpisodesVisibility();
    return ep;
  }

  function playEpisode(seasonNumber, episodeNumber, opts) {
    opts = opts || {};
    if (!currentSeasons) return;
    if (!downloading) setDlStatus('');
    const seasonObj = findSeason(seasonNumber) || currentSeasons[0];
    if (!seasonObj) return;
    const ep = findEpisode(seasonObj, episodeNumber) || seasonObj.episodes[0];
    if (!ep || (!ep.hls && !ep.dash)) {
      showPlaybackError('This episode has no playable stream.');
      return;
    }
    if (currentStream && currentData && currentEpisode) syncLibrary(false);
    currentSeason = String(seasonObj.season);
    currentEpisode = ep;
    currentAudio = ep.audio || currentRootAudio || null;
    currentSections = ep.sections || [];
    seasonSelect.value = currentSeason;
    fillEpisodeSelect(seasonObj, ep.episode);
    episodeSelect.value = String(ep.episode);
    updateEpisodeNavButtons();
    setEpisodesVisibility();

    const mins = ep.duration ? Math.round(ep.duration / 60) : 0;
    epTitleEl.textContent = (ep.title || ('Season ' + currentSeason + ' · Episode ' + ep.episode))
      + (mins ? ' · ' + mins + ' min' : '');
    titleEl.textContent = (currentData && currentData.title) || (currentMovie && currentMovie.title) || 'Series';
    metaEl.textContent = 'Season ' + currentSeason + ' · Episode ' + ep.episode;
    closeFS();
    placeholder.classList.remove('hidden');
    placeholder.innerHTML =
      '<div class="yv-placeholder-icon">&#127916;</div><p>Buffering ' + escapeHtml(ep.title || ('Episode ' + ep.episode)) + '…</p>';
    videoBox.classList.remove('hidden');
    if (ep.dash && dashSupported()) {
      playDashStream(ep.dash, opts.startTime || 0, ep.hls || '');
    } else if (ep.hls) {
      playStream(ep.hls, opts.startTime || 0);
    } else if (ep.dash) {
      playDashStream(ep.dash, opts.startTime || 0, '');
    } else {
      showPlaybackError('This episode has no playable stream.');
    }
    updateDownloadButton();
    syncLibrary(true);
  }

  seasonSelect.addEventListener('change', () => {
    if (!currentSeasons) return;
    const seasonObj = findSeason(seasonSelect.value) || currentSeasons[0];
    if (!seasonObj) return;
    const ep = findEpisode(seasonObj, episodeSelect.value) || seasonObj.episodes[0];
    playEpisode(seasonObj.season, ep.episode, { startTime: 0 });
  });
  episodeSelect.addEventListener('change', () => {
    if (!currentSeasons) return;
    playEpisode(seasonSelect.value, episodeSelect.value, { startTime: 0 });
  });
  prevEpBtn.addEventListener('click', () => {
    const prev = findAdjacentEpisode(-1);
    if (prev) playEpisode(prev.season.season, prev.ep.episode, { startTime: 0 });
  });
  nextEpBtn.addEventListener('click', () => {
    const next = findAdjacentEpisode(1);
    if (next) playEpisode(next.season.season, next.ep.episode, { startTime: 0 });
  });

  async function selectMovie(item, el, resume) {
    resume = resume || {};
    currentMovie = item;
    currentData = null;
    currentPlayerPage = item.url;
    currentSeasons = null;
    currentSeason = null;
    currentEpisode = null;
    pendingResume = 0;
    currentAudio = null;
    currentRootAudio = null;
    currentDubLabel = resume.dub || '';
    dubChoices = [];
    currentSections = [];
    hideSkipButton();
    seasonSelect.innerHTML = '';
    episodeSelect.innerHTML = '';
    epTitleEl.textContent = '';
    resetDubOptions();

    document.querySelectorAll('.mv-item').forEach((n) => n.classList.remove('active'));
    if (el) el.classList.add('active');
    libRender();

    closeFS();
    if (!downloading) setDlStatus('');
    teardownVideo();
    updateDownloadButton();
    videoBox.classList.add('hidden');
    placeholder.classList.remove('hidden');
    placeholder.innerHTML =
      '<div class="yv-placeholder-icon">&#127916;</div><p>Loading ' + escapeHtml(item.title) + '…</p>';

    titleEl.textContent = item.title || 'Movie';
    metaEl.textContent = [item.year, item.genre, item.quality].filter(Boolean).join(' · ');

    try {
      const res = await fetch('/api/movies?url=' + encodeURIComponent(item.url));
      const data = await res.json();
      if (!data.player) throw new Error(data.error || 'No player found for this movie');
      currentData = data;

      const media = await loadPlayerMedia(data.player);
      currentRootAudio = media.audio || null;
      if (media.seasons && media.seasons.length) {
        titleEl.textContent = data.title || item.title;
        if (data.poster) video.poster = '/api/img?u=' + encodeURIComponent(data.poster);
        currentPlayerPage = data.source || item.url;
        sourceLink.href = currentPlayerPage;
        sourceLink.style.display = 'inline-flex';
        videoBox.classList.remove('hidden');
        if (!isPhone()) {
          videoBox.style.width = '720px';
          videoBox.style.height = '405px';
        }
        const ep = setupEpisodes(media.seasons, {
          season: resume.season,
          episode: resume.episode
        });
        playEpisode(currentSeason, ep.episode, { startTime: resume.time || 0 });
        return;
      }

      if (!media.stream) throw new Error('No video stream found for this movie');

      titleEl.textContent = data.title || item.title;
      if (data.description) metaEl.textContent = data.description;

      currentPlayerPage = data.source || item.url;
      sourceLink.href = currentPlayerPage;
      sourceLink.style.display = 'inline-flex';

      video.poster = data.poster ? '/api/img?u=' + encodeURIComponent(data.poster) : '';

      videoBox.classList.remove('hidden');
      if (!isPhone()) {
        videoBox.style.width = '720px';
        videoBox.style.height = '405px';
      }

      placeholder.innerHTML =
        '<div class="yv-placeholder-icon">&#127916;</div><p>Buffering ' + escapeHtml(data.title || item.title) + '…</p>';

      currentAudio = media.audio || null;
      currentSections = media.sections || [];
      playStream(media.stream, resume.time || 0);
      syncLibrary(true);
    } catch (e) {
      showPlaybackError(e.message);
    }
  }

  /* ---------------- Resize (desktop) ---------------- */

  let isResizing = false;
  let startX = 0, startY = 0, startW = 0, startH = 0;

  function beginResize(clientX, clientY) {
    isResizing = true;
    container.classList.add('resizing');
    startX = clientX;
    startY = clientY;
    startW = videoBox.offsetWidth;
    startH = videoBox.offsetHeight;
  }

  function moveResize(clientX, clientY) {
    if (!isResizing) return;
    const w = Math.max(240, Math.min(1200, startW + (clientX - startX)));
    const h = Math.max(140, Math.min(720, startH + (clientY - startY)));
    videoBox.style.width = w + 'px';
    videoBox.style.height = h + 'px';
  }

  function endResize() {
    isResizing = false;
    container.classList.remove('resizing');
  }

  resizeHandle.addEventListener('mousedown', (e) => {
    if (fsOpen) return;
    e.preventDefault();
    beginResize(e.clientX, e.clientY);
  });
  document.addEventListener('mousemove', (e) => moveResize(e.clientX, e.clientY));
  document.addEventListener('mouseup', endResize);

  resizeHandle.addEventListener('touchstart', (e) => {
    if (fsOpen) return;
    e.preventDefault();
    const t = e.touches[0];
    beginResize(t.clientX, t.clientY);
  }, { passive: false });

  document.addEventListener('touchmove', (e) => {
    if (!isResizing) return;
    e.preventDefault();
    const t = e.touches[0];
    moveResize(t.clientX, t.clientY);
  }, { passive: false });
  document.addEventListener('touchend', endResize);

  /* ---------------- Flip-fullscreen ---------------- */

  const fsUI = document.createElement('div');
  fsUI.className = 'yv-fs-ui';
  fsUI.innerHTML =
    '<button type="button" class="yv-fs-btn" id="mv-fs-play" aria-label="Pause">&#10074;&#10074;</button>' +
    '<button type="button" class="yv-fs-btn yv-fs-close" id="mv-fs-close" aria-label="Exit fullscreen">&#10005;</button>';

  const fsHint = document.createElement('div');
  fsHint.className = 'yv-fs-hint';
  fsHint.textContent = 'Drag the white handle to move · tap ✕ to close';

  const dragHandle = document.createElement('div');
  dragHandle.className = 'yv-fs-drag';
  dragHandle.innerHTML = '<span>&#10495;</span>';

  document.body.appendChild(fsUI);
  document.body.appendChild(fsHint);
  videoBox.appendChild(dragHandle);

  const playBtn = fsUI.querySelector('#mv-fs-play');
  const closeBtn = fsUI.querySelector('#mv-fs-close');

  let fsOpen = false;
  let prevW = '';
  let prevH = '';

  function setPlayIcon() {
    const playing = !video.paused && !video.ended;
    playBtn.innerHTML = playing ? '&#10074;&#10074;' : '&#9654;';
    playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  video.addEventListener('play', setPlayIcon);
  video.addEventListener('pause', setPlayIcon);
  video.addEventListener('ended', setPlayIcon);

  playBtn.addEventListener('click', () => {
    if (video.paused || video.ended) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  });

  const isPortrait = () => window.innerHeight > window.innerWidth;

  function layoutFS() {
    if (!fsOpen) return;
    videoBox.classList.toggle('portrait', isPortrait());
  }

  function openFS() {
    if (!currentMovie || !currentStream) return;
    fsOpen = true;

    prevW = videoBox.style.width;
    prevH = videoBox.style.height;
    videoBox.style.width = '';
    videoBox.style.height = '';

    videoBox.classList.add('yv-fs');
    container.classList.add('fs-open');
    document.body.classList.add('yv-fs-lock');
    fsUI.classList.add('open');

    fsHint.classList.remove('open');
    void fsHint.offsetWidth;
    fsHint.classList.add('open');

    videoBox.style.setProperty('--fsx', '0px');
    videoBox.style.setProperty('--fsy', '0px');

    layoutFS();
    setPlayIcon();
  }

  function closeFS() {
    if (!fsOpen) return;
    fsOpen = false;
    videoBox.classList.remove('yv-fs', 'portrait');
    container.classList.remove('fs-open');
    document.body.classList.remove('yv-fs-lock');
    fsUI.classList.remove('open');
    fsHint.classList.remove('open');
    videoBox.style.removeProperty('--fsx');
    videoBox.style.removeProperty('--fsy');
    videoBox.style.width = prevW;
    videoBox.style.height = prevH;
  }

  fullscreenBtn.addEventListener('click', () => {
    if (fsOpen) { closeFS(); return; }

    if (isPhone()) { openFS(); return; }

    if (!document.fullscreenElement) {
      if (videoBox.requestFullscreen) {
        videoBox.requestFullscreen().catch(() => openFS());
      } else {
        openFS();
      }
    } else {
      document.exitFullscreen();
    }
  });

  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && !fsOpen && !isPhone()) {
      videoBox.style.width = '720px';
      videoBox.style.height = '405px';
    }
  });

  closeBtn.addEventListener('click', closeFS);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && fsOpen) closeFS();
  });

  window.addEventListener('resize', layoutFS);
  window.addEventListener('orientationchange', () => window.setTimeout(layoutFS, 200));

  /* ---------------- Drag ---------------- */

  let dragging = false;
  let dragId = null;
  let dragStartX = 0, dragStartY = 0, baseX = 0, baseY = 0;

  function currentOffset(name) {
    return parseFloat(videoBox.style.getPropertyValue(name)) || 0;
  }

  dragHandle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    dragging = true;
    dragId = e.pointerId;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    baseX = currentOffset('--fsx');
    baseY = currentOffset('--fsy');
    try { dragHandle.setPointerCapture(e.pointerId); } catch (err) {}
  });

  dragHandle.addEventListener('pointermove', (e) => {
    if (!dragging || e.pointerId !== dragId) return;
    e.preventDefault();
    videoBox.style.setProperty('--fsx', (baseX + e.clientX - dragStartX) + 'px');
    videoBox.style.setProperty('--fsy', (baseY + e.clientY - dragStartY) + 'px');
  });

  function endDrag(e) {
    if (!dragging) return;
    dragging = false;
    try { dragHandle.releasePointerCapture(e.pointerId); } catch (err) {}
    dragId = null;
  }

  dragHandle.addEventListener('pointerup', endDrag);
  dragHandle.addEventListener('pointercancel', endDrag);

  /* ---------------- Reset ---------------- */

  resetBtn.addEventListener('click', () => {
    closeFS();
    videoBox.style.width = isPhone() ? '' : '720px';
    videoBox.style.height = isPhone() ? '' : '405px';
  });

  /* ---------------- Movie library ---------------- */

  function libSetNote(msg) {
    if (libNote) libNote.textContent = msg || '';
  }

  function readStoredLibraryToken() {
    try {
      const t = (localStorage.getItem(LIB_TOKEN_KEY) || '').trim();
      return /^\d{6}$/.test(t) ? t : '';
    } catch (e) { return ''; }
  }

  function storeLibraryToken(token) {
    try {
      if (token) localStorage.setItem(LIB_TOKEN_KEY, token);
      else localStorage.removeItem(LIB_TOKEN_KEY);
    } catch (e) {}
  }

  async function libraryJson(url, opts) {
    const res = await fetch(url, opts);
    let data = {};
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) {
      const err = new Error(data.error || ('http-' + res.status));
      err.code = data.error || '';
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function librarySubText(it) {
    if (it.kind === 'series') {
      const wc = Object.keys(it.watchedEpisodes || {}).length;
      return 'Season ' + (it.season || '?') + ' · Episode ' + (it.episode || '?')
        + (wc ? ' · ' + wc + ' watched' : '')
        + (it.dub ? ' · ' + it.dub : '');
    }
    const dub = it.dub ? ' · ' + it.dub : '';
    if (it.watched) return 'Watched' + (it.year ? ' · ' + it.year : '') + dub;
    const pct = it.duration > 0 ? Math.min(100, Math.round((it.time / it.duration) * 100)) : 0;
    return (pct > 0 ? pct + '% watched' : 'Movie') + (it.year ? ' · ' + it.year : '') + dub;
  }

  function libRender() {
    const has = !!libraryToken;
    libCodeRow.classList.toggle('hidden', !has);
    if (has) libCodeEl.textContent = libraryToken;
    libCreateBtn.textContent = has ? 'New library' : 'Create library';
    if (!has) {
      libItemsEl.innerHTML = '';
      return;
    }
    const items = (library.items || []).slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    if (!items.length) {
      libItemsEl.innerHTML = '<div class="mv-lib-empty">Nothing saved yet. Start watching to add movies and episodes here.</div>';
      return;
    }
    libItemsEl.innerHTML = items.map((it) => {
      const posterSrc = it.poster ? '/api/img?u=' + encodeURIComponent(it.poster) : '';
      const poster = posterSrc
        ? '<img class="mv-lib-poster" loading="lazy" src="' + escapeHtml(posterSrc) + '" alt="" onerror="this.style.visibility=\'hidden\'">'
        : '<span class="mv-lib-poster">&#127916;</span>';
      const active = currentMovie && currentMovie.url === it.url ? ' active' : '';
      const key = encodeURIComponent(it.key);
      return '<div class="mv-lib-item' + active + '">' +
        '<button type="button" class="mv-lib-open" data-lib-open="' + key + '">' + poster +
          '<span class="mv-lib-info"><span class="mv-lib-name">' + escapeHtml(it.title || 'Untitled') + '</span>' +
          '<span class="mv-lib-sub">' + escapeHtml(librarySubText(it)) + '</span></span></button>' +
        '<button type="button" class="mv-lib-remove" data-lib-remove="' + key + '" aria-label="Remove from library" title="Remove from library">&times;</button></div>';
    }).join('');
  }

  function scheduleLibrarySave() {
    if (!libraryToken) return;
    clearTimeout(libSaveTimer);
    libSaveTimer = setTimeout(saveLibrary, 1000);
  }

  async function saveLibrary() {
    if (!libraryToken) return;
    if (libSaving) { libDirty = true; return; }
    libSaving = true;
    libDirty = false;
    const token = libraryToken;
    try {
      await libraryJson('/api/library', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, library: { items: library.items } }),
        keepalive: true
      });
    } catch (e) {
      if (e.status === 404) libSetNote('That library code no longer exists.');
      else libSetNote('Could not save the library right now.');
    } finally {
      libSaving = false;
      if (libDirty) { libDirty = false; saveLibrary(); }
    }
  }

  function syncLibrary(render) {
    if (!libraryToken || !currentMovie || !currentData) return;
    const key = currentMovie.url || currentData.source || '';
    if (!key) return;
    const isSeries = !!(currentSeasons && currentSeasons.length && currentEpisode);
    const rawTime = Number(video.currentTime) || 0;
    const t = (rawTime === 0 && pendingResume > 1) ? pendingResume : rawTime;
    const d = Number.isFinite(video.duration) && video.duration > 0
      ? video.duration
      : (currentEpisode && currentEpisode.duration ? currentEpisode.duration : 0);
    const idx = library.items.findIndex((x) => x.key === key);
    const existing = idx >= 0 ? library.items[idx] : null;
    const watchedEpisodes = Object.assign({}, (existing && existing.watchedEpisodes) || {});
    if (isSeries) {
      const epKey = String(currentSeason) + ':' + String(currentEpisode.episode);
      if (video.ended || (d > 0 && t >= d * 0.9)) watchedEpisodes[epKey] = true;
    }
    const entry = {
      key,
      url: key,
      title: currentData.title || currentMovie.title || (existing && existing.title) || '',
      poster: currentData.poster || currentMovie.poster || (existing && existing.poster) || '',
      year: currentMovie.year || (existing && existing.year) || '',
      genre: currentMovie.genre || (existing && existing.genre) || '',
      quality: currentMovie.quality || (existing && existing.quality) || '',
      kind: isSeries ? 'series' : 'movie',
      season: isSeries ? currentSeason : '',
      episode: isSeries ? String(currentEpisode.episode) : '',
      episodeTitle: isSeries ? (currentEpisode.title || '') : (currentData.title || currentMovie.title || ''),
      time: t,
      duration: d,
      watched: isSeries
        ? Object.keys(watchedEpisodes).length > 0
        : (video.ended || (d > 0 && t >= d * 0.9)),
      watchedEpisodes,
      dub: currentDubLabel || '',
      updatedAt: Date.now()
    };
    if (idx >= 0) library.items.splice(idx, 1);
    library.items.unshift(entry);
    if (library.items.length > 200) library.items.length = 200;
    library.items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    if (render) libRender();
    scheduleLibrarySave();
  }

  async function createLibrary() {
    if (libraryToken && !window.confirm('Create a new library? This browser will switch to the new 6-digit code.')) return;
    libCreateBtn.disabled = true;
    libSetNote('Creating library…');
    try {
      const data = await libraryJson('/api/library', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      });
      if (!data.token || !/^\d{6}$/.test(data.token)) throw new Error('bad-token');
      libraryToken = data.token;
      storeLibraryToken(libraryToken);
      library = data.library || { items: [] };
      libSetNote('Library created — use this code on any device.');
      libRender();
      if (currentMovie && currentData) syncLibrary(true);
    } catch (e) {
      libSetNote('Could not create a library. Try again.');
    } finally {
      libCreateBtn.disabled = false;
    }
  }

  async function loadLibrary(code, quiet) {
    code = String(code || '').trim();
    if (!/^\d{6}$/.test(code)) {
      libSetNote('Enter a 6-digit library code.');
      return false;
    }
    libLoadBtn.disabled = true;
    if (!quiet) libSetNote('Loading library…');
    try {
      const data = await libraryJson('/api/library?token=' + encodeURIComponent(code), { cache: 'no-store' });
      libraryToken = code;
      storeLibraryToken(code);
      library = data.library || { items: [] };
      libLoadInput.value = '';
      libSetNote(quiet ? '' : 'Library loaded.');
      libRender();
      if (currentMovie && currentData) syncLibrary(true);
      return true;
    } catch (e) {
      if (e.status === 404) {
        if (quiet) {
          libraryToken = '';
          storeLibraryToken('');
          library = { items: [] };
          libRender();
          libSetNote('Saved library code was not found — create a new library.');
        } else {
          libSetNote('No library found for that code.');
        }
      } else {
        libSetNote('Could not load the library right now.');
      }
      return false;
    } finally {
      libLoadBtn.disabled = false;
    }
  }

  function removeLibraryItem(key) {
    const it = library.items.find((x) => x.key === key);
    if (!it) return;
    if (!window.confirm('Remove "' + (it.title || 'this title') + '" from your library?')) return;
    library.items = library.items.filter((x) => x.key !== key);
    libRender();
    scheduleLibrarySave();
  }

  function openLibraryItem(key) {
    const it = library.items.find((x) => x.key === key);
    if (!it) return;
    const item = {
      url: it.url || it.key,
      title: it.title || 'Movie',
      poster: it.poster || '',
      year: it.year || '',
      genre: it.genre || '',
      quality: it.quality || ''
    };
    selectMovie(item, null, {
      season: it.kind === 'series' ? it.season : null,
      episode: it.kind === 'series' ? it.episode : null,
      time: Number(it.time) || 0,
      dub: it.dub || ''
    });
    if (isPhone()) container.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  libCreateBtn.addEventListener('click', createLibrary);
  libLoadBtn.addEventListener('click', () => loadLibrary(libLoadInput.value));
  libLoadInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') loadLibrary(libLoadInput.value);
  });
  libCopyBtn.addEventListener('click', async () => {
    if (!libraryToken) return;
    try {
      await navigator.clipboard.writeText(libraryToken);
      libSetNote('Code copied.');
    } catch (e) {
      libSetNote('Could not copy — select the code manually.');
    }
  });
  libItemsEl.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-lib-remove]');
    if (rm) {
      removeLibraryItem(decodeURIComponent(rm.getAttribute('data-lib-remove')));
      return;
    }
    const open = e.target.closest('[data-lib-open]');
    if (open) openLibraryItem(decodeURIComponent(open.getAttribute('data-lib-open')));
  });

  video.addEventListener('timeupdate', () => {
    const now = Date.now();
    if (now - lastProgressSync < 5000) return;
    lastProgressSync = now;
    syncLibrary(false);
  });
  video.addEventListener('timeupdate', updateSkipButton);
  video.addEventListener('seeked', updateSkipButton);
  video.addEventListener('loadedmetadata', updateSkipButton);
  video.addEventListener('loadeddata', updateSkipButton);
  video.addEventListener('play', updateSkipButton);
  video.addEventListener('pause', () => {
    if (currentStream) syncLibrary(true);
  });
  video.addEventListener('ended', () => {
    hideSkipButton();
    syncLibrary(true);
  });
  video.addEventListener('emptied', hideSkipButton);
  window.addEventListener('pagehide', () => {
    if (!libraryToken || !currentMovie || !currentData) return;
    syncLibrary(false);
    clearTimeout(libSaveTimer);
    saveLibrary();
  });

  /* ---------------- Episode download (HLS -> MP4 in the browser) ---------------- */

  function setDlStatus(text, isErr) {
    if (!dlStatusEl) return;
    dlStatusEl.textContent = text || '';
    dlStatusEl.classList.toggle('err', !!isErr);
  }

  function updateDownloadButton() {
    if (!downloadBtn) return;
    if (downloading) {
      downloadBtn.disabled = true;
      return;
    }
    const hasEpisode = !!(currentEpisode && currentEpisode.hls);
    const hasStream = !!(currentStream && /\.m3u8(\?|$)/i.test(currentStream));
    downloadBtn.disabled = !(hasEpisode || hasStream);
  }

  function loadScriptOnce(src, readyCheck) {
    if (readyCheck && readyCheck()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const existing = document.querySelector('script[data-src="' + src + '"]');
      if (existing) {
        if (existing.dataset.loaded) { resolve(); return; }
        existing.addEventListener('load', () => resolve());
        existing.addEventListener('error', () => reject(new Error('Could not load ' + src)));
        return;
      }
      const s = document.createElement('script');
      s.src = src;
      s.dataset.src = src;
      s.onload = () => { s.dataset.loaded = '1'; resolve(); };
      s.onerror = () => reject(new Error('Could not load ' + src));
      document.head.appendChild(s);
    });
  }

  function getFfmpeg() {
    if (ffmpegInstance) return Promise.resolve(ffmpegInstance);
    if (!ffmpegLoading) {
      ffmpegLoading = (async () => {
        await loadScriptOnce('/js/ffmpeg/ffmpeg.js', () => window.FFmpegWASM && window.FFmpegWASM.FFmpeg);
        await loadScriptOnce('/js/ffmpeg/util.js', () => window.FFmpegUtil && window.FFmpegUtil.toBlobURL);
        const { FFmpeg } = window.FFmpegWASM;
        const { toBlobURL } = window.FFmpegUtil;
        const ff = new FFmpeg();
        ff.on('progress', ({ progress }) => {
          if (!downloading) return;
          const p = Math.max(0, Math.min(1, Number(progress) || 0));
          if (p > 0.01) setDlStatus('Building MP4\u2026 ' + Math.round(p * 100) + '%');
        });
        const coreBase = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/umd/';
        await ff.load({
          coreURL: await toBlobURL(coreBase + 'ffmpeg-core.js', 'text/javascript'),
          wasmURL: await toBlobURL(coreBase + 'ffmpeg-core.wasm', 'application/wasm')
        });
        ffmpegInstance = ff;
        return ff;
      })().catch((err) => {
        ffmpegLoading = null;
        ffmpegInstance = null;
        throw err;
      });
    }
    return ffmpegLoading;
  }

  async function fetchText(url) {
    const r = await fetch(url, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.text();
  }

  function isXbcHost(url) {
    try { return new URL(url).hostname.toLowerCase() === 'x-bc.interkh.com'; } catch (e) { return false; }
  }

  /* interkh serves intermittent Lift-app ad reels from some CDN edges (while the
     separate audio track keeps playing the episode). The x-bc failover edge has
     stayed clean, so pin DASH/HLS manifests to the x-bc BaseURL / variants. */
  async function makeCleanDashUrl(url) {
    try {
      const r = await fetch(url, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!r.ok) return url;
      let text = await r.text();
      const bases = [];
      const re = /<BaseURL>([^<]+)<\/BaseURL>/g;
      let m;
      while ((m = re.exec(text))) bases.push(m[1].trim());
      if (!bases.length) return url;
      const clean = bases.find((b) => isXbcHost(b));
      if (!clean) return url;
      text = text.replace(/\s*<BaseURL>[^<]+<\/BaseURL>/g, '');
      text = text.replace(/(<MPD\b[^>]*>)/i, '$1\n  <BaseURL>' + clean + '</BaseURL>');
      return URL.createObjectURL(new Blob([text], { type: 'application/dash+xml' }));
    } catch (e) {
      return url;
    }
  }

  async function makeCleanHlsUrl(url) {
    try {
      const r = await fetch(url, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!r.ok) return url;
      const text = await r.text();
      if (!/#EXT-X-STREAM-INF/.test(text)) return url;
      const parsed = parseMasterPlaylist(text, url);
      const cleanVariants = parsed.variants.filter((v) => isXbcHost(v.url));
      if (!cleanVariants.length) return url;
      const groups = new Set(cleanVariants.map((v) => v.attrs.AUDIO).filter(Boolean));
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const out = ['#EXTM3U', '#EXT-X-VERSION:3'];
      for (const line of lines) {
        if (line.startsWith('#EXT-X-MEDIA:') && /TYPE=AUDIO/.test(line)) {
          const a = parseAttrList(line.slice(line.indexOf(':') + 1));
          if (a.URI && !isXbcHost(new URL(a.URI, url).href)) continue;
          if (groups.size && !groups.has(a['GROUP-ID'] || '')) continue;
          out.push(line);
        }
      }
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
        let j = i + 1;
        while (j < lines.length && lines[j].startsWith('#')) j++;
        if (j >= lines.length) continue;
        const uri = new URL(lines[j], url).href;
        if (!isXbcHost(uri)) continue;
        out.push(lines[i]);
        out.push(uri);
      }
      if (out.length <= 2) return url;
      return URL.createObjectURL(new Blob([out.join('\n') + '\n'], { type: 'application/vnd.apple.mpegurl' }));
    } catch (e) {
      return url;
    }
  }

  function parseAttrList(str) {
    const out = {};
    const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
    let m;
    while ((m = re.exec(str))) out[m[1]] = m[2].replace(/^"|"$/g, '');
    return out;
  }

  function parseMasterPlaylist(text, baseUrl) {
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    const variants = [];
    const audios = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('#EXT-X-MEDIA:') && /TYPE=AUDIO/.test(line)) {
        const a = parseAttrList(line.slice(line.indexOf(':') + 1));
        if (a.URI) audios.push({ group: a['GROUP-ID'] || '', name: a.NAME || '', url: new URL(a.URI, baseUrl).href });
      } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
        const a = parseAttrList(line.slice(line.indexOf(':') + 1));
        let j = i + 1;
        while (j < lines.length && (!lines[j] || lines[j].startsWith('#'))) j++;
        if (j < lines.length) variants.push({ attrs: a, url: new URL(lines[j], baseUrl).href });
      }
    }
    return { variants, audios };
  }

  function parseMediaSegments(text, baseUrl) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const segs = [];
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith('#EXTINF')) continue;
      const next = lines[i + 1];
      if (next && !next.startsWith('#')) segs.push(new URL(next, baseUrl).href);
    }
    return segs;
  }

  function pickVariant(pool, targetH) {
    let best = null;
    let bestScore = Infinity;
    const hOf = (v) => {
      const m = /x(\d+)/.exec(v.attrs.RESOLUTION || '');
      return m ? Number(m[1]) : 0;
    };
    for (const v of pool) {
      const h = hOf(v);
      let score;
      if (!h) score = 5000;
      else if (h <= targetH) score = targetH - h + 1;
      else score = 10000 + (h - targetH);
      if (score < bestScore) { best = v; bestScore = score; }
    }
    return best;
  }

  async function fetchSegment(url) {
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch(url, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
        if (!r.ok) throw new Error('Segment HTTP ' + r.status);
        return new Uint8Array(await r.arrayBuffer());
      } catch (err) {
        lastErr = err;
        await new Promise((res) => setTimeout(res, 250));
      }
    }
    throw lastErr || new Error('Segment download failed');
  }

  async function fetchSegments(urls, onProgress) {
    const out = new Array(urls.length);
    let next = 0;
    let done = 0;
    async function worker() {
      while (true) {
        const i = next++;
        if (i >= urls.length) return;
        out[i] = await fetchSegment(urls[i]);
        done++;
        if (onProgress) onProgress(done, urls.length);
      }
    }
    const count = Math.min(4, urls.length);
    await Promise.all(Array.from({ length: count }, worker));
    return out;
  }

  function concatBytes(parts) {
    let total = 0;
    for (let i = 0; i < parts.length; i++) total += parts[i].length;
    const out = new Uint8Array(total);
    let off = 0;
    for (let i = 0; i < parts.length; i++) {
      out.set(parts[i], off);
      off += parts[i].length;
    }
    return out;
  }

  function downloadFileName() {
    const rawTitle = (currentData && currentData.title) || (currentMovie && currentMovie.title) || 'purrguy-video';
    let name = String(rawTitle);
    if (currentEpisode) {
      name += ' - S' + String(currentSeason || '').padStart(2, '0') + 'E' + String(currentEpisode.episode || '').padStart(2, '0');
    }
    name = name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'purrguy-video';
    return name + '.mp4';
  }

  async function startDownload() {
    if (downloading) return;
    const masterUrl = (currentEpisode && currentEpisode.hls) || (currentStream && /\.m3u8(\?|$)/i.test(currentStream) ? currentStream : '');
    if (!masterUrl) { setDlStatus('Nothing to download yet.', true); return; }

    downloading = true;
    updateDownloadButton();
    if (dlQualitySel) dlQualitySel.disabled = true;
    setDlStatus('Fetching playlist\u2026');
    let ffmpeg = null;
    try { await swReady; } catch (e) {}

    try {
      const targetH = dlQualitySel ? (parseInt(dlQualitySel.value, 10) || 720) : 720;
      const masterText = await fetchText(masterUrl);
      const master = parseMasterPlaylist(masterText, masterUrl);
      let videoUrl = masterUrl;
      let audioUrl = '';

      if (master.variants.length) {
        const xbc = master.variants.filter((v) => isXbcHost(v.url));
        let pool;
        if (xbc.length) {
          pool = xbc;
        } else {
          const audio0 = master.variants.filter((v) => v.attrs.AUDIO === 'audio0');
          pool = audio0.length ? audio0 : master.variants;
        }
        const variant = pickVariant(pool, targetH) || pool[0] || master.variants[0];
        videoUrl = variant.url;
        const group = variant.attrs.AUDIO || '';
        if (group && master.audios.length) {
          let groupAudios = master.audios.filter((a) => a.group === group);
          if (xbc.length) groupAudios = groupAudios.filter((a) => isXbcHost(a.url));
          if (groupAudios.length) {
            const names = currentAudio && Array.isArray(currentAudio.names) ? currentAudio.names : [];
            let idx = 0;
            if (currentDubLabel) {
              const k = names.findIndex((n) => String(n).toLowerCase() === String(currentDubLabel).toLowerCase());
              if (k >= 0) idx = k;
            }
            const wanted = groupAudios.find((a) => {
              const m = String(a.name).match(/(\d+)$/);
              return m && Number(m[1]) === idx;
            });
            audioUrl = (wanted || groupAudios[0]).url;
          }
        }
      }

      const videoPlaylist = videoUrl === masterUrl ? masterText : await fetchText(videoUrl);
      const videoSegs = parseMediaSegments(videoPlaylist, videoUrl);
      if (!videoSegs.length) throw new Error('No video segments found');
      let audioSegs = [];
      if (audioUrl) {
        const audioPlaylist = await fetchText(audioUrl);
        audioSegs = parseMediaSegments(audioPlaylist, audioUrl);
      }

      const total = videoSegs.length + audioSegs.length;
      let vDone = 0;
      let aDone = 0;
      const reportProgress = () => {
        const done = vDone + aDone;
        const pct = total ? Math.round((done * 100) / total) : 0;
        setDlStatus('Downloading ' + targetH + 'p ' + pct + '% (' + done + '/' + total + ')');
      };
      reportProgress();
      const [vParts, aParts] = await Promise.all([
        fetchSegments(videoSegs, (d) => { vDone = d; reportProgress(); }),
        audioSegs.length ? fetchSegments(audioSegs, (d) => { aDone = d; reportProgress(); }) : Promise.resolve([])
      ]);

      setDlStatus('Loading MP4 builder\u2026');
      ffmpeg = await getFfmpeg();
      setDlStatus('Building MP4\u2026');

      const hasAudio = audioSegs.length > 0;
      let vBytes = concatBytes(vParts);
      vParts.length = 0;
      await ffmpeg.writeFile('v.ts', vBytes);
      vBytes = null;
      if (hasAudio) {
        let aBytes = concatBytes(aParts);
        aParts.length = 0;
        await ffmpeg.writeFile('a.ts', aBytes);
        aBytes = null;
      }

      const args = hasAudio
        ? ['-i', 'v.ts', '-i', 'a.ts', '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-bsf:a', 'aac_adtstoasc', 'out.mp4']
        : ['-i', 'v.ts', '-map', '0:v:0', '-map', '0:a?', '-c', 'copy', '-bsf:a', 'aac_adtstoasc', 'out.mp4'];
      await ffmpeg.exec(args);
      const out = await ffmpeg.readFile('out.mp4');
      const blob = new Blob([out], { type: 'video/mp4' });
      const name = downloadFileName();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      setDlStatus('Saved ' + name + ' (' + (blob.size / (1024 * 1024)).toFixed(0) + ' MB)');

      try { await ffmpeg.deleteFile('v.ts'); } catch (e) {}
      if (hasAudio) { try { await ffmpeg.deleteFile('a.ts'); } catch (e) {} }
      try { await ffmpeg.deleteFile('out.mp4'); } catch (e) {}
      const doneFfmpeg = ffmpeg;
      ffmpeg = null;
      ffmpegInstance = null;
      ffmpegLoading = null;
      try { doneFfmpeg.terminate(); } catch (e) {}
    } catch (err) {
      setDlStatus((err && err.message ? err.message : 'Download failed') + ' \u2014 try 360p or again.', true);
      if (ffmpeg) { try { ffmpeg.terminate(); } catch (e) {} }
      ffmpegInstance = null;
      ffmpegLoading = null;
    } finally {
      downloading = false;
      if (dlQualitySel) dlQualitySel.disabled = false;
      updateDownloadButton();
    }
  }

  if (downloadBtn) downloadBtn.addEventListener('click', startDownload);

  /* ---------------- Init ---------------- */

  searchBtn.addEventListener('click', doSearch);
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doSearch();
  });

  libraryToken = readStoredLibraryToken();
  libRender();
  if (libraryToken) loadLibrary(libraryToken, true);

  setPlayIcon();
  updateDownloadButton();
  searchInput.value = 'Matrix';
  doSearch();
})();
