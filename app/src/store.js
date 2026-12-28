// データ保存の土台。Firestore版とメモリ版(デモ・テスト用)を同じ形で用意する。
import { initializeApp } from 'firebase/app';
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, collection, query, where,
  getDocs, onSnapshot, limit as qLimit, arrayUnion, arrayRemove, runTransaction,
} from 'firebase/firestore';
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup,
  createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut,
} from 'firebase/auth';

const seg = (p) => p.split('/');

export function firebaseStore(config) {
  const app = initializeApp(config);
  const fs = getFirestore(app);
  const auth = getAuth(app);
  const D = (p) => doc(fs, ...seg(p));
  const C = (p) => collection(fs, ...seg(p));
  const obj = (s) => ({ id: s.id, ...s.data() });
  const mk = (c, f = [], o = {}) =>
    query(C(c), ...f.map(([k, op, v]) => where(k, op, v)), ...(o.limit ? [qLimit(o.limit)] : []));
  const user = (u) => (u ? { uid: u.uid, email: u.email, name: u.displayName || '' } : null);
  return {
    kind: 'firebase',
    async get(p) { const s = await getDoc(D(p)); return s.exists() ? obj(s) : null; },
    async set(p, d) { await setDoc(D(p), d); },
    async update(p, d) { await updateDoc(D(p), d); },
    async create(p, d) {
      await runTransaction(fs, async (t) => {
        if ((await t.get(D(p))).exists()) throw new Error('exists');
        t.set(D(p), d);
      });
    },
    async del(p) { await deleteDoc(D(p)); },
    async query(c, f, o) { return (await getDocs(mk(c, f, o))).docs.map(obj); },
    watch(c, f, cb) {
      return onSnapshot(mk(c, f), (s) => cb(s.docs.map(obj)), (e) => console.error('watch', c, e));
    },
    async arrayToggle(p, field, val, on) {
      await updateDoc(D(p), { [field]: on ? arrayUnion(val) : arrayRemove(val) });
    },
    auth: {
      onChange: (cb) => onAuthStateChanged(auth, (u) => cb(user(u))),
      google: async () => { await signInWithPopup(auth, new GoogleAuthProvider()); },
      signUp: async (e, pw) => { await createUserWithEmailAndPassword(auth, e, pw); },
      signIn: async (e, pw) => { await signInWithEmailAndPassword(auth, e, pw); },
      signOut: () => signOut(auth),
    },
  };
}

// ---- メモリ版: 設定が空のとき(デモモード)や自動テストで使う ----
export function memoryStore() {
  const data = new Map();
  const watchers = new Set();
  let me = null; const authCbs = new Set();
  const clone = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
  const inCol = (c) => [...data.entries()].filter(([k]) => k.startsWith(c + '/') && !k.slice(c.length + 1).includes('/'));
  const match = (d, [k, op, v]) => {
    const x = d[k];
    if (op === '==') return x === v;
    if (op === 'array-contains') return Array.isArray(x) && x.includes(v);
    if (op === 'in') return v.includes(x);
    return false;
  };
  const run = (c, f = [], o = {}) => {
    let r = inCol(c).map(([k, v]) => ({ id: k.split('/').pop(), ...clone(v) })).filter((d) => f.every((x) => match(d, x)));
    if (o.limit) r = r.slice(0, o.limit);
    return r;
  };
  const poke = () => watchers.forEach((w) => w());
  return {
    kind: 'memory',
    async get(p) { const v = data.get(p); return v ? { id: p.split('/').pop(), ...clone(v) } : null; },
    async set(p, d) { data.set(p, clone(d)); poke(); },
    async update(p, d) {
      const cur = data.get(p); if (!cur) throw new Error('not-found');
      const n = { ...cur };
      for (const [k, v] of Object.entries(d)) {
        if (k.includes('.')) { const [a, b] = k.split('.'); n[a] = { ...(n[a] || {}), [b]: v }; } else n[k] = v;
      }
      data.set(p, clone(n)); poke();
    },
    async create(p, d) { if (data.has(p)) throw new Error('exists'); data.set(p, clone(d)); poke(); },
    async del(p) { data.delete(p); poke(); },
    async query(c, f, o) { return run(c, f, o); },
    watch(c, f, cb) {
      let last = '';
      const fire = () => { const r = run(c, f); const s = JSON.stringify(r); if (s !== last) { last = s; cb(r); } };
      watchers.add(fire); setTimeout(fire, 0);
      return () => watchers.delete(fire);
    },
    async arrayToggle(p, field, val, on) {
      const cur = data.get(p); const a = new Set(cur[field] || []);
      on ? a.add(val) : a.delete(val);
      data.set(p, { ...cur, [field]: [...a] }); poke();
    },
    auth: {
      onChange: (cb) => { authCbs.add(cb); setTimeout(() => cb(me), 0); return () => authCbs.delete(cb); },
      google: async () => { me = { uid: 'u_demo', email: 'demo@example.com', name: 'デモ' }; authCbs.forEach((c) => c(me)); },
      signUp: async (e) => { me = { uid: 'u_' + e, email: e, name: '' }; authCbs.forEach((c) => c(me)); },
      signIn: async (e) => { me = { uid: 'u_' + e, email: e, name: '' }; authCbs.forEach((c) => c(me)); },
      signOut: async () => { me = null; authCbs.forEach((c) => c(me)); },
    },
    _raw: data,
  };
}
