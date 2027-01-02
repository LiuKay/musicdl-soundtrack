const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('static/favorites.js', 'utf8') + '\n' + fs.readFileSync('static/albums.js', 'utf8');

function browser(actions, store = new Map()) {
  const nodes = new Map(), pending = [];
  function element() {
    return {
      children: [], hidden: false, value: 'relevance', scrollTop: 0,
      classList: { toggle() {} },
      setAttribute(key, value) { this[key] = value; }, getAttribute(key) { return this[key]; }, querySelectorAll() { return []; },
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
      get firstChild() { return this.children[0]; },
      scrollIntoView() {}, focus() { document.activeElement = this; }
    };
  }
  const document = { createElement: element, body: element() };
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  function fetch(url, { signal }) {
    return new Promise(resolve => pending.push({ url, signal,
      reply: data => resolve({ ok: !data.error, json: async () => data }) }));
  }
  const create = vm.runInNewContext(source + '\ncreateAlbumBrowser', {
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    document, URLSearchParams, fetch, AbortController, setTimeout, clearTimeout
  });
  return { $, pending, document, view: create($, () => {}, actions) };
}
const album = { source: 'migu', id: '600927015009000944', kind: '5', title: '同名', artist: '歌手', date: '2022-07-15' };
const tick = () => new Promise(resolve => setImmediate(resolve));
const localGroups = vm.runInNewContext(source + '\n' + fs.readFileSync('static/session.js', 'utf8')
  + '\n' + fs.readFileSync('static/local-albums.js', 'utf8') + '\nlocalAlbumGroups');
const file = { local: true, token: 'local', source_id: 'MiguMusicClient', identity: 'exact', content_id: '42',
  relative: 'a.wav', restore_key: 'v1', stream_url: '/file', file_size_bytes: 24, album: 'Tags', singers: 'Artist' };
const snapshot = { ...album, key: '5:123', total: 3, tracks: [
  { id: '42', title: 'A', disc: 1, number: 1 }, { id: '43', title: 'B', disc: 1, number: 2 },
  { id: '42', title: 'A', disc: 2, number: 1 }
] };

test('offline completeness counts positions, only for verified catalogues and accessible recordings', () => {
  const [group] = localGroups([snapshot], [file]);
  assert.match(group.progress, /2 \/ 3/);
  assert.equal(group.rows[0].file, group.rows[2].file);
  assert.equal(group.rows[1].file, null);
  assert.match(localGroups([snapshot], [file, { ...file, content_id: '43', token: 'another' }])[0].progress, /已集齐/);
  for (const patch of [{ source_id: 'Other' }, { content_id: '44' }, { restore_key: '' }, { file_size_bytes: 0 }]) {
    assert.equal(localGroups([snapshot], [{ ...file, ...patch }])[0].count, 0);
  }
  for (const patch of [{ total: 5 }, { total: null }, { tracks: [{ id: '' }], total: 1 }]) {
    assert.equal(localGroups([{ ...snapshot, ...patch }], [file])[0].reliable, false);
  }
});

test('local tags preserve distinct artists and years, sort numerically by disc and never assert completeness', () => {
  const groups = localGroups([], [
    { ...file, disc: 2, number: 1 }, { ...file, disc: 1, number: 10 }, { ...file, disc: 1, number: 2 },
    { ...file, album_year: '1999' }, { ...file, singers: 'Second' }, { ...file, album: '' }
  ]);
  assert.equal(groups.length, 3);
  assert.deepEqual(Array.from(groups[0].rows, r => r.number), [2, 10, 1]);
  assert.match(groups[0].progress, /按标签分组/);
  assert.doesNotMatch(groups[0].progress, /已集齐|\//);
});

test('relinking changes exact local versions, preserving remote items and other local versions', () => {
  const values = new Map();
  const { FavoritesState: favorites, PlaylistState: lists } = vm.runInNewContext(source + '\n({ FavoritesState, PlaylistState })', {
    localStorage: { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v) }, crypto: require('node:crypto')
  });
  const first = { ...file, song_name: 'A' }, earlier = { ...first, restore_key: 'v0' };
  const remote = { ...first, local: false };
  favorites.add([first, earlier, remote]);
  lists.change('create', '', 'Road', [first, earlier, remote]);
  const changes = new Map([[favorites.key(first), { ...favorites.metadata(first), relative: 'Albums/new.wav', restore_key: 'v2' }]]);
  assert.equal(favorites.relink(changes), '');
  assert.equal(lists.relink(changes), '');
  assert.deepEqual(Array.from(lists.read().lists[0].items, i => i.restore_key), ['v2', 'v0', undefined]);
  assert.deepEqual(Array.from(favorites.read().items, i => i.relative), [undefined, 'a.wav', 'Albums/new.wav']);
});

test('album moves replace only matching queue positions and retain shuffle order after reload', async () => {
  const { FavoritesState } = vm.runInNewContext(source + '\n({FavoritesState})');
  const context = vm.createContext({ FavoritesState, libraryRequestId: 2, pendingResume: null,
    tracks: new Map([['a', file], ['b', { ...file, restore_key: 'other' }]]),
    activeQueue: ['a', 'b'], currentToken: 'b', shuffleOrder: ['b', 'a'],
    saveSession() {}, loadLibrary() {}, restoreDownloads() {}, updateFavoriteCurrent() {} });
  vm.runInContext(fs.readFileSync('static/app.js', 'utf8').match(/async function relinkQueue\([^]*?\n\}/)[0], context);
  await context.relinkQueue(new Map([[FavoritesState.key(file), { ...file, relative: 'Albums/new.wav', restore_key: 'v2' }]]));
  assert.equal(context.currentToken, 'b');
  assert.equal(context.shuffleOrder[1], context.activeQueue[0]);
  assert.equal(context.tracks.get(context.activeQueue[0]).relative, 'Albums/new.wav');
  assert.equal(context.tracks.get('b').restore_key, 'other');
});

test('a late first query cannot replace a newer album search or its empty state', async () => {
  const { $, view, pending } = browser();
  view.search('old'); view.search('A & B');
  assert.ok(pending[0].signal.aborted);
  assert.equal(pending[1].url, '/api/albums/search?q=A+%26+B&page=1');
  pending[1].reply({ albums: [], total: 0 });
  pending[0].reply({ albums: [album], total: 1 });
  await tick();
  assert.match($('#albumStatus').textContent, /没有找到/);
  assert.equal($('#albumGrid').children.length, 0);
});

test('pagination retries the failed page, de-duplicates only matching releases and sorts loaded dates', async () => {
  const { $, view, pending } = browser();
  view.search('歌手');
  pending[0].reply({ albums: [album], total: 2, more: true }); await tick();
  const grid = $('#albumGrid'), more = $('#albumMore'), first = grid.firstChild;
  more.onclick(); pending[1].reply({ error: '超时' }); await tick();
  assert.equal(more.textContent, '重试');
  assert.equal(first, grid.firstChild);
  more.onclick(); assert.equal(pending[1].url, pending[2].url);
  pending[2].reply({ albums: [album, { ...album, id: '42', kind: '2003', date: '2001-01-01' }], total: 2 });
  await tick();
  assert.equal(grid.children.length, 2);
  assert.ok(more.hidden);
  $('#albumSort').value = 'oldest'; $('#albumSort').onchange();
  assert.equal(grid.children[1], first);
  $('#albumSort').value = 'relevance'; $('#albumSort').onchange();
  assert.equal(grid.firstChild, first);
});

test('back cancels pending detail and restores focus and scroll, including long digital IDs', async () => {
  const { $, view, document, pending } = browser();
  view.search('曲目'); pending[0].reply({ albums: [album], total: 1 }); await tick();
  $('#mainContent').scrollTop = 410;
  const button = $('#albumGrid').firstChild.firstChild;
  button.onclick();
  assert.equal(pending[1].url, '/api/albums/migu/5/600927015009000944');
  $('#albumBack').onclick();
  assert.ok(pending[1].signal.aborted);
  pending[1].reply({ error: 'late' }); await tick();
  assert.equal(document.activeElement, button);
  assert.equal($('#mainContent').scrollTop, 410);
  assert.ok($('#albumDetail').hidden && $('#albumRetry').hidden);
});

test('song links return to the song opener without replacing an existing album grid', async () => {
  const { $, view, document, pending } = browser();
  view.search('歌手'); pending[0].reply({ albums: [album], total: 1 }); await tick();
  const card = $('#albumGrid').firstChild;
  let returned = 0;
  view.open({ kind: '2003', id: '42' }, $('#songLink'), () => returned++);
  assert.match($('#albumBack').textContent, /歌曲/);
  $('#albumBack').onclick();
  assert.equal(returned, 1);
  assert.equal(document.activeElement, $('#songLink'));
  assert.equal($('#albumGrid').firstChild, card);
  pending[1].reply({ error: 'late' }); await tick();
});

test('digital links require a matching recording in the returned release', async () => {
  const { $, pending, view } = browser();
  view.open({ ...album, recording: '10' });
  pending[0].reply({ ...album, tracks: [{ id: '11' }] }); await tick();
  assert.match($('#albumDetailStatus').textContent, /无法确认/);
  assert.equal($('#albumInfo').children.length, 0);
});

test('album actions preserve repeated positions, omit missing IDs and bookmark without resolving audio', async () => {
  const calls = [], store = new Map();
  const { $, pending, view } = browser({
    play: (...args) => calls.push(args), add: (...args) => calls.push(args), status: () => ({ local: true })
  }, store);
  view.open(album);
  const song = { id: '600902000006889458', title: '曲目', disc: 1 };
  pending[0].reply({ ...album, tracks: [song, { ...song, id: '' }, song], total: 3 }); await tick();
  const info = $('#albumInfo').children;
  const [play, bookmark, add] = info[0].children[1].children.at(-1).children;
  const rows = info.at(-1).children;
  assert.equal(rows.length, 3);
  assert.equal(rows[1].children[1].onclick, undefined);
  bookmark.onclick();
  assert.equal(browser(undefined, store).$('#savedAlbumGrid').children.length, 1);
  assert.equal(pending.length, 1);
  assert.equal(calls.length, 0);
  play.onclick(); rows[2].children[1].onclick(); add.onclick();
  const items = calls[0][0];
  assert.equal(items.length, 2);
  assert.equal(items[0].identity, items[1].identity);
  assert.notEqual(items[0].token, items[1].token);
  assert.equal(calls[1][1], items[1]);
  assert.equal(calls[2][1], album.title);
  bookmark.onclick();
  assert.equal($('#savedAlbums').hidden, true);
});

test('detail errors retry and incomplete catalogues show a count warning and safe text', async () => {
  const { $, view, pending } = browser();
  view.search('歌手'); pending[0].reply({ albums: [album], total: 1 }); await tick();
  $('#albumGrid').firstChild.firstChild.onclick(); pending[1].reply({ error: '暂不可用' }); await tick();
  assert.equal($('#albumRetry').hidden, false);
  $('#albumRetry').onclick();
  pending[2].reply({ ...album, title: '<img onerror=bad>', tracks: [{ title: '一', disc: 1 }, { title: '二', disc: 2 }], total: 3 });
  await tick();
  const info = $('#albumInfo').children;
  assert.equal(info[0].children[1].children[1].textContent, '<img onerror=bad>');
  assert.match(info[1].textContent, /3 首.*2 首/);
  assert.equal(info.filter(x => x.className === 'album-disc').length, 2);
});
