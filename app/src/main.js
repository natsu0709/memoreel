import './style.css';
import { firebaseConfig } from './firebase-config.js';
import { firebaseStore, memoryStore } from './store.js';
import { makeDb, dateStr, daysAgoStr, MAX_PROFILES } from './db.js';
import { esc, safeColor, safeSrc, COLORS, WEATHERS, fmtDate, shortDate, timeAgo, I, toast, shrinkImage, pickMime } from './util.js';

/* ---------- 拡大縮小を止める ---------- */
['gesturestart', 'gesturechange', 'gestureend'].forEach((t) => document.addEventListener(t, (e) => e.preventDefault()));
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
let lastTap = 0;
document.addEventListener('touchend', (e) => {
  const n = Date.now();
  if (n - lastTap < 300 && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) e.preventDefault();
  lastTap = n;
}, { passive: false });
document.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });

/* ---------- 状態 ---------- */
const demoMode = !firebaseConfig;
const S = demoMode ? memoryStore() : firebaseStore(firebaseConfig);
const db = makeDb(S);
const root = document.getElementById('root');

const st = {
  phase: 'loading', user: null, profiles: [], me: null,
  tab: 'diary', postMode: 'hub', editingId: null, feedMode: 'diary',
  entries: [], mySnaps: [], friends: [], fprof: {}, fEntries: {}, fSnaps: {}, notifs: [],
  diaryIndex: 0, viewing: null, fView: 'grid', fIndex: 0, seen: {},
};
let subs = [];            // 解除用
let friendSubs = new Map(); // pid -> [unsub...]
let pendingMedia = null;
let cameraStream = null;
let viewerTimer = null;

const meId = () => st.me && st.me.id;
const uid = () => st.user && st.user.uid;
const accepted = () => st.friends.filter((f) => f.status === 'accepted');
const otherOf = (f) => f.members.find((m) => m !== meId());
const nameOf = (pid) => (pid === meId() ? st.me.name : (st.fprof[pid] && st.fprof[pid].name) || '…');

function stopCamera() { if (cameraStream) { cameraStream.getTracks().forEach((t) => t.stop()); cameraStream = null; } }
function clearSubs() { subs.forEach((u) => u()); subs = []; friendSubs.forEach((l) => l.forEach((u) => u())); friendSubs.clear(); }

/* ---------- 認証と起動 ---------- */
let rafPending = false;
function refresh() {
  if (rafPending) return; rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    if (st.phase !== 'app') return;
    if (st.tab === 'post' && st.postMode !== 'hub') { renderHeader(); return; } // 入力中は画面を壊さない
    renderHeader(); renderMain();
  });
}

db.auth.onChange(async (user) => {
  st.user = user; clearSubs();
  if (!user) { st.phase = 'auth'; st.me = null; st.profiles = []; return renderAuth(); }
  st.phase = 'loading'; renderLoading();
  try {
    st.profiles = await db.listProfiles(user.uid);
  } catch (e) { console.error(e); return renderFatal('データを読み込めませんでした。通信状況かFirebaseの設定を確認してください。'); }
  if (!st.profiles.length) { st.phase = 'newprofile'; return renderNewProfile(true); }
  const saved = localStorage.getItem('memoreel.pid');
  st.me = st.profiles.find((p) => p.id === saved) || st.profiles[0];
  startSession();
});

function startSession() {
  clearSubs();
  localStorage.setItem('memoreel.pid', st.me.id);
  Object.assign(st, { entries: [], mySnaps: [], friends: [], fprof: {}, fEntries: {}, fSnaps: {}, notifs: [], diaryIndex: 0, viewing: null, tab: 'diary', postMode: 'hub', editingId: null });
  st.phase = 'app';
  renderFrame();
  if (demoMode && window.__demoFriends && !window.__demoLinked) { window.__demoLinked = true; window.__demoFriends(st.me); }
  subs.push(db.watchOwnEntries(st.me.id, uid(), (r) => { st.entries = r; refresh(); }));
  subs.push(db.watchSnaps(st.me.id, (r) => { st.mySnaps = r; refresh(); }));
  subs.push(db.watchNotifs(st.me.id, uid(), (r) => { st.notifs = r; refresh(); }));
  subs.push(db.watchFriends(st.me.id, async (r) => {
    st.friends = r;
    const ids = r.map(otherOf);
    for (const pid of ids) if (!st.fprof[pid]) st.fprof[pid] = await db.getProfile(pid);
    // 友達ごとの購読(承認済みだけ)
    const want = new Set(r.filter((f) => f.status === 'accepted').map(otherOf));
    for (const [pid, list] of friendSubs) if (!want.has(pid)) { list.forEach((u) => u()); friendSubs.delete(pid); }
    for (const pid of want) if (!friendSubs.has(pid)) {
      friendSubs.set(pid, [
        db.watchPublicEntries(pid, (e) => { st.fEntries[pid] = e; refresh(); }),
        db.watchSnaps(pid, (s) => { st.fSnaps[pid] = s; refresh(); }),
      ]);
    }
    refresh();
  }));
}

/* ---------- 共通の画面 ---------- */
function renderLoading() { root.innerHTML = `<div class="loading">読み込み中…</div>`; }
function renderFatal(msg) { root.innerHTML = `<div class="center-screen"><p class="lead">${esc(msg)}</p><button class="btn" onclick="location.reload()">もう一度読み込む</button></div>`; }
const errJa = (e) => {
  const c = (e && (e.code || e.message)) || '';
  if (/invalid-email/.test(c)) return 'メールアドレスの形が正しくありません。';
  if (/weak-password/.test(c)) return 'パスワードは6文字以上にしてください。';
  if (/email-already-in-use/.test(c)) return 'このメールアドレスはすでに登録されています。ログインしてください。';
  if (/invalid-credential|wrong-password|user-not-found|invalid-login/.test(c)) return 'メールアドレスかパスワードが違います。';
  if (/popup-closed|cancelled-popup/.test(c)) return '';
  if (/popup-blocked/.test(c)) return 'ポップアップがブロックされました。許可してもう一度押してください。';
  if (/network/.test(c)) return '通信できません。電波を確認してください。';
  if (/unauthorized-domain/.test(c)) return 'このURLはまだFirebaseで許可されていません。';
  if (/operation-not-allowed/.test(c)) return 'このログイン方法はまだ有効になっていません。';
  if (/too-many-requests/.test(c)) return '試行回数が多すぎます。少し待ってからお試しください。';
  return 'うまくいきませんでした。もう一度お試しください。';
};

function renderAuth(mode = 'in') {
  const up = mode === 'up';
  root.innerHTML = `${demoMode ? '<div class="demo-banner">デモモード(入力しても保存されません)</div>' : ''}
  <div class="center-screen">
    <h1 class="logo-big"><span>memoreel</span></h1>
    <p class="lead">1日1ページの絵日記を、友達と見せ合おう。<br>書き忘れた日も7日前までならさかのぼれます。</p>
    <button class="btn" id="gBtn"><svg width="18" height="18" viewBox="0 0 24 24"><path fill="#4285F4" d="M22 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.6a4.8 4.8 0 0 1-2.1 3.1v2.6h3.4c2-1.8 3.1-4.5 3.1-7.5z"/><path fill="#34A853" d="M12 22c2.8 0 5.1-.9 6.9-2.5l-3.4-2.6c-.9.6-2.1 1-3.5 1-2.7 0-5-1.8-5.8-4.3H2.7v2.7A10 10 0 0 0 12 22z"/><path fill="#FBBC05" d="M6.2 13.6a6 6 0 0 1 0-3.9V7H2.7a10 10 0 0 0 0 9z"/><path fill="#EA4335" d="M12 5.9c1.5 0 2.9.5 4 1.6l3-3A10 10 0 0 0 2.7 7l3.5 2.7C7 7.7 9.3 5.9 12 5.9z"/></svg>Googleで${up ? '登録' : 'ログイン'}</button>
    <div class="or">または メールアドレスで</div>
    <label class="field-label">メールアドレス</label><input type="text" id="em" inputmode="email" autocomplete="email" autocapitalize="off">
    <label class="field-label">パスワード(6文字以上)</label><input type="password" id="pw" autocomplete="${up ? 'new-password' : 'current-password'}">
    <div class="err" id="err"></div>
    <button class="btn pri" id="goBtn">${up ? '新しく登録する' : 'ログインする'}</button>
    <button class="link-btn" id="swBtn">${up ? 'アカウントをもっている → ログイン' : 'はじめての方はこちら → 新規登録'}</button>
  </div>`;
  const err = (e) => { document.getElementById('err').textContent = errJa(e); };
  document.getElementById('gBtn').onclick = async () => { try { await db.auth.google(); } catch (e) { err(e); } };
  document.getElementById('swBtn').onclick = () => renderAuth(up ? 'in' : 'up');
  document.getElementById('goBtn').onclick = async () => {
    const e = document.getElementById('em').value.trim(), p = document.getElementById('pw').value;
    if (!e || !p) { document.getElementById('err').textContent = 'メールアドレスとパスワードを入れてください。'; return; }
    try { up ? await db.auth.signUp(e, p) : await db.auth.signIn(e, p); } catch (x) { err(x); }
  };
}

function renderNewProfile(first) {
  let color = COLORS[Math.floor(Math.random() * 3)];
  root.innerHTML = `<div class="center-screen">
    <h2 class="section-title" style="font-size:26px;">${first ? 'はじめまして!' : '新しいアカウント'}</h2>
    <p class="lead">${first ? '友達に見える名前とIDを決めましょう。' : 'サブ用など、あと' + (MAX_PROFILES - st.profiles.length) + '個まで作れます。'}</p>
    <label class="field-label">表示名</label><input type="text" id="pn" maxlength="16" placeholder="なつき">
    <label class="field-label">ID(英小文字・数字・_ の3〜15文字)</label><input type="text" id="ph" maxlength="15" autocapitalize="off" placeholder="natsuki_09">
    <label class="field-label">アイコンの色</label>
    <div class="colors" id="cols">${COLORS.map((c) => `<div class="swatch ${c === color ? 'selected' : ''}" data-c="${c}" style="background:${c};"></div>`).join('')}</div>
    <label class="field-label">ひとこと(なくてもOK)</label><input type="text" id="pb" maxlength="80">
    <div class="err" id="err"></div>
    <button class="btn pri" id="mk">はじめる</button>
    ${first ? '<button class="link-btn" id="lo">ログアウト</button>' : '<button class="link-btn" id="bk">もどる</button>'}
  </div>`;
  document.getElementById('cols').onclick = (e) => {
    const c = e.target.dataset.c; if (!c) return; color = c;
    document.querySelectorAll('#cols .swatch').forEach((x) => x.classList.toggle('selected', x.dataset.c === c));
  };
  const lo = document.getElementById('lo'); if (lo) lo.onclick = () => db.auth.signOut();
  const bk = document.getElementById('bk'); if (bk) bk.onclick = () => { st.phase = 'app'; renderFrame(); };
  document.getElementById('mk').onclick = async () => {
    const err = document.getElementById('err'); err.textContent = '';
    const handle = document.getElementById('ph').value.trim(), name = document.getElementById('pn').value.trim();
    if (!name) { err.textContent = '表示名を入れてください。'; return; }
    if (!/^[A-Za-z0-9_]{3,15}$/.test(handle)) { err.textContent = 'IDは英数字と_の3〜15文字にしてください。'; return; }
    document.getElementById('mk').disabled = true;
    try {
      const p = await db.createProfile(uid(), { handle, name, color, bio: document.getElementById('pb').value.trim() });
      st.profiles.push(p); st.me = p; startSession();
    } catch (e) {
      document.getElementById('mk').disabled = false;
      err.textContent = e.message === 'handle-taken' ? 'このIDはすでに使われています。' : e.message === 'too-many' ? 'アカウントは3つまでです。' : errJa(e);
    }
  };
}

/* ---------- アプリの外枠 ---------- */
function unread() { return st.notifs.filter((n) => !n.read).length; }
function pendingForMe() { return st.friends.filter((f) => f.status === 'pending' && f.requesterPid !== meId()).length; }
function renderFrame() {
  root.innerHTML = `${demoMode ? '<div class="demo-banner">デモモード(入力しても保存されません)</div>' : ''}
  <header class="top"><div class="brand"><h1>memoreel</h1><span class="tag">仮</span></div><div class="hright" id="hright"></div></header>
  <main id="app"></main>
  <nav class="tabs">
    <button data-tab="diary">${I.book}日記帳</button>
    <button data-tab="feed">${I.people}フィード</button>
    <button data-tab="post">${I.plus}投稿</button>
    <button data-tab="album">${I.cal}アルバム</button>
  </nav>`;
  document.querySelectorAll('nav.tabs button').forEach((b) => b.addEventListener('click', () => goTab(b.dataset.tab)));
  const h = document.querySelector('header.top');
  const set = () => document.documentElement.style.setProperty('--hh', h.offsetHeight + 'px');
  set(); addEventListener('resize', set);
  renderHeader(); renderMain();
}
function goTab(tab) {
  stopCamera(); st.tab = tab; st.editingId = null; st.viewing = null; st.postMode = 'hub'; pendingMedia = null;
  renderHeader(); renderMain(); window.scrollTo(0, 0);
}
function renderHeader() {
  const el = document.getElementById('hright'); if (!el) return;
  const n = unread() + pendingForMe();
  el.innerHTML = `<button class="hbtn" id="bellH" aria-label="通知">${I.bell}${n ? `<span class="dot">${n > 9 ? '9+' : n}</span>` : ''}</button>
    <button class="hav" id="avH" style="background:${safeColor(st.me.color)};" aria-label="アカウント">${esc(st.me.name[0] || '?')}</button>`;
  document.getElementById('bellH').onclick = openNotifs;
  document.getElementById('avH').onclick = openMenu;
  document.querySelectorAll('nav.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === st.tab || (st.tab === 'friends' && b.dataset.tab === 'feed')));
}
const avatar = (p, extra = '') => `<div class="avatar" style="background:${safeColor(p && p.color)};" ${extra}>${esc((p && p.name || '?')[0])}</div>`;

/* ---------- 画面の振り分け ---------- */
function renderMain() {
  const app = document.getElementById('app'); if (!app) return;
  const t = st.tab;
  app.innerHTML = t === 'diary' ? viewDiary() : t === 'post' ? viewPost() : t === 'feed' ? (st.viewing ? viewFriend() : viewFeed()) : t === 'friends' ? viewFriends() : viewAlbum();
  bind(app);
}
const sortedEntries = () => [...st.entries].sort((a, b) => (a.date < b.date ? 1 : -1));
const pubEntries = (pid) => [...(st.fEntries[pid] || [])].sort((a, b) => (a.date < b.date ? 1 : -1));

/* --- メディア表示(動画はタップで読み込み。読み込み回数を節約) --- */
const videoBtn = (m) => `<button class="vid-wait" style="width:100%;border:none;font-family:inherit;cursor:pointer;" data-vload='${esc(JSON.stringify({ mid: m.mid, n: m.n, mime: m.mime }))}'>▶ 動画を見る</button>`;
function mediaHtml(m, cls = '') {
  if (!m) return '';
  if (m.type === 'video') return `<div class="${cls}">${videoBtn(m)}</div>`;
  const src = safeSrc(m.src); return src ? `<div class="${cls}"><img src="${src}" alt=""></div>` : '';
}
function frameHtml(e) {
  const m = e.media; if (!m) return '';
  const tpl = e.template && e.template !== 'none' ? 'tpl-' + e.template : '';
  if (m.type === 'video') return `<div class="media-frame ${tpl}" style="display:block;">${videoBtn(m)}</div>`;
  const src = safeSrc(m.src); return src ? `<div class="media-frame ${tpl}"><img src="${src}" alt=""></div>` : '';
}

/* --- 日記帳 --- */
function viewDiary() {
  const list = sortedEntries();
  if (!list.length) return `<h2 class="section-title">日記帳</h2><p class="subtle">${esc(st.me.name)}のページはまだ白紙です。</p>
    <div class="empty-note">まだ1ページもありません。<br>「投稿」から最初の1日を書いてみて。</div>`;
  if (st.diaryIndex >= list.length) st.diaryIndex = list.length - 1;
  const e = list[st.diaryIndex];
  return `<h2 class="section-title">日記帳</h2><p class="subtle">${esc(st.me.name)}の日記。めくって読み返せます。</p>
  <div class="notebook-stage"><div class="notebook">
    <div class="page-owner">${esc(st.me.name)}</div>
    <div class="page-head"><span class="date hand">${fmtDate(e.date)}</span><span class="weather">${esc(e.weather)}</span></div>
    ${frameHtml(e)}
    <div class="page-text">${e.text ? esc(e.text) : '(本文なし)'}</div>
    <div class="page-footer"><span class="visibility-tag ${e.isPublic ? 'public' : 'private'}">${e.isPublic ? '公開' : '非公開'}</span><span class="edit-note">${e.editedAt ? '編集済み' : ''}</span></div>
    <div style="display:flex;gap:8px;margin-top:12px;">
      <button class="edit-here-btn" data-edit="${esc(e.id)}" style="margin:0;flex:1;">編集する</button>
      <button class="edit-here-btn" data-shareme="1" style="margin:0;flex:1;border-color:var(--coral);color:var(--coral);">共有する</button>
    </div></div></div>
  <div class="flip-controls"><button class="flip-btn" id="prevPage" ${st.diaryIndex >= list.length - 1 ? 'disabled' : ''}>← 前の日</button>
    <span class="page-counter">${st.diaryIndex + 1} / ${list.length} ページ</span>
    <button class="flip-btn" id="nextPage" ${st.diaryIndex <= 0 ? 'disabled' : ''}>次の日 →</button></div>`;
}
function flipPage(dir, mutate) {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const cur = document.querySelector('.notebook-stage .notebook');
  if (!cur || reduce) { mutate(); renderMain(); return; }
  const inC = dir === 'next' ? 'flip-in-next' : 'flip-in-prev';
  cur.addEventListener('animationend', () => {
    mutate(); renderMain();
    const nx = document.querySelector('.notebook-stage .notebook');
    if (nx) { nx.classList.add(inC); nx.addEventListener('animationend', () => nx.classList.remove(inC), { once: true }); }
  }, { once: true });
  cur.classList.add(dir === 'next' ? 'flip-out-next' : 'flip-out-prev');
}

/* --- フィード --- */
const likeOf = (x) => (x.likedBy || []);
function actionsHtml(col, x) {
  const liked = likeOf(x).includes(uid());
  return `<div class="actions">
    <button class="act ${liked ? 'liked' : ''}" data-like="${col}|${esc(x.id)}">${I.heart}<span>${likeOf(x).length}</span></button>
    <button class="act" data-comment="${col}|${esc(x.id)}">${I.chat}<span>コメント</span></button>
    <button class="act" data-sharepost="1">${I.share}</button></div>`;
}
function feedSwitch() {
  return `<div class="seg" id="feedSwitch"><button data-fm="diary" class="${st.feedMode === 'diary' ? 'on' : ''}">絵日記</button><button data-fm="snap" class="${st.feedMode === 'snap' ? 'on' : ''}">スナップ</button></div>`;
}
const DAY = 86400000;
function storiesHtml() {
  const mine = st.mySnaps.filter((s) => Date.now() - s.createdAt < DAY);
  const fr = accepted().map(otherOf).filter((pid) => (st.fSnaps[pid] || []).some((s) => Date.now() - s.createdAt < DAY));
  return `<div class="stories">
    <button class="story" data-mystory="1"><div class="ring ${mine.length ? '' : 'none'}">${avatar(st.me)}</div><span>${mine.length ? 'あなた' : '撮る'}</span></button>
    ${fr.map((pid) => `<button class="story" data-story="${esc(pid)}"><div class="ring ${st.seen[pid] ? 'seen' : ''}">${avatar(st.fprof[pid])}</div><span>${esc(nameOf(pid))}</span></button>`).join('')}</div>`;
}
function viewFeed() {
  const head = `${feedSwitch()}${storiesHtml()}`;
  const nFriends = accepted().length;
  const empty = `<div class="not-posted">${nFriends ? 'まだ投稿がありません。' : 'まだ友達がいません。<br>IDで友達を探して、申請してみましょう。'}<br><button class="mini pri" style="margin-top:10px;" data-gofriends="1">友だちを探す</button></div>`;
  if (st.feedMode === 'snap') {
    const all = [...st.mySnaps.map((s) => ({ ...s, who: st.me })), ...accepted().flatMap((f) => (st.fSnaps[otherOf(f)] || []).map((s) => ({ ...s, who: st.fprof[otherOf(f)] })))]
      .filter((s) => Date.now() - s.createdAt < 7 * DAY).sort((a, b) => b.createdAt - a.createdAt);
    return head + (all.length ? all.map((s) => `<div class="snap-card">
      <div class="snap-meta">${avatar(s.who, s.who.id !== meId() ? `data-friend="${esc(s.who.id)}" style="background:${safeColor(s.who.color)};cursor:pointer;"` : '')}
      <div><div class="feed-name">${esc(s.who.name)}${s.who.id === meId() ? '(あなた)' : ''}</div><div class="feed-meta">${timeAgo(s.createdAt)}</div></div></div>
      ${mediaHtml(s.media, 'post-media')}${s.caption ? `<div class="snap-cap">${esc(s.caption)}</div>` : ''}${actionsHtml('snaps', s)}</div>`).join('') : empty);
  }
  const rows = [];
  [st.me.id, ...accepted().map(otherOf)].forEach((pid) => {
    const src = pid === meId() ? st.entries.filter((e) => e.isPublic) : st.fEntries[pid] || [];
    src.forEach((e) => rows.push({ pid, e }));
  });
  rows.sort((a, b) => (a.e.date === b.e.date ? b.e.createdAt - a.e.createdAt : a.e.date < b.e.date ? 1 : -1));
  return head + (rows.length ? rows.slice(0, 60).map(({ pid, e }) => {
    const p = pid === meId() ? st.me : st.fprof[pid]; if (!p) return '';
    return `<article class="post">${avatar(p, pid !== meId() ? `data-friend="${esc(pid)}"` : '')}
      <div class="post-body"><div class="post-top"><b ${pid !== meId() ? `data-friend="${esc(pid)}"` : ''}>${esc(p.name)}</b><span class="handle">@${esc(p.handle)} ・ ${fmtDate(e.date)} ${esc(e.weather)}</span></div>
      ${e.text ? `<div class="post-text">${esc(e.text)}</div>` : ''}${mediaHtml(e.media, 'post-media')}${actionsHtml('entries', e)}</div></article>`;
  }).join('') : empty);
}

/* --- 友達のプロフィール --- */
function viewFriend() {
  const pid = st.viewing, p = st.fprof[pid]; if (!p) return '<div class="loading">…</div>';
  const f = st.friends.find((x) => otherOf(x) === pid);
  const list = pubEntries(pid);
  const notifyOn = !f || !f.notify || f.notify[meId()] !== false;
  const head = `<div class="profile-banner" style="background:${safeColor(p.color)};"><button class="edit-here-btn" id="backToFeed" style="margin:0;position:absolute;left:12px;top:10px;z-index:2;">← もどる</button></div>
    <div class="profile-top">${avatar(p)}<button class="bell ${notifyOn ? 'on' : ''}" id="bellBtn">${I.bell}<span>${notifyOn ? '通知オン' : '通知オフ'}</span></button></div>
    <div class="pname">${esc(p.name)}</div><div class="phandle">@${esc(p.handle)}</div>
    ${p.bio ? `<div class="pbio">${esc(p.bio)}</div>` : ''}
    <div class="pstats"><span><b>${list.length}</b> ページ</span><span><b>${(st.fSnaps[pid] || []).length}</b> スナップ</span></div>
    <div class="seg" style="margin-top:12px;" id="pview"><button data-pv="grid" class="${st.fView === 'grid' ? 'on' : ''}">一覧</button><button data-pv="book" class="${st.fView === 'book' ? 'on' : ''}">めくる</button></div>`;
  if (!list.length) return head + `<div class="empty-note">公開されているページはまだありません。</div>`;
  if (st.fView === 'grid') {
    return head + `<div class="grid3">${list.map((e, i) => `<button class="gcell" data-gopen="${i}">${e.media && e.media.type !== 'video' && safeSrc(e.media.src) ? `<img src="${safeSrc(e.media.src)}" alt="">` : `<div class="gtext">${esc(e.text || '(動画)')}</div>`}<span class="gdate">${shortDate(e.date)}</span></button>`).join('')}</div>`;
  }
  if (st.fIndex >= list.length) st.fIndex = list.length - 1;
  const e = list[st.fIndex];
  return head + `<div class="notebook-stage"><div class="notebook"><div class="page-owner">${esc(p.name)}</div>
    <div class="page-head"><span class="date hand">${fmtDate(e.date)}</span><span class="weather">${esc(e.weather)}</span></div>
    ${frameHtml(e)}<div class="page-text">${e.text ? esc(e.text) : ''}</div>
    <div class="page-footer"><span class="visibility-tag public">公開</span></div></div></div>
    <div class="flip-controls"><button class="flip-btn" id="prevFP" ${st.fIndex >= list.length - 1 ? 'disabled' : ''}>← 前の日</button>
    <span class="page-counter">${st.fIndex + 1} / ${list.length} ページ</span>
    <button class="flip-btn" id="nextFP" ${st.fIndex <= 0 ? 'disabled' : ''}>次の日 →</button></div>`;
}

/* --- 友達の管理 --- */
let searchResult = null, searchMsg = '';
function viewFriends() {
  const inc = st.friends.filter((f) => f.status === 'pending' && f.requesterPid !== meId());
  const out = st.friends.filter((f) => f.status === 'pending' && f.requesterPid === meId());
  const acc = accepted();
  const row = (f, btns) => { const pid = otherOf(f), p = st.fprof[pid]; if (!p) return '';
    return `<div class="fr-row">${avatar(p, `data-friend="${esc(pid)}"`)}<div class="grow" data-friend="${esc(pid)}"><b>${esc(p.name)}</b><small>@${esc(p.handle)}</small></div>${btns}</div>`; };
  return `<button class="edit-here-btn" id="backFeed" style="margin:0 0 12px;">← もどる</button>
  <h2 class="section-title">友だち</h2><p class="subtle">IDを入れて探します。あなたのID: @${esc(st.me.handle)}</p>
  <div class="row" style="margin-bottom:8px;"><input type="text" id="sq" placeholder="友達のID" autocapitalize="off" style="margin:0;"><button class="mini pri" id="sgo" style="flex:0 0 70px;">探す</button></div>
  <div class="err" id="smsg" style="margin:0 0 10px;">${esc(searchMsg)}</div>
  ${searchResult ? `<div class="fr-row">${avatar(searchResult)}<div class="grow"><b>${esc(searchResult.name)}</b><small>@${esc(searchResult.handle)}</small></div><button class="mini pri" data-req="1">申請する</button></div>` : ''}
  ${inc.length ? `<h3 style="font-size:15px;margin:18px 0 4px;">届いた申請</h3>${inc.map((f) => row(f, `<button class="mini pri" data-acc="${esc(f.id)}">承認</button><button class="mini" data-del="${esc(f.id)}">削除</button>`)).join('')}` : ''}
  <h3 style="font-size:15px;margin:18px 0 4px;">友だち ${acc.length}人</h3>
  ${acc.length ? acc.map((f) => row(f, '')).join('') : '<div class="empty-note" style="padding:20px 0;">まだ友達がいません。</div>'}
  ${out.length ? `<h3 style="font-size:15px;margin:18px 0 4px;">申請中</h3>${out.map((f) => row(f, `<button class="mini" data-del="${esc(f.id)}">取り消す</button>`)).join('')}` : ''}`;
}

/* --- アルバム --- */
function viewAlbum() {
  const have = new Set(st.entries.map((e) => e.date));
  const n = new Date(), y = n.getFullYear(), mo = n.getMonth(), days = new Date(y, mo + 1, 0).getDate();
  const key = (d) => `${y}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  let filled = 0; for (let d = 1; d <= days; d++) if (have.has(key(d))) filled++;
  const pct = Math.round((filled / days) * 100);
  let streak = 0; const c = new Date(); if (!have.has(dateStr(c))) c.setDate(c.getDate() - 1);
  while (have.has(dateStr(c))) { streak++; c.setDate(c.getDate() - 1); }
  const cells = []; for (let i = 0; i < new Date(y, mo, 1).getDay(); i++) cells.push('<div class="cell" style="background:none;border:none;"></div>');
  for (let d = 1; d <= days; d++) cells.push(`<div class="cell ${have.has(key(d)) ? 'filled' : ''} ${key(d) === dateStr() ? 'today' : ''}">${d}</div>`);
  let msg = 'まだ始まったばかり。1ページ書けば、もうアルバムの1冊目です。';
  if (st.entries.length && pct < 30) msg = '少しずつ増えてます。空いた日は7日前までなら書き足せます。';
  if (pct >= 30 && pct < 70) msg = '半分近く埋まりました。空白の日を足していくと、ちゃんと1冊になります。';
  if (pct >= 70) msg = '今月はほぼ完成。いい1冊です。';
  return `<h2 class="section-title">アルバム</h2><p class="subtle">${esc(st.me.name)}の今月の日記帳</p>
  <div class="album-hero"><div class="big">${pct}%</div><div class="big-label">今月 埋まったページ</div></div>
  <div class="stat-row"><div class="stat-box"><div class="num">${st.entries.length}</div><div class="lbl">ぜんぶで</div></div>
  <div class="stat-box"><div class="num">${streak}</div><div class="lbl">連続日数</div></div>
  <div class="stat-box"><div class="num">${filled}/${days}</div><div class="lbl">今月</div></div></div>
  <div class="card"><label class="field-label">${y}年${mo + 1}月</label><div class="month-grid">${cells.join('')}</div></div>
  <div class="encourage">${msg}</div>`;
}

/* ---------- 投稿 ---------- */
function viewPost() {
  if (st.postMode === 'snap') return viewSnap();
  if (st.postMode === 'diary' || st.editingId) return viewDiaryForm();
  return `<h2 class="section-title">投稿</h2><p class="subtle">今日はどっちにする?</p>
  <div class="card choice-card" id="hubDiary"><div style="display:flex;align-items:center;gap:12px;"><span class="choice-icon" style="background:var(--mustard);">${I.pen}</span>
    <div><div style="font-weight:900;font-size:15px;">絵日記を書く</div><div class="feed-meta">1日1ページ。あとから読み返せる日記。</div></div></div></div>
  <div class="card choice-card" id="hubSnap"><div style="display:flex;align-items:center;gap:12px;"><span class="choice-icon" style="background:var(--coral);">${I.cam}</span>
    <div><div style="font-weight:900;font-size:15px;">スナップを撮る</div><div class="feed-meta">その場で撮ってすぐ友達に。動画は15秒まで、何回でもOK。</div></div></div></div>`;
}
function viewDiaryForm() {
  const ed = st.editingId ? st.entries.find((x) => x.id === st.editingId) : null;
  if (ed && pendingMedia === null && ed.media) pendingMedia = ed.media;
  const dateVal = ed ? ed.date : dateStr();
  return `${ed ? '' : '<button class="edit-here-btn" id="backHub" style="margin:0 0 14px;">← もどる</button>'}
  <h2 class="section-title">${ed ? 'ページを編集' : '新しいページ'}</h2><p class="subtle">${ed ? '何回でも直せます。' : '書き忘れた日も、7日前までなら書けます。'}</p>
  <div class="card">
    <label class="field-label">日付${ed ? '(変更不可)' : '(7日前まで)'}</label>
    <input type="date" id="fDate" value="${dateVal}" min="${daysAgoStr(7)}" max="${dateStr()}" ${ed ? 'disabled' : ''}>
    <label class="field-label">天気</label>
    <div class="weather-picker" id="wp">${WEATHERS.map((w) => `<button type="button" data-w="${w}" class="${w === (ed ? ed.weather : '☀️') ? 'selected' : ''}">${w}</button>`).join('')}</div>
    <label class="field-label">写真・絵・動画</label>
    <div class="chip-group" id="mt"><button type="button" class="chip" data-m="photo">写真</button><button type="button" class="chip" data-m="drawing">お絵描き</button><button type="button" class="chip" data-m="video">動画(15秒まで)</button><button type="button" class="chip" data-m="none">文章だけ</button></div>
    <div id="mtools"></div>
    <label class="field-label">フレーム</label>
    <div class="chip-group" id="tp">${[['none', 'なし'], ['polaroid', 'ポラロイド'], ['washi', 'マステ'], ['film', 'フィルム']].map(([v, l]) => `<button type="button" class="chip ${v === (ed ? ed.template : 'none') ? 'selected' : ''}" data-t="${v}">${l}</button>`).join('')}</div>
    <label class="field-label">本文</label>
    <textarea id="fText" maxlength="2000" placeholder="今日あったこと、なんでも">${esc(ed ? ed.text : '')}</textarea>
    <div class="toggle-row"><label class="field-label" style="margin:0;">友達に公開する</label><label class="switch"><input type="checkbox" id="fPub" ${ed ? (ed.isPublic ? 'checked' : '') : 'checked'}><span class="slider"></span></label></div>
    <div class="warn" id="fWarn" style="display:none;"></div>
    <button class="primary-btn" id="saveBtn">${ed ? '更新する' : '保存する'}</button>
    ${ed ? '<button class="small-btn" style="margin-top:10px;width:100%;" id="cancelEdit">やめる</button>' : ''}
  </div>`;
}
function mediaTool(type) {
  const box = document.getElementById('mtools'); if (!box) return;
  if (type === 'none') { pendingMedia = null; box.innerHTML = ''; return; }
  if (type === 'photo') {
    box.innerHTML = `<div class="media-tools"><input type="file" accept="image/*" id="pIn"><div id="pPrev" style="margin-top:8px;"></div></div>`;
    if (pendingMedia && pendingMedia.type === 'photo') document.getElementById('pPrev').innerHTML = `<img src="${safeSrc(pendingMedia.src)}" style="max-width:100%;max-height:160px;border-radius:8px;">`;
    document.getElementById('pIn').onchange = async (ev) => {
      const f = ev.target.files[0]; if (!f) return;
      try { const src = await shrinkImage(f); pendingMedia = { type: 'photo', src }; document.getElementById('pPrev').innerHTML = `<img src="${src}" style="max-width:100%;max-height:160px;border-radius:8px;">`; }
      catch { document.getElementById('pPrev').innerHTML = '<div class="warn" style="margin:0;">画像を読み込めませんでした。</div>'; }
    };
    return;
  }
  if (type === 'video') {
    box.innerHTML = `<div class="media-tools"><input type="file" accept="video/*" id="vIn"><div class="hint" style="margin:8px 0 0;">15秒以内・約4MBまでの動画が選べます</div><div id="vPrev" style="margin-top:8px;"></div></div>`;
    if (pendingMedia && pendingMedia.type === 'video') document.getElementById('vPrev').innerHTML = '<div class="hint" style="margin:0;">動画は設定済みです(変えるには選び直し)</div>';
    document.getElementById('vIn').onchange = (ev) => {
      const f = ev.target.files[0]; if (!f) return;
      const url = URL.createObjectURL(f), v = document.createElement('video'); v.preload = 'metadata';
      v.onloadedmetadata = () => {
        const out = document.getElementById('vPrev');
        if (v.duration > 15.5) { out.innerHTML = `<div class="warn" style="margin:0;">${v.duration.toFixed(1)}秒の動画でした。15秒以内にしてください。</div>`; pendingMedia = null; }
        else if (f.size > 4.2 * 1024 * 1024) { out.innerHTML = `<div class="warn" style="margin:0;">動画が大きすぎます(${(f.size / 1048576).toFixed(1)}MB)。アプリ内のカメラで撮るか、もっと短い・小さい動画にしてください。</div>`; pendingMedia = null; }
        else { pendingMedia = { type: 'video', blob: f }; out.innerHTML = `<video src="${url}" controls playsinline style="max-width:100%;max-height:160px;"></video>`; }
      };
      v.src = url;
    };
    return;
  }
  if (type === 'drawing') {
    box.innerHTML = `<div class="media-tools"><div class="draw-toolbar">${['#25232B', '#E8472B', '#2F4BDB', '#1F9D6B', '#F2B705', '#ffffff'].map((c) => `<div class="swatch ${c === '#25232B' ? 'selected' : ''}" data-color="${c}" style="background:${c};"></div>`).join('')}<button class="small-btn" id="clr" type="button">クリア</button></div><canvas id="pad" width="600" height="400"></canvas></div>`;
    setupPad();
  }
}
function setupPad() {
  const cv = document.getElementById('pad'), ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 600, 400);
  let on = false, last = null, color = '#25232B';
  const save = () => {
    let src = cv.toDataURL('image/png'); if (src.length > 640 * 1024) src = cv.toDataURL('image/jpeg', 0.8);
    pendingMedia = { type: 'drawing', src };
  };
  document.querySelectorAll('.swatch[data-color]').forEach((s) => s.onclick = () => { document.querySelectorAll('.swatch[data-color]').forEach((x) => x.classList.remove('selected')); s.classList.add('selected'); color = s.dataset.color; });
  document.getElementById('clr').onclick = () => { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 600, 400); save(); };
  const pos = (e) => { const r = cv.getBoundingClientRect(); const t = e.touches ? e.touches[0] : e; return { x: (t.clientX - r.left) * 600 / r.width, y: (t.clientY - r.top) * 400 / r.height }; };
  const start = (e) => { on = true; last = pos(e); e.preventDefault(); };
  const move = (e) => { if (!on) return; const p = pos(e); ctx.strokeStyle = color; ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke(); last = p; e.preventDefault(); };
  const end = () => { if (on) { on = false; save(); } };
  cv.addEventListener('mousedown', start); cv.addEventListener('mousemove', move); addEventListener('mouseup', end);
  cv.addEventListener('touchstart', start, { passive: false }); cv.addEventListener('touchmove', move, { passive: false }); cv.addEventListener('touchend', end);
  save();
}
async function saveDiary() {
  const warn = document.getElementById('fWarn'), btn = document.getElementById('saveBtn');
  const date = document.getElementById('fDate').value;
  const weather = document.querySelector('#wp .selected')?.dataset.w || '☀️';
  const template = document.querySelector('#tp .selected')?.dataset.t || 'none';
  const text = document.getElementById('fText').value.trim(), isPublic = document.getElementById('fPub').checked;
  const bad = (m) => { warn.style.display = 'block'; warn.textContent = m; };
  if (!date) return bad('日付を選んでください。');
  if (date < daysAgoStr(7) || date > dateStr()) return bad('日付は今日から7日前までです。');
  if (!text && !pendingMedia) return bad('文章か写真・絵のどちらかは入れてください。');
  if (!st.editingId && st.entries.some((e) => e.date === date)) return bad('その日はもう書いてあります。日記帳から編集できます。');
  btn.disabled = true; btn.textContent = '保存しています…';
  try {
    const saved = await db.saveEntry({ pid: meId(), ownerUid: uid(), date, weather, text, template, isPublic, media: pendingMedia });
    if (saved.isNew && isPublic) db.notifyFriends(st.me, st.friends, 'entry', `${st.me.name}さんが絵日記を書きました`).catch(() => {});
    pendingMedia = null; st.editingId = null; st.postMode = 'hub'; st.tab = 'diary'; st.diaryIndex = 0;
    renderHeader(); renderMain(); window.scrollTo(0, 0); toast('保存しました'); confetti();
  } catch (e) {
    console.error(e); btn.disabled = false; btn.textContent = st.editingId ? '更新する' : '保存する';
    bad('保存できませんでした。通信を確認して、もう一度お試しください。');
  }
}
function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['#E8472B', '#F2B705', '#1F9D6B', '#2F4BDB', '#25232B'];
  const cv = document.createElement('canvas'); cv.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:999;';
  cv.width = innerWidth; cv.height = innerHeight; document.body.appendChild(cv); const x = cv.getContext('2d');
  const ps = Array.from({ length: 50 }, () => ({ x: Math.random() * cv.width, y: -20 - Math.random() * 120, w: 6 + Math.random() * 5, h: 8 + Math.random() * 6, c: colors[Math.floor(Math.random() * 5)], vy: 2 + Math.random() * 2.5, vx: -1.5 + Math.random() * 3, r: Math.random() * 3, vr: -0.2 + Math.random() * 0.4 }));
  let f = 0; (function tick() { f++; x.clearRect(0, 0, cv.width, cv.height); let any = false;
    ps.forEach((p) => { p.x += p.vx; p.y += p.vy; p.r += p.vr; if (p.y < cv.height + 20) any = true; x.save(); x.translate(p.x, p.y); x.rotate(p.r); x.fillStyle = p.c; x.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); x.restore(); });
    if (any && f < 160) requestAnimationFrame(tick); else cv.remove(); })();
}

/* --- スナップ撮影 --- */
function viewSnap() {
  return `<button class="edit-here-btn" id="backHub" style="margin:0 0 14px;">← もどる</button><h2 class="section-title">スナップを撮る</h2>
  <p class="subtle">絵日記とは別。撮ったらそのままフィードに載ります。</p>
  <div class="card"><div class="chip-group" style="margin-bottom:8px;"><button type="button" class="chip selected" id="mPhoto">写真</button><button type="button" class="chip" id="mVideo">動画(15秒まで)</button><button type="button" class="chip" id="mFlip">カメラ切替</button></div>
  <video id="camPrev" autoplay playsinline muted style="width:100%;max-height:300px;background:#111;border-radius:8px;object-fit:cover;"></video>
  <div class="draw-toolbar" style="margin-top:8px;"><button class="small-btn" id="camStart" type="button">カメラをつける</button><button class="small-btn" id="camShot" type="button" style="display:none;">撮影</button><span id="camTimer" class="hint" style="margin:0;"></span></div>
  <div class="draw-toolbar"><span class="hint" style="margin:0;">カメラが使えないときは:</span><input type="file" accept="image/*,video/*" id="snapFile" style="width:auto;margin:0;font-size:13px;"></div>
  <div id="camRes" style="margin-top:8px;"></div>
  <input type="text" id="snapCap" maxlength="80" placeholder="ひとこと(なくてもOK)" style="margin-top:10px;">
  <button class="primary-btn" id="snapPost" disabled>投稿する</button></div>`;
}
function setupCamera() {
  let media = null, mode = 'photo', facing = 'environment', rec = null, chunks = [], tick = null, stopT = null;
  const $ = (id) => document.getElementById(id), prev = $('camPrev'), res = $('camRes'), post = $('snapPost');
  const setMedia = (m, html) => { media = m; res.innerHTML = html; post.disabled = !m; };
  $('mPhoto').onclick = () => { mode = 'photo'; $('mPhoto').classList.add('selected'); $('mVideo').classList.remove('selected'); };
  $('mVideo').onclick = () => { mode = 'video'; $('mVideo').classList.add('selected'); $('mPhoto').classList.remove('selected'); };
  const startCam = async () => {
    stopCamera();
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 960 } }, audio: true });
    } catch (e) {
      try { cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing } }); } catch (e2) { res.innerHTML = '<div class="warn" style="margin:0;">カメラが使えませんでした。ブラウザでカメラを許可するか、下のファイル選択から入れてください。</div>'; return; }
    }
    prev.srcObject = cameraStream; $('camStart').style.display = 'none'; $('camShot').style.display = 'inline-block';
  };
  $('camStart').onclick = startCam;
  $('mFlip').onclick = () => { facing = facing === 'environment' ? 'user' : 'environment'; if (cameraStream) startCam(); };
  $('camShot').onclick = () => {
    if (mode === 'photo') {
      const cv = document.createElement('canvas'), k = Math.min(1, 1000 / (prev.videoWidth || 1000));
      cv.width = Math.round((prev.videoWidth || 640) * k); cv.height = Math.round((prev.videoHeight || 480) * k);
      cv.getContext('2d').drawImage(prev, 0, 0, cv.width, cv.height);
      let q = 0.8, src = cv.toDataURL('image/jpeg', q); while (src.length > 640 * 1024 && q > 0.3) { q -= 0.1; src = cv.toDataURL('image/jpeg', q); }
      setMedia({ type: 'photo', src }, `<img src="${src}" style="max-width:100%;max-height:160px;border-radius:8px;"><div class="hint" style="margin-top:6px;">撮れました。</div>`);
      return;
    }
    if (!rec) {
      chunks = []; const mime = pickMime();
      try { rec = new MediaRecorder(cameraStream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 700000, audioBitsPerSecond: 64000 }); }
      catch { res.innerHTML = '<div class="warn" style="margin:0;">この端末では動画撮影が使えませんでした。</div>'; return; }
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        clearInterval(tick); clearTimeout(stopT); $('camTimer').textContent = '';
        const blob = new Blob(chunks, { type: rec.mimeType || 'video/webm' }); rec = null; $('camShot').textContent = '撮影';
        if (blob.size > 4.2 * 1024 * 1024) { setMedia(null, '<div class="warn" style="margin:0;">動画が大きすぎました。もう少し短く撮ってください。</div>'); return; }
        setMedia({ type: 'video', blob }, `<video src="${URL.createObjectURL(blob)}" controls playsinline style="max-width:100%;max-height:160px;"></video><div class="hint" style="margin-top:6px;">録れました。</div>`);
      };
      rec.start(); $('camShot').textContent = '■ 止める';
      let n = 0; tick = setInterval(() => { n++; $('camTimer').textContent = `録画中 ${n} / 15秒`; }, 1000);
      stopT = setTimeout(() => { if (rec && rec.state === 'recording') rec.stop(); }, 15000);
    } else if (rec.state === 'recording') rec.stop();
  };
  $('snapFile').onchange = async (ev) => {
    const f = ev.target.files[0]; if (!f) return;
    if (f.type.startsWith('image/')) { try { const src = await shrinkImage(f); setMedia({ type: 'photo', src }, `<img src="${src}" style="max-width:100%;max-height:160px;border-radius:8px;">`); } catch { res.innerHTML = '<div class="warn" style="margin:0;">画像を読めませんでした。</div>'; } return; }
    const url = URL.createObjectURL(f), v = document.createElement('video'); v.preload = 'metadata';
    v.onloadedmetadata = () => {
      if (v.duration > 15.5) setMedia(null, `<div class="warn" style="margin:0;">${v.duration.toFixed(1)}秒でした。15秒以内にしてください。</div>`);
      else if (f.size > 4.2 * 1024 * 1024) setMedia(null, '<div class="warn" style="margin:0;">動画が大きすぎます。アプリ内のカメラで撮るか、短い動画にしてください。</div>');
      else setMedia({ type: 'video', blob: f }, `<video src="${url}" controls playsinline style="max-width:100%;max-height:160px;"></video>`);
    }; v.src = url;
  };
  post.onclick = async () => {
    if (!media) return; post.disabled = true; post.textContent = '投稿しています…';
    try {
      await db.postSnap({ pid: meId(), ownerUid: uid(), media, caption: $('snapCap').value.trim() });
      db.notifyFriends(st.me, st.friends, 'snap', `${st.me.name}さんがスナップを投稿しました`).catch(() => {});
      stopCamera(); st.postMode = 'hub'; st.tab = 'feed'; st.feedMode = 'snap'; renderHeader(); renderMain(); toast('投稿しました'); confetti();
    } catch (e) { console.error(e); post.disabled = false; post.textContent = '投稿する'; res.innerHTML = '<div class="warn" style="margin:0;">投稿できませんでした。もう一度お試しください。</div>'; }
  };
}

/* ---------- 操作の結びつけ ---------- */
function bind(app) {
  const $ = (id) => document.getElementById(id), on = (id, fn) => { const e = $(id); if (e) e.onclick = fn; };
  // 日記帳
  on('prevPage', () => flipPage('prev', () => { st.diaryIndex++; }));
  on('nextPage', () => flipPage('next', () => { st.diaryIndex--; }));
  app.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => { st.editingId = b.dataset.edit; pendingMedia = null; st.tab = 'post'; renderHeader(); renderMain(); window.scrollTo(0, 0); });
  app.querySelectorAll('[data-shareme]').forEach((b) => b.onclick = () => shareLink('memoreelの絵日記を見てね'));
  // フィード
  app.querySelectorAll('[data-fm]').forEach((b) => b.onclick = () => { st.feedMode = b.dataset.fm; renderMain(); });
  app.querySelectorAll('[data-story]').forEach((b) => b.onclick = () => openStory(b.dataset.story));
  app.querySelectorAll('[data-mystory]').forEach((b) => b.onclick = () => {
    if (st.mySnaps.some((s) => Date.now() - s.createdAt < DAY)) openStory(meId());
    else { st.tab = 'post'; st.postMode = 'snap'; renderHeader(); renderMain(); }
  });
  app.querySelectorAll('[data-friend]').forEach((b) => b.onclick = () => { st.viewing = b.dataset.friend; st.fView = 'grid'; st.fIndex = 0; st.tab = 'feed'; renderHeader(); renderMain(); window.scrollTo(0, 0); });
  app.querySelectorAll('[data-gofriends]').forEach((b) => b.onclick = () => goTab('friends'));
  app.querySelectorAll('[data-like]').forEach((b) => b.onclick = async () => {
    const [col, id] = b.dataset.like.split('|'), want = !b.classList.contains('liked');
    b.classList.toggle('liked', want); const sp = b.querySelector('span'); sp.textContent = Math.max(0, +sp.textContent + (want ? 1 : -1));
    b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); if (want && navigator.vibrate) try { navigator.vibrate(12); } catch {}
    try { await db.toggleLike(col, id, uid(), want); } catch (e) { console.error(e); b.classList.toggle('liked', !want); toast('操作できませんでした'); }
  });
  app.querySelectorAll('[data-comment]').forEach((b) => b.onclick = () => openComments(...b.dataset.comment.split('|')));
  app.querySelectorAll('[data-sharepost]').forEach((b) => b.onclick = () => shareLink('memoreelで見てみて'));
  app.querySelectorAll('[data-vload]').forEach((b) => b.onclick = () => loadVideo(b));
  // 友達プロフィール
  on('backToFeed', () => { st.viewing = null; renderMain(); });
  on('bellBtn', async () => {
    const f = st.friends.find((x) => otherOf(x) === st.viewing); if (!f) return;
    const now = !(f.notify && f.notify[meId()] === false);
    try { await db.setNotify(f.id, meId(), !now); toast(!now ? `${nameOf(st.viewing)}の投稿を通知します` : '通知をオフにしました'); } catch { toast('変更できませんでした'); }
  });
  app.querySelectorAll('[data-pv]').forEach((b) => b.onclick = () => { st.fView = b.dataset.pv; renderMain(); });
  app.querySelectorAll('[data-gopen]').forEach((b) => b.onclick = () => { st.fIndex = +b.dataset.gopen; st.fView = 'book'; renderMain(); });
  on('prevFP', () => flipPage('prev', () => { st.fIndex++; }));
  on('nextFP', () => flipPage('next', () => { st.fIndex--; }));
  // 友だち
  on('backFeed', () => goTab('feed'));
  const doSearch = async () => {
    const q = $('sq').value.trim().replace(/^@/, ''); searchResult = null; searchMsg = '';
    if (!q) return;
    try {
      const p = await db.findByHandle(q);
      if (!p) searchMsg = 'そのIDの人は見つかりませんでした。';
      else if (p.id === meId() || p.ownerUid === uid()) searchMsg = 'これは自分のアカウントです。';
      else if (st.friends.some((f) => f.members.includes(p.id))) searchMsg = 'すでに友達か、申請中です。';
      else searchResult = p;
    } catch { searchMsg = '検索できませんでした。'; }
    renderMain();
  };
  on('sgo', doSearch);
  const sq = $('sq'); if (sq) sq.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) doSearch(); });
  app.querySelectorAll('[data-req]').forEach((b) => b.onclick = async () => {
    try { await db.requestFriend(st.me, searchResult); toast('申請しました'); searchResult = null; searchMsg = ''; } catch (e) { searchMsg = e.message === 'exists' ? 'すでに申請済みか、友達です。' : '申請できませんでした。'; }
    renderMain();
  });
  app.querySelectorAll('[data-acc]').forEach((b) => b.onclick = async () => {
    const f = st.friends.find((x) => x.id === b.dataset.acc); try { await db.acceptFriend(f, st.me); toast('友達になりました'); } catch { toast('承認できませんでした'); }
  });
  app.querySelectorAll('[data-del]').forEach((b) => b.onclick = async () => { try { await db.removeFriend(b.dataset.del); } catch { toast('できませんでした'); } });
  // 投稿
  on('hubDiary', () => { st.postMode = 'diary'; pendingMedia = null; renderMain(); initDiaryForm(); });
  on('hubSnap', () => { st.postMode = 'snap'; renderMain(); setupCamera(); });
  on('backHub', () => { stopCamera(); st.postMode = 'hub'; st.editingId = null; pendingMedia = null; renderMain(); });
  if ($('saveBtn')) initDiaryForm();
  if ($('camStart')) setupCamera();
}
function initDiaryForm() {
  const $ = (id) => document.getElementById(id); if (!$('saveBtn')) return;
  $('wp').onclick = (e) => { const w = e.target.closest('button'); if (!w) return; document.querySelectorAll('#wp button').forEach((x) => x.classList.remove('selected')); w.classList.add('selected'); };
  $('tp').onclick = (e) => { const t = e.target.closest('.chip'); if (!t) return; document.querySelectorAll('#tp .chip').forEach((x) => x.classList.remove('selected')); t.classList.add('selected'); };
  $('mt').onclick = (e) => { const m = e.target.closest('.chip'); if (!m) return; document.querySelectorAll('#mt .chip').forEach((x) => x.classList.remove('selected')); m.classList.add('selected'); if (m.dataset.m !== 'photo' && m.dataset.m !== 'video') pendingMedia = m.dataset.m === 'none' ? null : pendingMedia; mediaTool(m.dataset.m); };
  const ed = st.editingId ? st.entries.find((x) => x.id === st.editingId) : null;
  const init = ed && ed.media ? (ed.media.type === 'drawing' ? 'photo' : ed.media.type) : 'none';
  const b = document.querySelector(`#mt [data-m="${init}"]`); if (b) { b.classList.add('selected'); mediaTool(init); }
  $('saveBtn').onclick = saveDiary;
  const c = $('cancelEdit'); if (c) c.onclick = () => { st.editingId = null; pendingMedia = null; renderMain(); };
}
function bindAfterRender() {}

/* ---------- 動画の読み込み ---------- */
async function loadVideo(btn) {
  let m; try { m = JSON.parse(btn.dataset.vload); } catch { return; }
  btn.textContent = '読み込み中…'; btn.disabled = true;
  try {
    const url = await db.videoUrl(m);
    const v = document.createElement('video'); v.src = url; v.controls = true; v.autoplay = true; v.playsInline = true; v.style.cssText = 'width:100%;max-height:300px;border-radius:12px;background:#000;';
    btn.replaceWith(v);
  } catch (e) { console.error(e); btn.disabled = false; btn.textContent = '読み込めませんでした。もう一度タップ'; }
}

/* ---------- 共有 ---------- */
async function shareLink(text) {
  const url = location.href.split('#')[0];
  if (navigator.share) { try { await navigator.share({ title: 'memoreel', text, url }); } catch {} return; }
  try { await navigator.clipboard.writeText(url); toast('リンクをコピーしました'); } catch { toast('共有はスマホのブラウザで使えます'); }
}

/* ---------- シート(コメント・通知・メニュー) ---------- */
function openSheet(build) {
  const bg = document.createElement('div'); bg.className = 'overlay sheet-bg';
  const close = () => { bg.remove(); if (bg._un) bg._un(); };
  bg.addEventListener('click', close);
  document.body.appendChild(bg);
  build(bg, close);
  return close;
}
function sheetShell(bg, title, inner) {
  bg.innerHTML = `<div class="sheet"><div class="sheet-grab"></div><h3>${title}</h3>${inner}</div>`;
  bg.querySelector('.sheet').addEventListener('click', (e) => e.stopPropagation());
}
function openComments(col, id) {
  openSheet((bg) => {
    let list = [];
    const draw = () => {
      const keep = bg.querySelector('#cin') ? bg.querySelector('#cin').value : '';
      sheetShell(bg, 'コメント', `<div class="sheet-list tall">${list.length ? list.map((c) => `<div class="cmt">${avatar(c)}<div><b>${esc(c.name)}</b><br>${esc(c.text)}</div></div>`).join('') : '<div class="sheet-empty">まだコメントはありません</div>'}</div>
        <div class="sheet-form"><input type="text" id="cin" maxlength="200" placeholder="コメントする"><button id="csend">送信</button></div>`);
      const i = bg.querySelector('#cin'); i.value = keep;
      const send = async () => { const v = i.value.trim(); if (!v) return; i.value = ''; try { await db.addComment(col, id, { pid: meId(), ownerUid: uid(), name: st.me.name, color: st.me.color, text: v }); } catch { toast('送れませんでした'); } };
      bg.querySelector('#csend').onclick = send;
      i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) send(); });
      const l = bg.querySelector('.sheet-list'); l.scrollTop = l.scrollHeight;
    };
    draw();
    bg._un = db.watchComments(col, id, (r) => { list = r; draw(); });
  });
}
function openNotifs() {
  openSheet(async (bg, close) => {
    const inc = st.friends.filter((f) => f.status === 'pending' && f.requesterPid !== meId());
    const rows = [
      ...inc.map((f) => ({ t: 'req', f, at: f.createdAt })),
      ...st.notifs.map((n) => ({ t: 'n', n, at: n.createdAt })),
    ].sort((a, b) => b.at - a.at);
    sheetShell(bg, '通知', `<div class="sheet-list tall" style="padding-bottom:12px;">${rows.length ? rows.map((r) => r.t === 'req'
      ? `<div class="notif unread"><div style="flex:1;">${esc(nameOf(otherOf(r.f)))}さんからフレンド申請<small>${timeAgo(r.f.createdAt)}</small></div><button class="mini pri" data-g="req">見る</button></div>`
      : `<div class="notif ${r.n.read ? '' : 'unread'}"><div>${esc(r.n.text)}<small>${timeAgo(r.n.createdAt)}</small></div></div>`).join('') : '<div class="sheet-empty">通知はまだありません</div>'}</div>`);
    bg.querySelectorAll('[data-g="req"]').forEach((b) => b.onclick = () => { close(); goTab('friends'); });
    for (const n of st.notifs) if (!n.read) db.markRead(n.id).catch(() => {});
  });
}
function openMenu() {
  openSheet((bg, close) => {
    sheetShell(bg, 'アカウント', `<div class="sheet-list tall" style="padding-bottom:10px;">
      ${st.profiles.map((p) => `<button class="menu-item" data-sw="${esc(p.id)}">${avatar(p)}<span>${esc(p.name)}<small>@${esc(p.handle)}</small></span>${p.id === meId() ? '<span class="check">✓</span>' : ''}</button>`).join('')}
      ${st.profiles.length < MAX_PROFILES ? `<button class="menu-item" id="mNew">＋ 新しいアカウントを作る(あと${MAX_PROFILES - st.profiles.length}つ)</button>` : ''}
      <button class="menu-item" id="mFr">友だち${pendingForMe() ? `(申請${pendingForMe()}件)` : ''}</button>
      <button class="menu-item" id="mEdit">プロフィールを編集</button>
      <button class="menu-item" id="mOut">ログアウト</button></div>`);
    bg.querySelectorAll('[data-sw]').forEach((b) => b.onclick = () => { close(); const p = st.profiles.find((x) => x.id === b.dataset.sw); if (p && p.id !== meId()) { st.me = p; startSession(); } });
    bg.querySelector('#mNew')?.addEventListener('click', () => { close(); st.phase = 'newprofile'; stopCamera(); renderNewProfile(false); });
    bg.querySelector('#mFr').onclick = () => { close(); goTab('friends'); };
    bg.querySelector('#mEdit').onclick = () => { close(); editProfile(); };
    bg.querySelector('#mOut').onclick = () => { close(); stopCamera(); db.auth.signOut(); };
  });
}
function editProfile() {
  openSheet((bg, close) => {
    let color = st.me.color;
    sheetShell(bg, 'プロフィールを編集', `<div class="sheet-list tall" style="padding-bottom:12px;"><label class="field-label">表示名</label><input type="text" id="en" maxlength="16" value="${esc(st.me.name)}">
      <label class="field-label">アイコンの色</label><div class="colors" id="ec">${COLORS.map((c) => `<div class="swatch ${c === color ? 'selected' : ''}" data-c="${c}" style="background:${c};"></div>`).join('')}</div>
      <label class="field-label">ひとこと</label><input type="text" id="eb" maxlength="80" value="${esc(st.me.bio || '')}"><button class="btn pri" id="es">保存する</button></div>`);
    bg.querySelector('#ec').onclick = (e) => { const c = e.target.dataset.c; if (!c) return; color = c; bg.querySelectorAll('#ec .swatch').forEach((x) => x.classList.toggle('selected', x.dataset.c === c)); };
    bg.querySelector('#es').onclick = async () => {
      const name = bg.querySelector('#en').value.trim(); if (!name) return;
      try { await db.updateProfile(st.me.id, { name, color, bio: bg.querySelector('#eb').value.trim() }); Object.assign(st.me, { name, color, bio: bg.querySelector('#eb').value.trim() }); close(); renderHeader(); renderMain(); toast('保存しました'); } catch { toast('保存できませんでした'); }
    };
  });
}

/* ---------- ストーリー表示 ---------- */
function openStory(pid) {
  const owner = pid === meId() ? st.me : st.fprof[pid];
  const src = pid === meId() ? st.mySnaps : st.fSnaps[pid] || [];
  const items = src.filter((s) => Date.now() - s.createdAt < DAY).sort((a, b) => a.createdAt - b.createdAt);
  if (!items.length || !owner) return;
  let i = 0; const ov = document.createElement('div'); ov.className = 'overlay viewer'; document.body.appendChild(ov);
  const close = () => { clearTimeout(viewerTimer); ov.remove(); if (pid !== meId()) st.seen[pid] = true; renderMain(); };
  const show = async () => {
    clearTimeout(viewerTimer);
    if (i >= items.length) return close();
    const it = items[i]; let inner = '';
    if (it.media && it.media.type === 'video') inner = '<div class="loading" style="color:#fff;">読み込み中…</div>';
    else inner = `<img src="${safeSrc(it.media && it.media.src)}" alt="">`;
    ov.innerHTML = `<div class="viewer-inner"><div class="vstage" id="vst">${inner}</div>
      <div class="vbars">${items.map((_, k) => `<div class="vbar ${k < i ? 'done' : k === i ? 'run' : ''}"><i></i></div>`).join('')}</div>
      <div class="vhead">${avatar(owner)}<span>${esc(owner.name)} <small>${timeAgo(it.createdAt)}</small></span><button class="vclose" id="vx">×</button></div>
      ${it.caption ? `<div class="vcap">${esc(it.caption)}</div>` : ''}<div class="vtap l" id="vp"></div><div class="vtap r" id="vn"></div></div>`;
    ov.querySelector('#vx').onclick = close; ov.querySelector('#vp').onclick = () => { i = Math.max(0, i - 1); show(); }; ov.querySelector('#vn').onclick = () => { i++; show(); };
    viewerTimer = setTimeout(() => { i++; show(); }, 5000);
    if (it.media && it.media.type === 'video') {
      try { const url = await db.videoUrl(it.media); const st0 = ov.querySelector('#vst'); if (!st0 || items[i] !== it) return; st0.innerHTML = `<video src="${url}" autoplay playsinline></video>`; clearTimeout(viewerTimer); const v = st0.querySelector('video'); v.onended = () => { i++; show(); }; viewerTimer = setTimeout(() => { i++; show(); }, 16000); } catch { /* 次へ */ }
    }
  };
  show();
}

/* ---------- 起動(デモモードのときだけ見本データを入れる) ---------- */
if (demoMode) {
  import('./demo.js').then((m) => m.seedWorld(S, db)).catch((e) => console.error(e));
}
