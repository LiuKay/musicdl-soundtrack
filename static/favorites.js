'use strict';

// Only durable identity and display metadata belong in a favorite.
const FavoritesState = (() => {
  const storageKey = 'soundtrack-favorites-v1';
  const validText = value => typeof value === 'string' && value.length > 0 && value.length <= 500;
  function key(item) {
    if (!item || typeof item !== 'object') return '';
    if (item.local === true) return validText(item.relative) && validText(item.restore_key)
      ? JSON.stringify(['local', item.relative, item.restore_key]) : '';
    return validText(item.identity) && validText(item.source_id) && /^[A-Za-z0-9]+$/.test(item.source_id)
      ? JSON.stringify(['remote', item.source_id, item.identity]) : '';
  }
  function metadata(item) {
    if (!key(item) || !validText(item.song_name)) return null;
    const fields = item.local === true ? ['relative', 'restore_key'] : ['source_id', 'identity'];
    return Object.fromEntries(['song_name', 'singers', 'album', 'ext', ...fields]
      .map(field => [field, typeof item[field] === 'string' ? item[field].slice(0, 500) : ''])
      .concat([['local', item.local === true]]));
  }
  function read() {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw === null) return { items: [], error: '' };
      const value = JSON.parse(raw);
      if (value?.version !== 1 || !Array.isArray(value.items)) throw Error();
      const items = value.items.map(metadata);
      if (items.some(item => !item) || new Set(items.map(key)).size !== items.length) throw Error();
      return { items, error: '' };
    } catch {
      return { items: [], error: '无法读取收藏，原记录未改动。请检查浏览器存储权限或备份后恢复收藏数据。' };
    }
  }
  function save(items, previous, counts) {
    try {
      localStorage.setItem(storageKey, JSON.stringify({ version: 1, items }));
      return { items, error: '', ...counts };
    } catch {
      return { ...previous, error: '收藏未保存，原记录未改动。请检查浏览器存储权限或可用空间。', added: 0, removed: 0 };
    }
  }
  function add(candidates) {
    const previous = read();
    if (previous.error) return previous;
    const items = [...previous.items], keys = new Set(items.map(key));
    let added = 0, skipped = 0;
    for (const candidate of candidates) {
      const item = metadata(candidate);
      if (!item) { skipped++; continue; }
      if (keys.has(key(item))) continue;
      items.unshift(item); keys.add(key(item)); added++;
    }
    return added ? save(items, previous, { added, skipped }) : { ...previous, added, skipped };
  }
  function remove(item) {
    const previous = read();
    if (previous.error) return previous;
    const items = previous.items.filter(saved => key(saved) !== key(item));
    return items.length === previous.items.length ? { ...previous, removed: 0 }
      : save(items, previous, { removed: 1 });
  }
  function relink(changes) {
    const state = read();
    if (state.error) return state.error;
    const items = state.items.map(t => changes.get(key(t)) || t);
    const unique = [...new Map(items.map(t => [key(t), t])).values()];
    return items.some((t, i) => t !== state.items[i]) ? save(unique, state, {}).error : '';
  }
  return { storageKey, metadata, key, read, add, remove, relink };
})();

// Album bookmarks keep release metadata only. Refresh the catalogue on open.
const AlbumFavorites = (() => {
  const storageKey = 'soundtrack-albums-v1';
  const key = album => `${album.kind}:${album.id}`;
  function metadata(album) {
    if (album?.source !== 'migu' || !['2003', '5'].includes(album.kind)
        || typeof album.id !== 'string' || !/^[1-9]\d{0,21}$/.test(album.id)
        || typeof album.title !== 'string' || !album.title.trim()) return null;
    const text = value => typeof value === 'string' ? value.slice(0, 256) : '';
    const cover = text(album.cover);
    return { source: 'migu', kind: album.kind, id: album.id, title: text(album.title),
      artist: text(album.artist), date: text(album.date),
      cover: /^\/api\/albums\/migu\/cover\/[\w/-]+(?:\.\w+)?$/.test(cover) ? cover : '' };
  }
  function read() {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw === null) return { items: [] };
      const data = JSON.parse(raw);
      if (data?.version !== 1 || !Array.isArray(data.items)) throw Error();
      const items = data.items.map(metadata);
      if (items.some(item => !item)) throw Error();
      return { items };
    } catch { return { items: [], error: '专辑收藏无法读取，原记录未改动。' }; }
  }
  function change(candidates, remove = false) {
    const state = read();
    if (state.error) return state;
    const items = new Map(state.items.map(a => [key(a), a]));
    const additions = [];
    for (const value of candidates) {
      const album = metadata(value);
      if (!album) return { error: '专辑信息不完整。' };
      if (remove) items.delete(key(album));
      else if (!items.has(key(album))) {
        items.set(key(album), album);
        additions.push(album);
      }
    }
    if (items.size === state.items.length) return { added: 0 };
    const saved = [...additions, ...state.items.filter(a => items.has(key(a)))];
    try {
      localStorage.setItem(storageKey, JSON.stringify({ version: 1, items: saved }));
      return { added: additions.length };
    } catch { return { error: '专辑未保存，请检查存储权限或可用空间。' }; }
  }
  return { storageKey, key, metadata, read, change };
})();

// Keep the original favorites key independent. Named playlists share one track
// table so a recording can belong to many lists without duplicating metadata.
const PlaylistState = (() => {
  const storageKey = 'soundtrack-playlists-v1';
  const { key, metadata } = FavoritesState;
  const validName = name => typeof name === 'string' && name.trim() === name
    && name.length > 0 && name.length <= 100 && !['我的收藏', '全部歌单'].includes(name);
  function newId() {
    if (typeof crypto !== 'undefined') {
      if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
      if (typeof crypto.getRandomValues === 'function') {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      }
    }
    return `pl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
  function read() {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw === null) return { lists: [], error: '' };
      const data = JSON.parse(raw);
      if (data.version !== 1 || !Array.isArray(data.lists) || !Array.isArray(data.tracks)) throw Error();
      const tracks = data.tracks.map(metadata);
      if (tracks.some(item => !item) || new Set(tracks.map(key)).size !== tracks.length) throw Error();
      const ids = new Set(), names = new Set(), used = new Set();
      const lists = data.lists.map(({ id, name, items }) => {
        if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(id) || ids.has(id)
          || !validName(name) || names.has(name) || !Array.isArray(items)
          || new Set(items).size !== items.length) throw Error();
        ids.add(id); names.add(name);
        return { id, name, items: items.map(index => {
          if (!Number.isInteger(index) || !tracks[index]) throw Error();
          used.add(index);
          return tracks[index];
        }) };
      });
      if (used.size !== tracks.length) throw Error();
      return { lists, error: '' };
    } catch {
      return { lists: [], error: '无法读取歌单，原记录未改动。请检查存储权限或恢复备份。' };
    }
  }
  function save(lists) {
    const tracks = [], indexes = new Map();
    const encoded = lists.map(({ id, name, items }) => ({
      id, name, items: items.map(item => {
        const identity = key(item);
        if (!indexes.has(identity)) {
          indexes.set(identity, tracks.length);
          tracks.push(item);
        }
        return indexes.get(identity);
      })
    }));
    localStorage.setItem(storageKey, JSON.stringify({ version: 1, tracks, lists: encoded }));
  }
  // Read the latest snapshot on each change. A single write also commits the
  // updated track table, including removal of the last reference to a song.
  function change(action, id, name = '', candidates = []) {
    const state = read();
    if (state.error) return state;
    let list = action === 'create' ? null : state.lists.find(entry => entry.id === id);
    if (action !== 'create' && !list) return { error: '歌单已不存在，请重新选择。' };
    if (action === 'create' || action === 'rename') {
      name = name.trim();
      if (!validName(name)) return { error: '请填写 1 到 100 个字符的歌单名，避开默认列表名称。' };
      if (state.lists.some(entry => entry !== list && entry.name === name)) return { error: '此歌单名已存在。' };
    }
    let added = 0, skipped = 0;
    if (action === 'create') {
      let generatedId;
      try { generatedId = newId(); } catch { return { error: '无法生成歌单标识，请重试。' }; }
      list = { id: generatedId, name, items: [] };
      state.lists.push(list);
    }
    if (action === 'create' || action === 'add') {
      const keys = new Set(list.items.map(key));
      for (const candidate of candidates) {
        const item = metadata(candidate);
        if (!item) { skipped++; continue; }
        if (keys.has(key(item))) continue;
        list.items.push(item);
        keys.add(key(item));
        added++;
      }
      if (candidates.length && skipped === candidates.length) return { error: '曲目缺少可靠身份，无法添加。' };
    } else if (action === 'rename') {
      list.name = name;
    } else if (action === 'delete') {
      state.lists = state.lists.filter(entry => entry !== list);
    } else if (action === 'remove') {
      list.items = list.items.filter(item => key(item) !== key(candidates[0]));
    } else if (action === 'move') {
      const [target, delta] = candidates;
      const index = list.items.findIndex(item => key(item) === key(target));
      const next = index + (delta === -1 ? -1 : delta === 1 ? 1 : 0);
      if (index < 0 || next < 0 || next >= list.items.length || next === index) return { ...state, id: list.id, moved: 0 };
      const [moved] = list.items.splice(index, 1);
      list.items.splice(next, 0, moved);
    } else {
      return { error: '未知的歌单操作。' };
    }
    try {
      save(state.lists);
      return { ...state, id: list.id, added, skipped };
    } catch {
      return { error: '歌单未保存，原记录未改动。请检查存储权限或可用空间。' };
    }
  }
  function combined(lists) {
    const unique = new Map();
    for (const list of lists) {
      for (const item of list.items) {
        if (!unique.has(key(item))) unique.set(key(item), item);
      }
    }
    return [...unique.values()];
  }
  function exportBackup() {
    const favorites = FavoritesState.read();
    if (favorites.error) return { error: favorites.error };
    const playlists = read();
    if (playlists.error) return { error: playlists.error };
    const albums = AlbumFavorites.read();
    if (albums.error) return { error: albums.error };
    return {
      version: 1,
      albums: albums.items,
      exported_at: new Date().toISOString(),
      favorites: favorites.items,
      playlists: playlists.lists.map(({ name, items }) => ({ name, items }))
    };
  }
  function importBackup(raw) {
    let data;
    try {
      data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch {
      return { error: '备份文件不是有效的 JSON 格式。' };
    }
    if (!data || typeof data !== 'object' || data.version !== 1
      || (data.favorites !== undefined && !Array.isArray(data.favorites))
      || (data.albums !== undefined && (!Array.isArray(data.albums) || data.albums.some(a => !AlbumFavorites.metadata(a))))
      || (data.playlists !== undefined && !Array.isArray(data.playlists))) {
      return { error: '备份文件格式不受支持或已损坏。' };
    }
    const favCheck = FavoritesState.read();
    if (favCheck.error) return { error: favCheck.error };
    const plCheck = read();
    if (plCheck.error) return { error: plCheck.error };
    let favoritesAdded = 0, playlistsCreated = 0, playlistsUpdated = 0, tracksAdded = 0;
    if (Array.isArray(data.favorites) && data.favorites.length) {
      // Add oldest first so unshift preserves the exported newest-first order.
      const res = FavoritesState.add([...data.favorites].reverse());
      if (res.error) return { error: res.error };
      favoritesAdded = res.added || 0;
    }
    if (Array.isArray(data.playlists)) {
      for (const entry of data.playlists) {
        if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string' || !Array.isArray(entry.items)) continue;
        const name = entry.name.trim();
        if (!validName(name)) continue;
        const current = read();
        if (current.error) return { error: current.error };
        const existing = current.lists.find(list => list.name === name);
        const validItems = entry.items.filter(item => Boolean(metadata(item)));
        if (existing) {
          if (!validItems.length) continue;
          const res = change('add', existing.id, '', validItems);
          if (res.error) return { error: res.error };
          playlistsUpdated++;
          tracksAdded += res.added || 0;
        } else {
          const res = change('create', '', name, validItems);
          if (res.error) return { error: res.error };
          playlistsCreated++;
          tracksAdded += res.added || 0;
        }
      }
    }
    const albums = data.albums?.length ? AlbumFavorites.change(data.albums) : { added: 0 };
    if (albums.error) return albums;
    return { favoritesAdded, playlistsCreated, playlistsUpdated, tracksAdded, albumsAdded: albums.added, error: '' };
  }
  function relink(changes) {
    const state = read();
    if (state.error) return state.error;
    let changed = false;
    for (const list of state.lists) {
      const unique = new Map();
      for (const item of list.items) {
        const next = changes.get(key(item)) || item;
        if (next !== item) changed = true;
        unique.set(key(next), next);
      }
      list.items = [...unique.values()];
    }
    try { if (changed) save(state.lists); }
    catch { return '文件已移动，歌单路径未能更新。'; }
    return '';
  }
  return { storageKey, read, change, combined, exportBackup, importBackup, relink };
})();
