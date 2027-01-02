'use strict';

// Persist metadata only. Playback URLs and server tokens expire across restarts.
const SessionState = (() => {
  const key = 'soundtrack-session-v1';
  const text = value => typeof value === 'string' ? value.slice(0, 500) : '';
  function normalize(value) {
    const data = value?.version === 1 ? value : {};
    const items = (Array.isArray(data.items) ? data.items : []).slice(0, 200).map(item => {
      item = item && typeof item === 'object' ? item : {};
      const entry = Object.fromEntries(['song_name', 'singers', 'album', 'ext', 'source_id', 'identity',
        'relative', 'restore_key'].map(k => [k, text(item[k])]).concat([['local', item.local === true]]));
      if (albumContentId(entry) && typeof item.resolved_identity === 'string' && /^[a-f0-9]{64}$/.test(item.resolved_identity)) {
        entry.resolved_identity = item.resolved_identity;
      }
      return entry;
    });
    const validIndex = i => Number.isInteger(i) && i >= 0 && i < items.length;
    const order = [...new Set((Array.isArray(data.order) ? data.order : []).filter(validIndex))];
    items.forEach((_, i) => { if (!order.includes(i)) order.push(i); });
    return {
      version: 1, items, order,
      current: validIndex(data.current) ? data.current : null,
      position: Number.isFinite(data.position) && data.position > 0 ? Math.min(data.position, 604800) : 0,
      shuffle: data.shuffle === true,
      repeat: ['off', 'all', 'one'].includes(data.repeat) ? data.repeat : 'off',
      history: [...new Set((Array.isArray(data.history) ? data.history : [])
        .filter(v => typeof v === 'string').map(v => v.trim().slice(0, 200)).filter(Boolean))].slice(0, 10),
      sources: [...new Set((Array.isArray(data.sources) ? data.sources : [])
        .filter(v => typeof v === 'string' && /^[A-Za-z0-9]+$/.test(v)))].slice(0, 20)
    };
  }
  function read() {
    try { return normalize(JSON.parse(localStorage.getItem(key))); }
    catch { return normalize(null); }
  }
  function write(data) {
    try { localStorage.setItem(key, JSON.stringify(normalize(data))); return true; }
    catch { return false; }
  }
  function sourceSelection(saved, available) {
    const valid = available.filter(s => saved.includes(s.id)).map(s => s.id);
    return valid.length ? valid : available.filter(s => s.default).map(s => s.id).concat(
      available.some(s => s.default) ? [] : available.slice(0, 1).map(s => s.id));
  }
  // A catalogue entry identifies a recording within a release, before a format is chosen.
  function albumContentId(track) {
    if (track?.source_id !== 'MiguMusicClient' || track.local || typeof track.identity !== 'string') return '';
    return /^album:(?:2003|5):[1-9]\d{0,21}:([1-9]\d{0,21})$/.exec(track.identity)?.[1] || '';
  }
  function resolveRemote(track, signal) {
    return new Promise((resolve, reject) => {
      if (!track.identity || !track.source_id) { reject(Error('缺少可靠曲目身份，请重新查找')); return; }
      if (signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
      const recording = albumContentId(track);
      const es = new EventSource(`/api/search?${new URLSearchParams({
        q: `${track.song_name} ${track.singers}`.trim(), sources: track.source_id
      })}`);
      let finished = false, previewOnly = false;
      const finish = (error, value) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer); es.close(); signal.removeEventListener('abort', abort);
        error ? reject(error) : resolve(value);
      };
      const abort = () => finish(new DOMException('Aborted', 'AbortError'));
      const timer = setTimeout(() => finish(Error('连接超时，请重试或重新查找')), 45000);
      signal.addEventListener('abort', abort, { once: true });
      es.addEventListener('result', event => {
        try {
          const result = JSON.parse(event.data);
          if (result.source_id !== track.source_id) return;
          if (recording) {
            if (result.content_id !== recording || !result.token || !result.identity) return;
            if (result.preview) previewOnly = true;
            else finish(null, result);
          } else if (result.identity === track.identity) finish(null, result);
        } catch { finish(Error('曲目信息无效，请重新查找')); }
      });
      es.addEventListener('source_done', event => {
        if (!recording) return;
        try {
          const data = JSON.parse(event.data);
          if (data.timed_out) finish(Error('音乐来源响应超时，请重试'));
          else if (data.error_count) finish(Error('音乐来源查询失败，请重试'));
        } catch { finish(Error('音乐来源响应无效，请重试')); }
      });
      es.addEventListener('done', () => {
        if (previewOnly) finish(Error('仅找到试听片段，已跳过'));
        else finish(Error(recording ? '未找到该录音的可用版本' : '未找到相同版本，请重新查找'));
      });
      es.addEventListener('source_error', () => finish(Error('音乐来源暂不可用，请重试')));
      es.onerror = () => finish(Error('连接失败，请重试'));
    });
  }
  // The library is newest first. Keep the first copy of each format, preferring
  // the original format over a conversion of the same source recording.
  function localLookup(items) {
    const files = new Map(), versions = new Map(), recordings = new Map();
    const versionKey = t => JSON.stringify([t.source_id, t.identity]);
    for (const file of items) {
      if (!file.local || !file.relative || !file.restore_key || !file.stream_url || !file.file_size_bytes) continue;
      files.set(file.relative, file);
      if (!file.source_id || !file.identity) continue;
      if (file.source_id === 'MiguMusicClient' && file.content_id && !recordings.has(file.content_id)) {
        recordings.set(file.content_id, file);
      }
      const key = versionKey(file);
      if (!versions.has(key)) versions.set(key, new Map());
      const formats = versions.get(key);
      if (!formats.has(file.ext)) formats.set(file.ext, file);
    }
    return track => {
      if (track.local) {
        const file = files.get(track.relative);
        return file && file.restore_key === track.restore_key ? file : null;
      }
      if (!track.source_id || !track.identity) return null;
      const recording = albumContentId(track);
      // Legacy sidecars lack a recording ID. Reuse the exact format identity
      // verified on an earlier play, without relaxing normal song matching.
      const formats = versions.get(recording ? JSON.stringify([track.source_id, track.resolved_identity]) : versionKey(track));
      const file = formats?.get(track.ext) || formats?.values().next().value;
      if (!recording) return file || null;
      if (file && (!file.content_id || file.content_id === recording)) return file;
      return recordings.get(recording) || null;
    };
  }
  return { normalize, read, write, sourceSelection, albumContentId, resolveRemote, localLookup };
})();
