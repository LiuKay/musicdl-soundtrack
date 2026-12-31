const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const moduleSource = fs.readFileSync('static/session.js', 'utf8');
const appSource = fs.readFileSync('static/app.js', 'utf8');
function session(context = {}) {
  return vm.runInNewContext(moduleSource + '\nSessionState', { setTimeout, clearTimeout, URLSearchParams, DOMException, ...context });
}
const plain = value => JSON.parse(JSON.stringify(value));

test('position snapshots are optional, finite and bounded', () => {
  const normalize = session().normalize;
  assert.equal(normalize({ version: 1, position: 9 }).position, 9);
  for (const position of [-1, NaN, Infinity, '9', null]) {
    assert.equal(normalize({ version: 1, position }).position, 0);
  }
  assert.equal(normalize({ version: 1, position: 1e12 }).position, 604800);
});

test('snapshots are bounded, versioned, and never store tokens, URLs or credentials', () => {
  const state = session().normalize({ version: 1, items: Array.from({ length: 250 }, () => ({
    song_name: '歌 (Live)', identity: 'id', source_id: 'MiguMusicClient', token: 'expired',
    stream_url: 'https://signed.invalid', cover_url: 'secret', cookies: 'secret', lyric: 'private'
  })), current: 300, order: [3, 3, -1, 900], history: ['  song ', 'song', null, '<script>'], repeat: 'bogus' });
  assert.equal(state.items.length, 200);
  assert.equal(state.current, null);
  assert.equal(state.repeat, 'off');
  assert.equal(state.order.length, 200);
  assert.equal(state.order[0], 3);
  assert.deepEqual(plain(state.history), ['song', '<script>']);
  assert.doesNotMatch(JSON.stringify(state), /expired|https|secret|private/);
  assert.equal(session().normalize({ version: 2, items: [{}] }).items.length, 0);
});

test('malformed JSON, null items and blocked storage degrade without breaking startup', () => {
  for (const getItem of [() => '{', () => { throw Error('blocked'); }]) {
    const s = session({ localStorage: { getItem, setItem() { throw Error('quota'); } } });
    assert.equal(s.read().items.length, 0);
    assert.equal(s.write({ version: 1 }), false);
  }
  assert.equal(session().normalize({ version: 1, items: [null, 4, {}] }).items.length, 3);
});

test('valid source preferences survive; removed sources fall back to an available source', () => {
  const select = session().sourceSelection;
  const sources = [{ id: 'A', default: true }, { id: 'B' }];
  assert.deepEqual(plain(select(['B', 'deleted'], sources)), ['B']);
  assert.deepEqual(plain(select(['deleted'], sources)), ['A']);
  assert.deepEqual(plain(select([], [{ id: 'B' }])), ['B']);
});

function resolver() {
  let es;
  const s = session({ EventSource: class {
    constructor(url) { this.url = url; this.events = {}; this.closed = false; es = this; }
    addEventListener(name, callback) { this.events[name] = callback; }
    close() { this.closed = true; }
  } });
  return { s, get es() { return es; }, emit(name, data) { es.events[name]?.({ data: JSON.stringify(data) }); } };
}
const track = { song_name: 'Song (Live)', singers: 'Artist', source_id: 'A', identity: 'exact-version' };
test('resolution ignores same-title recordings and other sources, closes on exact identity', async () => {
  const r = resolver();
  const pending = r.s.resolveRemote(track, new AbortController().signal);
  r.emit('result', { ...track, identity: 'studio', token: 'wrong' });
  r.emit('result', { ...track, source_id: 'B', token: 'wrong' });
  assert.equal(r.es.closed, false);
  r.emit('result', { ...track, token: 'fresh' });
  assert.equal((await pending).token, 'fresh');
  assert.equal(r.es.closed, true);
  assert.match(r.es.url, /sources=A/);
});
test('missing identity, source failure, no match and cancellation are recoverable errors', async () => {
  await assert.rejects(session().resolveRemote({}, new AbortController().signal), /身份/);
  for (const event of ['source_error', 'done', 'abort', 'error']) {
    const r = resolver(), controller = new AbortController();
    const pending = r.s.resolveRemote(track, controller.signal);
    if (event === 'abort') controller.abort();
    else if (event === 'error') r.es.onerror();
    else r.emit(event, {});
    await assert.rejects(pending);
    assert.equal(r.es.closed, true);
  }
});
const local = { local: true, relative: 'A/song.mp3', restore_key: 'old', source_id: 'A', identity: track.identity,
  token: 'local-1', file_size_bytes: 200, ext: 'mp3', stream_url: '/api/library/file/A/song.mp3', lyric: 'local lyric' };

test('lookup checks local file versions and only associates exact source and recording identities', () => {
  const lookup = session().localLookup([local]);
  assert.equal(lookup(local), local);
  assert.equal(lookup({ ...local, restore_key: 'changed' }), null);
  assert.equal(lookup({ ...local, relative: 'B/song.mp3' }), null);
  assert.equal(lookup(track), local);
  for (const patch of [{ identity: 'studio' }, { source_id: 'B' }, { identity: '' }, { source_id: '' }]) {
    assert.equal(lookup({ ...track, ...patch }), null);
  }
  assert.equal(session().localLookup([{ ...local, file_size_bytes: 0 }])(track), null);
});

test('lookup prefers the original format, then the newest copy of that format', () => {
  const flac = { ...local, relative: 'A/song.flac', ext: 'flac' };
  const lookup = session().localLookup([local, flac, { ...flac, relative: 'old.flac' }]);
  assert.equal(lookup({ ...track, ext: 'flac' }), flac);
  assert.equal(lookup({ ...track, ext: 'mp3' }), local);
});

function appFunctions(names, context) {
  const ctx = vm.createContext(context);
  for (const name of names) vm.runInContext(appSource.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n\\}`))[0], ctx);
  return ctx;
}
test('restoring retains order, current selection and modes without autoplay or network', () => {
  const ctx = appFunctions(['restoreSession'], {
    savedSession: session().normalize({ version: 1, items: [track, { ...track, identity: 'two' }],
      current: 1, order: [1, 0], shuffle: true, repeat: 'all' }),
    rememberPosition: { checked: true }, pendingResume: null,
    tracks: new Map(), activeQueue: [], $: () => ({ setAttribute() {} }),
    syncRepeatMode() {}, syncPlayIcon() {}, showNowPlaying() {}, renderHistory() {}, renderQueue() {}
  });
  ctx.restoreSession();
  assert.deepEqual(plain(ctx.shuffleOrder), ['saved-1', 'saved-0']);
  assert.equal(ctx.currentToken, 'saved-1');
  assert.equal(ctx.repeatMode, 'all');
  assert.equal(ctx.tracks.get('saved-1').pendingResolution, true);
});
function playerContext(resolveRemote, files = []) {
  const played = [];
  return appFunctions(['cancelPlaybackRequest', 'play'], {
    libraryLoaded: true, libraryLoading: false, playingFile: null, findLocal: session().localLookup(files), played,
    playbackRequest: 0, playbackController: null, currentToken: null, refreshAttempted: false,
    pendingResume: null, rememberPosition: { checked: true }, saveSession() {},
    tracks: new Map(['a', 'b'].map(token => [token, { ...track, token, pendingResolution: true }])),
    activeQueue: ['a', 'b'], queue: ['a', 'b'], shuffleOrder: ['a', 'b'],
    AbortController, SessionState: { resolveRemote },
    audio: { pause() {}, removeAttribute() {}, load() {}, play() { played.push(this.src); return Promise.resolve(); } },
    audioCtx: { state: 'running' }, ensureAudioGraph() {}, cacheToggle: { checked: false },
    showNowPlaying() {}, showNoLyrics() {}, showLyrics() {}, renderQueue() {}, loadLyrics() {}, syncPlayIcon() {}, $: () => ({}), toast() {}
  });
}

test('offline playback waits for the library and preserves remote queue and favorite identity', async () => {
  const ctx = playerContext(() => assert.fail('unexpected search'));
  ctx.libraryLoaded = false;
  ctx.libraryLoading = true;
  ctx.libraryReady = Promise.resolve().then(() => {
    ctx.findLocal = session().localLookup([local]);
    ctx.libraryLoading = false;
  });
  let lyric;
  ctx.showLyrics = text => { lyric = text; };
  await ctx.play('a');
  assert.equal(lyric, local.lyric);
  assert.deepEqual(ctx.played, [`${local.stream_url}?version=old`]);
  assert.equal(ctx.playingFile, local);
  const item = ctx.tracks.get('a');
  assert.equal(item.local, undefined);
  assert.equal(item.source_id, track.source_id);
  assert.equal(item.identity, track.identity);
  assert.equal(item.relative, undefined);
  assert.equal(item.playback_token, undefined);
  ctx.findLocal = session().localLookup([]);
  ctx.SessionState.resolveRemote = async () => ({ ...track, token: 'reconnected' });
  await ctx.play('a');
  assert.equal(ctx.played.at(-1), '/api/stream/reconnected');
});

test('search playback uses a local copy, retry bypasses the broken file, stale local favorites never search', async () => {
  let searches = 0;
  const ctx = playerContext(async () => { searches++; return { ...track, token: 'fresh' }; }, [local]);
  ctx.tracks.get('a').pendingResolution = false;
  await ctx.play('a');
  assert.equal(ctx.playingFile, local);
  await ctx.play('a', null, true);
  assert.equal(ctx.played.at(-1), '/api/stream/fresh');
  ctx.tracks.set('b', { ...local, restore_key: 'replaced' });
  await ctx.play('b');
  assert.match(ctx.tracks.get('b').resolveError, /更改或移走/);
  assert.equal(searches, 1);
  assert.equal(ctx.played.length, 2);
});

test('cancelling during initial library load never starts a stale local file or a remote lookup', async () => {
  const ctx = playerContext(() => assert.fail('unexpected search'), [local]);
  ctx.libraryLoaded = false;
  ctx.libraryLoading = true;
  let finish;
  ctx.libraryReady = new Promise(resolve => { finish = resolve; });
  const pending = ctx.play('a');
  ctx.cancelPlaybackRequest();
  finish();
  await pending;
  assert.equal(ctx.played.length, 0);
});

test('removing a linked file stops local audio but retains the original remote queue entry', () => {
  const ctx = appFunctions(['reconcileLocalQueue'], {
    tracks: new Map([['remote', track], ['local', local]]), activeQueue: ['remote', 'local'],
    shuffleOrder: ['local', 'remote'], currentToken: 'remote', playingFile: local, stopped: false
  });
  vm.runInContext('function clearLocalPlayback() { stopped = true; currentToken = null; }', ctx);
  ctx.reconcileLocalQueue([]);
  assert.equal(ctx.stopped, true);
  assert.deepEqual(plain(ctx.activeQueue), ['remote']);
  assert.deepEqual(plain(ctx.shuffleOrder), ['remote']);
  assert.equal(ctx.tracks.get('remote'), track);
});

test('switching or cancelling during resolution cannot start the old song', async () => {
  const deferred = [];
  const ctx = playerContext(() => new Promise(resolve => deferred.push(resolve)));
  const { played } = ctx;
  const first = ctx.play('a'), second = ctx.play('b');
  deferred[0]({ ...track, token: 'fresh-a' });
  await first;
  assert.equal(played.length, 0);
  deferred[1]({ ...track, token: 'fresh-b' });
  await second;
  assert.deepEqual(played, ['/api/stream/fresh-b']);
  ctx.tracks.get('a').pendingResolution = true;
  const cancelled = ctx.play('a'); ctx.cancelPlaybackRequest();
  deferred[2]({ ...track, token: 'fresh-a' }); await cancelled;
  assert.equal(played.length, 1);
});

test('library refresh invalidates restored aliases when the file is deleted or replaced', () => {
  for (const items of [[], [{ relative: 'song.mp3', restore_key: 'replacement' }]]) {
    const ctx = appFunctions(['reconcileLocalQueue'], {
      tracks: new Map([['saved-0', { local: true, relative: 'song.mp3', restore_key: 'original' }],
        ['remote', track]]), activeQueue: ['saved-0', 'remote'], shuffleOrder: ['remote', 'saved-0'],
      currentToken: 'saved-0', playingFile: null, stopped: false
    });
    vm.runInContext('function clearLocalPlayback() { stopped = true; currentToken = null; }', ctx);
    ctx.reconcileLocalQueue(items);
    assert.equal(ctx.stopped, true);
    assert.equal(ctx.tracks.has('saved-0'), false);
    assert.deepEqual(plain(ctx.activeQueue), ['remote']);
    assert.deepEqual(plain(ctx.shuffleOrder), ['remote']);
  }
});

test('a broken remote stream refreshes once, then exposes manual recovery without a retry loop', () => {
  const calls = [];
  let handler;
  const ctx = vm.createContext({ tracks: new Map([['song', { ...track }]]), currentToken: 'song',
    playbackController: null, refreshAttempted: false, playingFile: null,
    audio: { error: { code: 4 }, getAttribute: () => '/api/stream/expired', addEventListener: (_, fn) => { handler = fn; } },
    play: (...args) => calls.push(args), syncPlayIcon() {}, toast() {}, renderQueue() {}
  });
  vm.runInContext(appSource.match(/audio\.addEventListener\('error', \(\) => \{[^]*?\n\}\);/)[0], ctx);
  handler(); handler(); handler();
  assert.deepEqual(calls, [['song', null, true]]);
  assert.equal(ctx.tracks.get('song').pendingResolution, true);
  assert.match(ctx.tracks.get('song').resolveError, /重新查找/);
});

test('recent searches deduplicate in recency order and retain only ten entries', () => {
  const ctx = appFunctions(['rememberSearch'], { searchHistory: [], renderHistory() {}, saveSession() {} });
  for (let i = 0; i < 15; i++) ctx.rememberSearch('Song ' + i);
  ctx.rememberSearch('Song 10');
  assert.equal(ctx.searchHistory.length, 10);
  assert.equal(ctx.searchHistory[0], 'Song 10');
  assert.equal(ctx.searchHistory.filter(q => q === 'Song 10').length, 1);
});
