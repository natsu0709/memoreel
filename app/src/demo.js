// デモモード用: 見本の友達と投稿を入れる(本番のFirebaseでは使われません)
import { dateStr, daysAgoStr, dateTsOf } from './db.js';
function art(i) {
  const W = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500">';
  const sc = [
    '<rect width="400" height="500" fill="#FFB36B"/><circle cx="270" cy="230" r="70" fill="#FFE08A"/><path d="M0 330Q120 250 230 330T400 300V500H0z" fill="#7A2E4F"/>',
    '<rect width="400" height="500" fill="#6E86A8"/><g stroke="#DCE8F7" stroke-width="3"><path d="M60 260v50M130 330v60M200 280v70M270 350v50"/></g>',
    '<rect width="400" height="500" fill="#BDE4FF"/><rect y="290" width="400" height="210" fill="#2F7DD1"/><circle cx="300" cy="120" r="45" fill="#FFF3B0"/>',
    '<rect width="400" height="500" fill="#1B1F4A"/><g fill="#0E1030"><rect x="20" y="250" width="70" height="250"/><rect x="100" y="190" width="80" height="310"/></g><circle cx="310" cy="90" r="36" fill="#FFF3B0"/>',
  ];
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(W + sc[i % sc.length] + '</svg>');
}
export async function seedWorld(S) {
  const people = [
    { id: 'p_mizuki', handle: 'mizuki', name: 'みずき', color: '#2F4BDB', bio: '大学2年。サークルと水族館が好き。' },
    { id: 'p_sora', handle: 'sora_bike', name: 'そら', color: '#E8892B', bio: '自転車とバイトの毎日。' },
    { id: 'p_tsumugi', handle: 'tsumugi', name: 'つむぎ', color: '#1F9D6B', bio: '課題と夜ふかし。' },
  ];
  for (const p of people) {
    await S.set('profiles/' + p.id, { ownerUid: 'u_' + p.id, handle: p.handle, name: p.name, color: p.color, bio: p.bio, createdAt: 1 });
    await S.set('handles/' + p.handle, { pid: p.id, ownerUid: 'u_' + p.id });
  }
  const txt = ['サークルの新歓準備で一日バタバタ。夜は先輩の奢りでラーメン。', '朝から自転車で遠出。河川敷でお弁当を食べた。', '課題に追われる1日。絵日記を描く元気だけは残しておきたい。'];
  people.forEach((p, k) => {
    [0, 1, 3].forEach((d, j) => {
      const date = daysAgoStr(d + k);
      S.set(`entries/${p.id}_${date}`, { pid: p.id, ownerUid: 'u_' + p.id, date, dateTs: dateTsOf(date), weather: ['☀️', '⛅', '🌧️'][j], text: j === 0 ? txt[k] : '', template: 'none', isPublic: true, media: { type: 'photo', src: art(k + j) }, createdAt: Date.now() - j * 1000, editedAt: null, likedBy: [] });
    });
    S.set('snaps/s_' + p.id, { pid: p.id, ownerUid: 'u_' + p.id, media: { type: 'photo', src: art(k + 2) }, caption: ['学食のラーメン、今日は当たり', '河川敷、風が気持ちいい', ''][k], createdAt: Date.now() - (k + 1) * 3600000, likedBy: [] });
  });
  window.__demoFriends = async (me) => {
    for (const p of people.slice(0, 2)) await S.set('friends/' + [me.id, p.id].sort().join('_'), { members: [me.id, p.id], ownerUids: [me.ownerUid, 'u_' + p.id], requesterPid: p.id, requesterUid: 'u_' + p.id, status: p.id === 'p_mizuki' ? 'accepted' : 'pending', notify: { [me.id]: true, [p.id]: true }, createdAt: Date.now() });
  };
}
