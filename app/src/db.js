// アプリのデータ操作(保存先に依存しない部分)。S は store.js のどちらかの実装。
const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const MAX_PROFILES = 3;
export const CHUNK = 600 * 1024; // 動画は600KBずつ分けて保存(1ドキュメント1MiB制限のため)

export function pad(n) { return String(n).padStart(2, '0'); }
export function dateStr(d = new Date()) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
export function daysAgoStr(n) { const d = new Date(); d.setDate(d.getDate() - n); return dateStr(d); }
export const dateTsOf = (s) => new Date(s + 'T12:00:00').getTime();

const b64 = (buf) => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };

export function makeDb(S) {
  const cache = new Map();
  const videoUrls = new Map();
  const db = {
    S,
    auth: S.auth,

    /* --- プロフィール(1ユーザーに最大3つ) --- */
    async listProfiles(uid) {
      const r = await S.query('profiles', [['ownerUid', '==', uid]]);
      r.sort((a, b) => a.createdAt - b.createdAt);
      r.forEach((p) => cache.set(p.id, p));
      return r;
    },
    async createProfile(uid, { handle, name, color, bio = '' }) {
      handle = handle.toLowerCase();
      if (!/^[a-z0-9_]{3,15}$/.test(handle)) throw new Error('bad-handle');
      const mine = await S.query('profiles', [['ownerUid', '==', uid]]);
      if (mine.length >= MAX_PROFILES) throw new Error('too-many');
      const pid = rid();
      try { await S.create('handles/' + handle, { pid, ownerUid: uid }); } catch (e) { throw new Error('handle-taken'); }
      const p = { ownerUid: uid, handle, name: name.trim() || handle, color, bio, createdAt: Date.now() };
      await S.set('profiles/' + pid, p);
      const full = { id: pid, ...p }; cache.set(pid, full); return full;
    },
    async updateProfile(pid, patch) {
      const ok = {}; for (const k of ['name', 'color', 'bio']) if (k in patch) ok[k] = patch[k];
      await S.update('profiles/' + pid, ok);
      cache.set(pid, { ...cache.get(pid), ...ok });
    },
    async getProfile(pid) {
      if (cache.has(pid)) return cache.get(pid);
      const p = await S.get('profiles/' + pid); if (p) cache.set(pid, p); return p;
    },
    async findByHandle(h) {
      const x = await S.get('handles/' + h.toLowerCase().replace(/^@/, ''));
      return x ? db.getProfile(x.pid) : null;
    },

    /* --- 絵日記 --- */
    entryId: (pid, date) => `${pid}_${date}`,
    async prepareMedia(media, ownerUid) {
      if (!media) return null;
      if (media.type === 'video' && media.blob) {
        const buf = await media.blob.arrayBuffer();
        const n = Math.max(1, Math.ceil(buf.byteLength / CHUNK));
        const mid = rid();
        for (let i = 0; i < n; i++) {
          await S.set(`mediaChunks/${mid}_${i}`, { ownerUid, data: b64(buf.slice(i * CHUNK, (i + 1) * CHUNK)) });
        }
        return { type: 'video', mid, n, mime: media.blob.type || 'video/webm' };
      }
      if (media.blob) delete media.blob;
      return media;
    },
    async videoUrl(media) {
      if (videoUrls.has(media.mid)) return videoUrls.get(media.mid);
      const parts = [];
      for (let i = 0; i < media.n; i++) {
        const c = await S.get(`mediaChunks/${media.mid}_${i}`);
        const bin = atob(c.data); const u = new Uint8Array(bin.length);
        for (let k = 0; k < bin.length; k++) u[k] = bin.charCodeAt(k);
        parts.push(u);
      }
      const url = URL.createObjectURL(new Blob(parts, { type: media.mime || 'video/webm' }));
      videoUrls.set(media.mid, url); return url;
    },
    async saveEntry(e) {
      const id = db.entryId(e.pid, e.date);
      const old = await S.get('entries/' + id);
      const media = await db.prepareMedia(e.media, e.ownerUid);
      const doc = {
        pid: e.pid, ownerUid: e.ownerUid, date: e.date, dateTs: dateTsOf(e.date),
        weather: e.weather, text: e.text, template: e.template || 'none', isPublic: !!e.isPublic,
        media: media || null, createdAt: old ? old.createdAt : Date.now(),
        editedAt: old ? Date.now() : null, likedBy: old ? old.likedBy || [] : [],
      };
      await S.set('entries/' + id, doc);
      return { id, ...doc, isNew: !old };
    },
    watchOwnEntries: (pid, uid, cb) => S.watch('entries', [['pid', '==', pid], ['ownerUid', '==', uid]], cb),
    watchPublicEntries: (pid, cb) => S.watch('entries', [['pid', '==', pid], ['isPublic', '==', true]], cb),

    /* --- スナップ --- */
    async postSnap({ pid, ownerUid, media, caption }) {
      const m = await db.prepareMedia(media, ownerUid);
      const id = rid();
      await S.set('snaps/' + id, { pid, ownerUid, media: m, caption: caption || '', createdAt: Date.now(), likedBy: [] });
      return id;
    },
    watchSnaps: (pid, cb) => S.watch('snaps', [['pid', '==', pid]], cb),

    /* --- 友達 --- */
    pairId: (a, b) => [a, b].sort().join('_'),
    watchFriends: (pid, cb) => S.watch('friends', [['members', 'array-contains', pid]], cb),
    async requestFriend(me, other) {
      if (me.id === other.id) throw new Error('self');
      if (me.ownerUid === other.ownerUid) throw new Error('same-owner');
      try {
        await S.create('friends/' + db.pairId(me.id, other.id), {
          members: [me.id, other.id], ownerUids: [me.ownerUid, other.ownerUid],
          requesterPid: me.id, requesterUid: me.ownerUid, status: 'pending',
          notify: { [me.id]: true, [other.id]: true }, createdAt: Date.now(),
        });
      } catch (e) { throw new Error('exists'); }
      await db.sendNotif({ toProfile: other, from: me, type: 'request', text: `${me.name}さんからフレンド申請が届きました` });
    },
    async acceptFriend(f, me) {
      await S.update('friends/' + f.id, { status: 'accepted' });
      const other = await db.getProfile(f.members.find((m) => m !== me.id));
      if (other) await db.sendNotif({ toProfile: other, from: me, type: 'accepted', text: `${me.name}さんとフレンドになりました` });
    },
    removeFriend: (id) => S.del('friends/' + id),
    setNotify: (id, myPid, on) => S.update('friends/' + id, { ['notify.' + myPid]: on }),

    /* --- いいね・コメント --- */
    toggleLike: (col, id, uid, on) => S.arrayToggle(`${col}/${id}`, 'likedBy', uid, on),
    watchComments: (col, id, cb) => S.watch(`${col}/${id}/comments`, [], (r) => cb(r.sort((a, b) => a.createdAt - b.createdAt))),
    addComment: (col, id, c) => S.set(`${col}/${id}/comments/${rid()}`, { ...c, createdAt: Date.now() }),

    /* --- アプリ内通知 --- */
    watchNotifs: (pid, uid, cb) => S.watch('notifs', [['toPid', '==', pid], ['toUid', '==', uid]], (r) => cb(r.sort((a, b) => b.createdAt - a.createdAt))),
    markRead: (id) => S.update('notifs/' + id, { read: true }),
    async sendNotif({ toProfile, from, type, text }) {
      await S.set('notifs/' + rid(), {
        toPid: toProfile.id, toUid: toProfile.ownerUid, fromPid: from.id, fromUid: from.ownerUid,
        fromName: from.name, type, text, createdAt: Date.now(), read: false,
      });
    },
    // 投稿したとき、通知をオンにしている友達に知らせる
    async notifyFriends(me, friends, type, text) {
      for (const f of friends) {
        if (f.status !== 'accepted') continue;
        const otherId = f.members.find((m) => m !== me.id);
        if (f.notify && f.notify[otherId] === false) continue;
        const other = await db.getProfile(otherId);
        if (other) await db.sendNotif({ toProfile: other, from: me, type, text });
      }
    },
  };
  return db;
}
