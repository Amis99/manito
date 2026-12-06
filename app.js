import * as fb from './vendor/firebase.js';
import { firebaseConfig } from './firebase-config.js';

/* ───────────── 기본 설정 ───────────── */
const $app = document.getElementById('app');
const $modal = document.getElementById('modal');
const $toast = document.getElementById('toast');
const $meBtn = document.getElementById('meBtn');
const $menu = document.getElementById('menu');

const isLocalHost = ['localhost', '127.0.0.1'].includes(location.hostname);
const useEmulator = isLocalHost && new URLSearchParams(location.search).has('emulator');
const configured = useEmulator || Boolean(firebaseConfig.apiKey && firebaseConfig.projectId);
// 방 목록을 두기 전(12/5 아침)에 참가한 「국어농장 강사 소통방」 — 그때 참가한 사람의 방 목록에 이 방을 넣어 준다
const LEGACY_ROOM_ID = (useEmulator && new URLSearchParams(location.search).get('room')) || 'JsRfm2NmrrDl7xGYRT6p';
const ROOM_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

const PAPERS = [
  ['cream', '줄노트'], ['pink', '핑크체크'], ['xmas', '크리스마스'], ['snow', '눈꽃'],
  ['sky', '하늘구름'], ['cherry', '벚꽃'], ['night', '별밤'], ['kraft', '크라프트'], ['mint', '민트도트'],
];
const FONTS = [['gaegu', '개구체'], ['pen', '나눔손글씨 펜'], ['melody', '하이멜로디'], ['gamja', '감자꽃'], ['dodum', '고운돋움']];
const PAPER_IDS = PAPERS.map(p => p[0]);
const FONT_IDS = FONTS.map(f => f[0]);
const AVATAR_COLORS = ['#ffd6dc', '#ffe8c2', '#d9f2e3', '#dbe8ff', '#efdcff', '#fff1b8', '#ffd9c7', '#d2f1f4'];
const CODE_DOMAIN = 'manito-code.example.com';      // 옛 입장 코드 계정 — 이 주소로 로그인된 기기는 로그아웃시킨다
const NAME_DOMAIN = 'member.manito.example.com';    // 카톡 대화명 계정
const MAX_IMAGE_CHARS = 900000;
// 기기 시계와 서버 시계 차이를 감안한 여유(로컬 에뮬레이터 테스트 때만 짧게)
const SKEW_MS = useEmulator ? 1500 : 15000;
const MIN_LEAD_MS = useEmulator ? 5000 : 60000;

let app, auth, db;
let quietAuth = false;
const S = {
  user: null, authReady: false, myRooms: null,
  roomId: null, room: null, me: undefined, count: null, priv: undefined, guess: undefined,
  toMsgs: [], fromMsgs: [], tab: 'to', results: null, resultsP: null, unsub: [], timer: null, phase: null,
  myDiary: undefined, diaryCache: {}, diaryById: {},
};
const MAX_MEMBERS = 490;

/* ───────────── 유틸 ───────────── */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const randomString = (len, chars) => {
  const buf = new Uint32Array(len); crypto.getRandomValues(buf);
  return Array.from(buf, n => chars[n % chars.length]).join('');
};
const normName = (v) => String(v || '').normalize('NFC').trim().replace(/\s+/g, ' ');
async function sha256Hex(text) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
}
// 대화명 → 로그인용 계정 주소(대화명 하나에 계정 하나 · 영문 대소문자는 같게 본다)
async function nameEmail(name) {
  return `m${(await sha256Hex(normName(name).toLowerCase())).slice(0, 40)}@${NAME_DOMAIN}`;
}
// 방 비밀번호 → 참가 열쇠. 보안 규칙이 rooms/{방}/gate/{열쇠} 문서가 있는지로 비밀번호를 확인한다
const roomKey = (roomId, pw) => sha256Hex(`${roomId}:${String(pw).trim()}`);
const savedRoomPw = (roomId) => lsGet(`manito.roompw.${roomId}`, '');
// Firebase 는 6자 이상만 받아서, 사람이 정한 비밀번호(4자 이상) 앞에 글자를 붙여 쓴다
const realPw = (pw) => `manito:${pw}`;
const getStoredName = () => { try { return localStorage.getItem('manito.name') || ''; } catch { return ''; } };
const setStoredName = (n) => { try { localStorage.setItem('manito.name', n); } catch { /* 저장 불가 환경 */ } };
const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 무시 */ } };

const toDate = (ts) => (ts && typeof ts.toDate === 'function') ? ts.toDate() : (ts instanceof Date ? ts : null);
const fmtDate = (d) => d ? d.toLocaleString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '';
const fmtShort = (d) => d ? d.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
const pad = (n) => String(n).padStart(2, '0');
const toLocalInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const fromLocalInput = (v) => { const d = new Date(v); return isNaN(d) ? null : d; };
function remain(ms) {
  if (ms <= 0) return '0분';
  const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return [d && `${d}일`, h && `${h}시간`, `${mm}분`].filter(Boolean).join(' ');
}
function avatar(name, uid) {
  let h = 0; for (const c of uid || name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const ch = [...(name || '?')][0];
  return `<span class="avatar" style="background:${AVATAR_COLORS[h % AVATAR_COLORS.length]}">${esc(ch)}</span>`;
}
const ICONS = {
  copy: '<rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6.5A2.5 2.5 0 0 1 7.5 4H15"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/>',
  pen: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  gift: '<rect x="3.5" y="8.5" width="17" height="4" rx="1"/><path d="M5 12.5V20h14v-7.5M12 8.5V20"/><path d="M12 8.5c-1.4-3-5-3.6-5-1.2 0 1.2 2.5 1.2 5 1.2zm0 0c1.4-3 5-3.6 5-1.2 0 1.2-2.5 1.2-5 1.2z"/>',
  camera: '<path d="M4 8.5h3l2-3h6l2 3h3V19H4z"/><circle cx="12" cy="13" r="3.5"/>',
  download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  users: '<circle cx="9" cy="9" r="3.2"/><path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6s4.9 1.6 5.5 4.6"/><path d="M15.5 6.2a3 3 0 0 1 0 5.6M17.5 14.6c1.6.6 2.7 2 3 4.4"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5"/>',
  send: '<path d="M4.5 12 20 4.5l-5 15.5-3.2-6.4z"/><path d="M11.8 13.6 20 4.5"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  enter: '<path d="M10 4h8.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H10"/><path d="M4 12h11M11 8l4 4-4 4"/>',
  logout: '<path d="M14 4H5.5A1.5 1.5 0 0 0 4 5.5v13A1.5 1.5 0 0 0 5.5 20H14"/><path d="M10 12h10M16 8l4 4-4 4"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l8.5-8.5M16 7l3 3"/>',
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  book: '<path d="M5 5.5A1.5 1.5 0 0 1 6.5 4H19v13H6.5A1.5 1.5 0 0 0 5 18.5z"/><path d="M5 18.5A1.5 1.5 0 0 0 6.5 20H19v-3"/><path d="M9 8.5h6"/>',
  chev: '<path d="M6 9l6 6 6-6"/>',
};
const ico = (n) => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`;
// 그림(코덱스가 그린 일러스트) — 불러오지 못하면 자리만 비운다
const art = (n, cls = '') => `<img class="art ${cls}" src="img/${n}.webp" alt="" width="240" height="240" onerror="this.remove()">`;
const fmtDay = (d) => d ? d.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' }) : '';
const fmtTime = (d) => d ? d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' }) : '';
function remainHTML(ms) {
  if (ms <= 0) return '0<em>분</em>';
  const m = Math.floor(ms / 60000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return [d && `${d}<em>일</em>`, h && `${h}<em>시간</em>`, `${mm}<em>분</em>`].filter(Boolean).join('');
}
function toast(msg, ms = 2400) {
  $toast.textContent = msg; $toast.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { $toast.hidden = true; }, ms);
}
async function copyText(text, okMsg = '복사했어요!') {
  try { await navigator.clipboard.writeText(text); toast(okMsg); }
  catch {
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast(okMsg); } catch { prompt('아래 내용을 길게 눌러 복사하세요', text); }
    ta.remove();
  }
}
function errMsg(e) {
  const code = e?.code || '';
  if (code.includes('permission-denied')) return '권한이 없거나 기한이 지났어요.';
  if (code.includes('network') || code.includes('unavailable')) return '인터넷 연결을 확인해 주세요.';
  if (code.includes('too-many-requests')) return '잠시 후 다시 시도해 주세요.';
  return e?.message || '문제가 생겼어요. 다시 시도해 주세요.';
}
async function busy(btn, fn) {
  const label = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.textContent = '잠시만요…'; }
  try { return await fn(); }
  catch (e) { console.error(e); toast(errMsg(e), 3500); }
  finally { if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = label; } }
}

/* ───────────── 모달 ───────────── */
function openModal(title, html, onMount) {
  $modal.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">
    <div class="sheet-head"><h2>${title}</h2><button class="close" data-close aria-label="닫기">✕</button></div>
    <div class="sheet-body">${html}</div></div>`;
  $modal.hidden = false;
  document.body.style.overflow = 'hidden';
  onMount?.($modal.querySelector('.sheet-body'));
}
function closeModal() { $modal.hidden = true; $modal.innerHTML = ''; document.body.style.overflow = ''; }
$modal.addEventListener('click', (e) => { if (e.target === $modal || e.target.closest('[data-close]')) closeModal(); });

/* ───────────── 메뉴(프로필을 누르면 뜬다) ───────────── */
// 숨기기만 한다 — 누른 주소(a)를 클릭 도중에 지우면 브라우저가 그 주소로 가지 않는다
function closeMenu() { $menu.hidden = true; $meBtn.setAttribute('aria-expanded', 'false'); }
async function openMenu() {
  const name = getStoredName() || S.me?.name || '';
  $menu.innerHTML = `<div class="menu-head"><b>${esc(name || '내 계정')}</b>님</div>
    <p class="menu-label">내 마니또 방</p>
    <div id="menuRooms"><p class="menu-note">불러오는 중…</p></div>
    <div class="menu-sep"></div>
    <a class="menu-item" href="#/join">${ico('enter')}방 참여</a>
    <a class="menu-item" href="#/new">${ico('plus')}방 개설</a>
    <div class="menu-sep"></div>
    <button class="menu-item" type="button" data-pw>${ico('lock')}비밀번호 변경</button>
    <button class="menu-item" type="button" data-logout>${ico('logout')}로그아웃</button>
    <p class="menu-note small">다른 폰이나 브라우저에서는 같은 대화명과 비밀번호로 로그인하세요.</p>`;
  $menu.hidden = false; $meBtn.setAttribute('aria-expanded', 'true');
  $menu.querySelector('[data-logout]').addEventListener('click', async () => {
    closeMenu(); await fb.signOut(auth); toast('로그아웃했어요'); route();
  });
  $menu.querySelector('[data-pw]').addEventListener('click', () => { closeMenu(); showPasswordModal(); });
  const box = document.getElementById('menuRooms');
  try {
    const rooms = await loadMyRooms();
    if (!box.isConnected) return;
    box.innerHTML = rooms.length
      ? rooms.map(r => `<a class="menu-room ${r.id === S.roomId ? 'on' : ''}" href="#/r/${esc(r.id)}"><span class="t">${esc(r.title)}</span>${roomStatus(r)}</a>`).join('')
      : '<p class="menu-note">아직 참가한 방이 없어요.</p>';
  } catch (e) { console.error(e); if (box.isConnected) box.innerHTML = '<p class="menu-note">방 목록을 불러오지 못했어요.</p>'; }
}
$meBtn.addEventListener('click', (e) => { e.stopPropagation(); if ($menu.hidden) openMenu(); else closeMenu(); });
// 메뉴 밖을 누르거나 메뉴의 주소를 누르면 닫는다(지금 보고 있는 방을 다시 눌러도 닫힌다)
document.addEventListener('click', (e) => { if (!$menu.hidden && (!e.target.closest('#menu') || e.target.closest('#menu a'))) closeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$menu.hidden) closeMenu(); });
function updateMeBtn() {
  $meBtn.hidden = !S.user;
  const el = document.getElementById('meName'); if (el) el.textContent = getStoredName() || S.me?.name || '내 계정';
}

/* ───────────── 내 방 목록(users/{uid}.rooms) ───────────── */
function roomStatus(r) {
  const now = Date.now();
  if (now >= ms(r.endAt)) return r.matched ? '<span class="pill green">결과 공개</span>' : '<span class="pill gray">끝남</span>';
  if (r.matched) return now >= ms(r.guessFrom) ? '<span class="pill navy">맞히기 중</span>' : '<span class="pill">진행 중</span>';
  return now < ms(r.matchAt) ? '<span class="pill gold">모집 중</span>' : '<span class="pill gold">매칭 중</span>';
}
async function loadMyRooms(force = false) {
  if (S.myRooms && !force) return S.myRooms;
  const uid = S.user.uid;
  const snap = await fb.getDoc(fb.doc(db, 'users', uid));
  let ids = snap.exists() ? (snap.data().rooms || []) : [];
  if (!ids.includes(LEGACY_ROOM_ID)) {
    try {
      const m = await fb.getDoc(fb.doc(db, 'rooms', LEGACY_ROOM_ID, 'members', uid));
      if (m.exists()) { ids = [...ids, LEGACY_ROOM_ID]; rememberRoom(LEGACY_ROOM_ID, false).catch(() => {}); }
    } catch { /* 없는 방이면 넘어간다 */ }
  }
  const rooms = (await Promise.all(ids.slice(0, 30).map(async id => {
    try { const r = await fb.getDoc(fb.doc(db, 'rooms', id)); return r.exists() ? { id, ...r.data() } : null; } catch { return null; }
  }))).filter(Boolean);
  if (S.user?.uid === uid) S.myRooms = rooms;
  return rooms;
}
async function saveRoomIds(change) {
  const ref = fb.doc(db, 'users', S.user.uid);
  const snap = await fb.getDoc(ref);
  const rooms = change(snap.exists() ? snap.data().rooms || [] : []);
  await fb.setDoc(ref, { rooms: rooms.slice(0, 100), updatedAt: fb.serverTimestamp() });
  S.myRooms = null;
}
const rememberRoom = (roomId, front = true) => saveRoomIds(ids => {
  const rest = ids.filter(r => r !== roomId);
  return front ? [roomId, ...rest] : [...rest, roomId];
});
const forgetRoom = (roomId) => saveRoomIds(ids => ids.filter(r => r !== roomId));

/* ───────────── 로그인(카톡 대화명 + 비밀번호) ─────────────
   대화명 하나에 계정 하나다. 같은 대화명으로는 한 사람만 가입하므로 남이 내 참가 정보를 덮어쓸 수 없다.
   12/5 입장 코드를 없앴다 — 방에 들어오는 코드로 알고 단톡방에 올리거나 대화명 칸에 붙여 넣는 일이 생겼다.
   같은 날 저녁 방 만들기를 다시 열었다 — 가입은 계정만 만들고, 방에는 방 비밀번호를 넣어 따로 참가한다. */
async function signUp(name, pw) {
  try {
    const cred = await fb.createUserWithEmailAndPassword(auth, await nameEmail(name), realPw(pw));
    S.user = cred.user; setStoredName(name); return cred.user;
  } catch (e) {
    if (e.code === 'auth/email-already-in-use') throw new Error('이미 이 대화명으로 가입한 사람이 있어요. 본인이면 「로그인」을 눌러 비밀번호를 넣고, 아니면 구분되게 적어 주세요. (예: 김선생2)');
    throw e;
  }
}
async function logIn(name, pw) {
  try {
    const cred = await fb.signInWithEmailAndPassword(auth, await nameEmail(name), realPw(pw));
    S.user = cred.user; setStoredName(name); return cred.user;
  } catch (e) {
    if (['auth/invalid-credential', 'auth/user-not-found', 'auth/wrong-password', 'auth/invalid-email'].includes(e.code)) {
      throw new Error('대화명이나 비밀번호가 맞지 않아요. 처음이라면 「처음 왔어요」를 눌러 주세요.');
    }
    throw e;
  }
}

/* ───────────── 비밀번호 변경 ─────────────
   들여온 Firebase 묶음에 updatePassword 가 없어, 지금 비밀번호로 다시 로그인해 확인한 뒤
   Firebase 인증 REST(accounts:update)로 바꾸고 새 비밀번호로 다시 로그인해 둔다(바꾸면 전에 받은 로그인은 끊긴다). */
const AUTH_REST = useEmulator ? 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1' : 'https://identitytoolkit.googleapis.com/v1';
async function changePassword(oldPw, newPw) {
  const email = S.user?.email;
  if (!email) throw new Error('로그아웃한 뒤 다시 로그인해 주세요.');
  quietAuth = true;
  try {
    try { await fb.signInWithEmailAndPassword(auth, email, realPw(oldPw)); }
    catch (e) {
      if (['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found'].includes(e.code)) throw new Error('지금 비밀번호가 맞지 않아요.');
      throw e;
    }
    const idToken = await auth.currentUser.getIdToken();
    const apiKey = useEmulator ? 'demo-key' : firebaseConfig.apiKey;
    const r = await fetch(`${AUTH_REST}/accounts:update?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken, password: realPw(newPw), returnSecureToken: true }),
    });
    if (!r.ok) {
      console.error('password change', (await r.json().catch(() => ({})))?.error?.message || r.status);
      throw new Error('비밀번호를 바꾸지 못했어요. 잠시 뒤에 다시 해 주세요.');
    }
    await fb.signInWithEmailAndPassword(auth, email, realPw(newPw));
    S.user = auth.currentUser;
  } finally { quietAuth = false; }
}
function showPasswordModal() {
  openModal('비밀번호 변경', `<form id="pwForm" novalidate>
      <label class="field"><span>지금 비밀번호</span><input type="password" name="old" maxlength="30" autocomplete="current-password"></label>
      <label class="field"><span>새 비밀번호</span><input type="password" name="pw" maxlength="30" autocomplete="new-password" placeholder="4자 이상"></label>
      <label class="field"><span>새 비밀번호 확인</span><input type="password" name="pw2" maxlength="30" autocomplete="new-password" placeholder="한 번 더 입력"></label>
      <p class="muted small">바꾸면 다른 폰이나 브라우저에서는 새 비밀번호로 다시 로그인해야 해요. 방 비밀번호는 바뀌지 않아요.</p>
      <button class="btn block" data-submit style="margin-top:16px">바꾸기</button>
    </form>`, (el) => {
    const f = el.querySelector('#pwForm');
    f.addEventListener('submit', (e) => {
      e.preventDefault();
      busy(f.querySelector('[data-submit]'), async () => {
        const old = f.old.value, pw = f.pw.value;
        if (!old) throw new Error('지금 비밀번호를 넣어 주세요.');
        if (pw.length < 4) throw new Error('새 비밀번호는 4자 이상이에요.');
        if (pw !== f.pw2.value) throw new Error('새 비밀번호 확인이 맞지 않아요.');
        if (pw === old) throw new Error('지금 비밀번호와 다르게 정해 주세요.');
        await changePassword(old, pw);
        closeModal(); toast('비밀번호를 바꿨어요.');
      });
    });
  });
}

/* ───────────── 라우터 ───────────── */
function cleanup() {
  S.unsub.forEach(u => u()); S.unsub = [];
  clearInterval(S.timer); S.timer = null;
  Object.assign(S, { roomId: null, room: null, me: undefined, count: null, priv: undefined, guess: undefined, toMsgs: [], fromMsgs: [], results: null, resultsP: null, phase: null, privWatching: false, matchTimer: null, tab: 'to', myDiary: undefined, diaryCache: {}, diaryById: {} });
}
function route() {
  if (!S.authReady) return;
  cleanup(); closeModal(); closeMenu();
  updateMeBtn();
  window.scrollTo(0, 0);
  if (!S.user) return renderAuth();
  const [page, id] = location.hash.replace(/^#\/?/, '').split('/');
  if (page === 'new') return renderCreate();
  if (page === 'join') return renderJoinList();
  if (page === 'r' && ROOM_ID_RE.test(id || '')) return openRoom(id);
  if (!location.hash) return openLastRoom();
  return renderHome();
}
window.addEventListener('hashchange', route);
const goto = (hash) => { history.replaceState(null, '', `${location.pathname}${location.search}${hash}`); route(); };

// 주소 없이 들어오면 마지막으로 본 방(없으면 내 방 목록의 첫 방)을 연다
async function openLastRoom() {
  $app.innerHTML = '<div class="loading">불러오는 중…</div>';
  let id = lsGet(`manito.lastRoom.${S.user.uid}`, '');
  if (!ROOM_ID_RE.test(id || '')) {
    try { id = (await loadMyRooms())[0]?.id || ''; } catch (e) { console.error(e); id = ''; }
  }
  if (location.hash || !S.user) return;   // 그사이 다른 화면으로 옮겨 갔다
  goto(id ? `#/r/${id}` : '#/');
}

/* ───────────── 로그인 화면 ───────────── */
function renderAuth(mode = getStoredName() ? 'login' : 'join') {
  const viaLink = /^#\/r\//.test(location.hash);
  $app.innerHTML = `
    <section class="sec hero">${art('hero', 'lg')}<h1 class="display">우리끼리 마니또</h1>
      <p class="lead">카톡 대화명과 비밀번호로 들어와요.<br>${viaLink ? '들어오면 초대받은 방이 바로 열려요.' : '들어온 뒤 방 비밀번호를 넣어 참가하거나 새 방을 만들 수 있어요.'}</p></section>
    <section class="sec">
      <div class="seg"><button type="button" data-auth="join">처음 왔어요</button><button type="button" data-auth="login">로그인</button></div>
      <form id="authForm" novalidate>
        <label class="field"><span>카톡 대화명</span><input type="text" name="name" maxlength="20" autocomplete="username" placeholder="카톡방에서 쓰는 이름 그대로">
          <small data-only="join">방에서 다른 사람들이 이 이름을 보고 마니또를 맞혀요. 편지·선물에는 이름이 표시되지 않아요.</small></label>
        <label class="field"><span>비밀번호</span><input type="password" name="pw" maxlength="30" placeholder="4자 이상">
          <small data-only="join">다른 폰에서 들어올 때 필요해요. 다시 찾을 수 없으니 잊지 않을 것으로 정해 주세요.</small></label>
        <label class="field" data-only="join"><span>비밀번호 확인</span><input type="password" name="pw2" maxlength="30" placeholder="한 번 더 입력"></label>
        <button class="btn block" data-submit></button>
      </form>
    </section>`;
  const f = document.getElementById('authForm');
  const sync = () => {
    $app.querySelectorAll('[data-auth]').forEach(b => b.classList.toggle('on', b.dataset.auth === mode));
    f.querySelectorAll('[data-only=join]').forEach(x => { x.hidden = mode !== 'join'; });
    f.pw.autocomplete = mode === 'join' ? 'new-password' : 'current-password';
    f.querySelector('[data-submit]').textContent = mode === 'join' ? '가입하기' : '로그인';
  };
  $app.querySelectorAll('[data-auth]').forEach(b => b.addEventListener('click', () => { mode = b.dataset.auth; sync(); }));
  if (getStoredName()) f.name.value = getStoredName();
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(f.querySelector('[data-submit]'), async () => {
      const name = normName(f.name.value), pw = f.pw.value;
      if (!name) throw new Error('카톡 대화명을 입력해 주세요.');
      if (pw.length < 4) throw new Error('비밀번호는 4자 이상이에요.');
      if (mode === 'join' && pw !== f.pw2.value) throw new Error('비밀번호 확인이 맞지 않아요.');
      quietAuth = true;
      try {
        if (mode === 'login') { await logIn(name, pw); toast(`${name}님, 다시 오셨네요!`); }
        else { await signUp(name, pw); toast(`${name}님, 반가워요!`); }
      } finally {
        // 들어왔으면 다음 화면으로, 못 들어왔으면 적은 내용을 그대로 둔다
        quietAuth = false;
        S.user = auth.currentUser; S.myRooms = null;
        if (S.user) route();
      }
    });
  });
  sync();
}

/* ───────────── 처음 화면(내 방 목록) ───────────── */
const roomRow = (r, sub) => `<a href="#/r/${esc(r.id)}"><span class="t">${esc(r.title)}<small class="muted">${sub}</small></span>${roomStatus(r)}</a>`;
async function renderHome() {
  $app.innerHTML = `
    <section class="sec hero">${art('hero', 'lg')}<h1 class="display">우리끼리 마니또</h1>
      <p class="lead">방 비밀번호를 넣어 참가하거나, 새 방을 만들어 친구들을 초대하세요.</p>
      <div class="btn-pair" style="margin-top:22px"><a class="btn" href="#/join">${ico('enter')}방 참여</a><a class="btn line" href="#/new">${ico('plus')}방 개설</a></div></section>
    <section class="sec"><h2 class="sec-title">내 마니또 방</h2><div class="list-rooms" id="roomList"><p class="muted">불러오는 중…</p></div></section>
    <section class="sec"><h2 class="sec-title">이렇게 진행돼요</h2>
      <ol class="steps">
        <li>누구든 방을 만들고 <b>방 비밀번호</b>를 정해요. 초대 메시지(링크와 비밀번호)를 카톡방에 올리면 돼요. 방장 없이 정한 일정대로 진행돼요.</li>
        <li>친구들이 카톡 대화명으로 가입한 뒤 <b>방 비밀번호</b>를 넣어 참가해요.</li>
        <li><b>모집 마감 시각</b>이 지나면 자동으로 매칭되어, 각자 몰래 챙겨 줄 친구(마니띠)가 정해져요.</li>
        <li>편지를 쓰고 <b>기프티콘 사진</b>을 보내요. 받는 사람에게는 이름 대신 「나의 마니또」로만 보여요.</li>
        <li>몰래 챙겨 준 일은 <b>일기</b>에 글과 캡처로 적어 둬요. 마니또가 끝날 때까지는 나만 보고, 끝나면 방 사람들 모두에게 공개돼요.</li>
        <li>마감날 <b>나의 마니또가 누구인지</b> 맞히고, 마니또 마감 시각이 지나면 전체 결과표가 공개돼요.</li>
      </ol></section>`;
  try {
    const rooms = await loadMyRooms(true);
    const list = document.getElementById('roomList'); if (!list) return;
    list.innerHTML = rooms.length ? rooms.map(r => roomRow(r, `마니또 마감 ${esc(fmtShort(toDate(r.endAt)))}`)).join('')
      : '<p class="muted">아직 참가한 방이 없어요.</p>';
  } catch (e) {
    console.error(e);
    const list = document.getElementById('roomList'); if (list) list.innerHTML = `<p class="muted">${esc(errMsg(e))}</p>`;
  }
}

/* ───────────── 방 참여(모집 중인 방 · 진행 중인 방 목록) ───────────── */
async function renderJoinList() {
  $app.innerHTML = `
    <section class="sec" style="padding-top:20px"><h1 class="display">방 참여</h1>
      <p class="lead" style="font-size:14.5px">참가할 방을 고른 뒤 방을 만든 사람에게 받은 <b>방 비밀번호</b>를 넣어 주세요. 초대 링크를 받았다면 링크를 눌러도 돼요.</p></section>
    <section class="sec"><h2 class="sec-title">참가자를 모으는 방</h2><div class="list-rooms" id="openRooms"><p class="muted">불러오는 중…</p></div></section>
    <section class="sec"><h2 class="sec-title">진행 중인 방</h2><p class="muted small">모집이 끝난 방이라 새로 참가할 수는 없어요.</p><div class="list-rooms" id="runRooms"><p class="muted">불러오는 중…</p></div></section>`;
  const fill = (elId, html) => { const el = document.getElementById(elId); if (el) el.innerHTML = html; };
  try {
    const now = fb.Timestamp.now();
    const [openSnap, runSnap, mine] = await Promise.all([
      fb.getDocs(fb.query(fb.collection(db, 'rooms'), fb.where('matchAt', '>', now), fb.orderBy('matchAt'), fb.limit(50))),
      fb.getDocs(fb.query(fb.collection(db, 'rooms'), fb.where('endAt', '>', now), fb.orderBy('endAt'), fb.limit(100))),
      loadMyRooms().catch(() => []),
    ]);
    const mineIds = new Set(mine.map(r => r.id));
    const joined = (r) => mineIds.has(r.id) ? ' · 참가 중' : '';
    const open = openSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    // 모집이 끝난 방 — 매칭된 방과, 마감 뒤 하루가 안 된 매칭 전 방(아직 아무도 열지 않아 매칭되지 않은 방)
    const t = Date.now();
    const run = runSnap.docs.map(d => ({ id: d.id, ...d.data() }))
      .filter(r => ms(r.matchAt) <= t && (r.matched || t - ms(r.matchAt) < 24 * 3600e3));
    fill('openRooms', open.length
      ? open.map(r => roomRow(r, `모집 마감 ${esc(fmtShort(toDate(r.matchAt)))}${joined(r)}`)).join('')
      : '<p class="muted">지금 참가자를 모으는 방이 없어요. 메뉴의 「방 개설」에서 새 방을 만들 수 있어요.</p>');
    fill('runRooms', run.length
      ? run.map(r => roomRow(r, `${r.matched ? `${(r.roster || []).length}명 · ` : ''}마니또 마감 ${esc(fmtShort(toDate(r.endAt)))}${joined(r)}`)).join('')
      : '<p class="muted">지금 진행 중인 방이 없어요.</p>');
  } catch (e) {
    console.error(e);
    fill('openRooms', `<p class="muted">${esc(errMsg(e))}</p>`); fill('runRooms', '');
  }
}

/* ───────────── 방 개설 ───────────── */
function renderCreate() {
  const matchAt = new Date(); matchAt.setDate(matchAt.getDate() + 1); matchAt.setHours(21, 0, 0, 0);
  const end = new Date(matchAt); end.setDate(end.getDate() + 7); end.setHours(18, 0, 0, 0);
  const guess = new Date(end); guess.setHours(0, 0, 0, 0);
  const myName = getStoredName();
  $app.innerHTML = `
    <section class="sec" style="padding-top:20px">
      <h1 class="display">방 개설</h1>
      <p class="lead" style="font-size:14.5px">방장 없이 정한 일정대로 저절로 진행돼요. <b>만든 뒤에는 일정과 방 비밀번호를 바꿀 수 없으니</b> 신중히 정해 주세요.</p>
      <form id="createForm" novalidate style="margin-top:22px">
        <label class="field"><span>방 이름</span><input type="text" name="title" maxlength="40" placeholder="예) 3학년 연말 마니또"></label>
        <label class="field"><span>방 비밀번호</span><input type="text" name="roomPw" maxlength="30" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="4자 이상">
          <small>참가하는 사람이 넣을 비밀번호예요. 초대 메시지에 함께 적혀요. 영문은 대소문자를 구분해요.</small></label>
        <div class="form-group"><p class="sec-title">일정</p>
        <label class="field"><span>① 참가 모집 마감 (자동 매칭)</span><input type="datetime-local" name="matchAt" value="${toLocalInput(matchAt)}">
          <small>이 시각까지 참가할 수 있어요. 시각이 지나면 자동으로 마니또가 정해져요. (3명 이상, 최대 ${MAX_MEMBERS}명)</small></label>
        <label class="field"><span>② 마니또 맞히기 시작</span><input type="datetime-local" name="guessFrom" value="${toLocalInput(guess)}">
          <small>이때부터 마니또 마감 전까지 「나의 마니또」가 누구인지 맞힐 수 있어요. 기본값은 마감날 0시예요.</small></label>
        <label class="field"><span>③ 마니또 마감 · 결과 공개</span><input type="datetime-local" name="endAt" value="${toLocalInput(end)}">
          <small>이 시각까지 편지·기프티콘을 주고받고, 시각이 지나면 전체 결과표가 공개돼요.</small></label>
        </div>
        <div class="form-group"><p class="sec-title">선택 사항</p>
        <label class="field"><span>선물 예산</span><input type="text" name="budget" maxlength="30" placeholder="예) 5,000원 이내"></label>
        <label class="field"><span>공지</span><textarea name="notice" maxlength="300" rows="3" placeholder="예) 하루에 한 번 이상 편지 보내기!"></textarea></label>
        ${myName ? `<label class="check"><input type="checkbox" name="joinMe" checked><span>나도 <b>${esc(myName)}</b>(으)로 참가하기</span></label>` : ''}
        </div>
        <button class="btn block" data-submit style="margin-top:8px">방 만들기</button>
      </form>
    </section>`;
  const f = document.getElementById('createForm');
  f.endAt.addEventListener('change', () => {
    const e = fromLocalInput(f.endAt.value), m = fromLocalInput(f.matchAt.value); if (!e) return;
    const g = new Date(e); g.setHours(0, 0, 0, 0); f.guessFrom.value = toLocalInput(m && g < m ? m : g);
  });
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    busy(f.querySelector('[data-submit]'), async () => {
      const title = f.title.value.trim(), pw = f.roomPw.value.trim();
      const matchAt = fromLocalInput(f.matchAt.value), guessFrom = fromLocalInput(f.guessFrom.value), endAt = fromLocalInput(f.endAt.value);
      if (!title) throw new Error('방 이름을 입력해 주세요.');
      if (pw.length < 4) throw new Error('방 비밀번호는 4자 이상이에요.');
      if (!matchAt || matchAt.getTime() < Date.now() + MIN_LEAD_MS) throw new Error('모집 마감은 지금보다 1분 이상 뒤여야 해요.');
      if (!guessFrom || guessFrom < matchAt) throw new Error('맞히기 시작은 모집 마감과 같거나 뒤여야 해요.');
      if (!endAt || endAt < guessFrom) throw new Error('마니또 마감은 맞히기 시작과 같거나 뒤여야 해요.');
      const joinMe = Boolean(myName && f.joinMe?.checked);
      const ref = fb.doc(fb.collection(db, 'rooms'));
      const key = await roomKey(ref.id, pw);
      // 방 · 비밀번호 열쇠 · (참가하면) 내 참가 기록을 한 번에 쓴다
      const batch = fb.writeBatch(db);
      batch.set(ref, {
        title, notice: f.notice.value.trim(), budget: f.budget.value.trim(), creatorUid: S.user.uid, matched: false,
        matchAt: fb.Timestamp.fromDate(matchAt), guessFrom: fb.Timestamp.fromDate(guessFrom), endAt: fb.Timestamp.fromDate(endAt),
        createdAt: fb.serverTimestamp(),
      });
      batch.set(fb.doc(db, 'rooms', ref.id, 'gate', key), { at: fb.serverTimestamp() });
      if (joinMe) {
        batch.set(fb.doc(db, 'rooms', ref.id, 'joins', S.user.uid), { key, at: fb.serverTimestamp() });
        batch.set(fb.doc(db, 'rooms', ref.id, 'members', S.user.uid), { name: myName, joinedAt: fb.serverTimestamp() });
      }
      await batch.commit();
      lsSet(`manito.roompw.${ref.id}`, pw);
      await rememberRoom(ref.id).catch((err) => console.warn('remember room', err?.code || err));
      location.hash = `#/r/${ref.id}`;
      setTimeout(() => toast('방을 만들었어요! 초대 메시지를 카톡방에 올려 주세요.'), 400);
    });
  });
}

/* ───────────── 방 ───────────── */
const roomRef = (...p) => fb.doc(db, 'rooms', S.roomId, ...p);
const roomCol = (...p) => fb.collection(db, 'rooms', S.roomId, ...p);
const roster = () => S.room?.roster || [];
const rosterName = (uid) => roster().find(r => r.u === uid)?.n || '(알 수 없음)';
const ms = (ts) => toDate(ts)?.getTime() ?? 0;
function getPhase() {
  const r = S.room; if (!r) return 'loading';
  const now = Date.now();
  if (!r.matched) {
    if (now < ms(r.matchAt)) return 'recruit';
    if (now >= ms(r.endAt)) return 'failed';
    return S.count != null && S.count < 3 ? 'failed' : 'matching';
  }
  if (now >= ms(r.endAt)) return 'reveal';
  return now >= ms(r.guessFrom) ? 'guess' : 'play';
}
const shareLink = () => `${location.origin}${location.pathname}${location.search}#/r/${S.roomId}`;

function openRoom(id) {
  S.roomId = id;
  $app.innerHTML = '<div class="loading">방 정보를 불러오는 중…</div>';
  const lastKey = `manito.lastRoom.${S.user.uid}`;
  S.unsub.push(fb.onSnapshot(roomRef(), (snap) => {
    if (!snap.exists()) {
      if (lsGet(lastKey, '') === id) lsSet(lastKey, '');
      $app.innerHTML = `<section class="sec state">${art('mask', 'sm')}<h2>방을 찾을 수 없어요</h2><p class="lead">주소가 맞는지 방을 만든 사람에게 물어보세요.</p>
        <div class="textlinks"><a class="linkbtn" href="#/join">방 참여</a><span class="dot"></span><a class="linkbtn" href="#/">내 마니또 방</a></div></section>`;
      return;
    }
    const first = !S.room;
    S.room = snap.data();
    if (first) {
      // 마지막으로 본 방 = 내가 참가한 방이나 아직 모집 중인 방(참가하지 않은 채 진행 중인 방을 구경만 했으면 기억하지 않는다)
      if (Date.now() < ms(S.room.matchAt)) lsSet(lastKey, id);
      // 내 참가 정보(1건)만 실시간으로 확인 — 100명 이상이어도 읽기 비용이 늘지 않도록 전체 명단은 필요할 때만 불러옴
      // 서버에 저장되기 전의 사본은 건너뛴다(방 비밀번호가 틀려 거절되면 「참가 완료」가 잠깐 떴다 사라지지 않게)
      S.unsub.push(fb.onSnapshot(roomRef('members', S.user.uid), { includeMetadataChanges: true }, (m) => {
        if (m.metadata.hasPendingWrites) return;
        const was = S.me; S.me = m.exists() ? { id: m.id, ...m.data() } : null;
        if (S.me) lsSet(lastKey, id);
        updateMeBtn();
        if (Boolean(was) !== Boolean(S.me) || was === undefined) { refreshCount(); renderRoom(); }
      }));
      refreshCount();
    }
    renderRoom();
  }, (e) => { console.error(e); $app.innerHTML = `<section class="sec state"><h2>방을 열 수 없어요</h2><p class="lead">${esc(errMsg(e))}</p></section>`; }));
  S.timer = setInterval(() => {
    const p = getPhase();
    if (p !== S.phase) renderRoom(); else updateCountdown();
  }, 15000);
  S.unsub.push(() => clearTimeout(S.matchTimer));
}
async function refreshCount() {
  if (S.room?.matched) { S.count = roster().length; return; }
  try {
    const c = await fb.getCountFromServer(roomCol('members'));
    S.count = c.data().count;
  } catch (e) { console.error(e); }
  const el = document.getElementById('headCount'); if (el && S.count != null) el.textContent = `${S.count}명 참가`;
  const jc = document.getElementById('joinCount'); if (jc && S.count != null) jc.textContent = S.count;
  if (S.phase !== getPhase()) renderRoom();
}

// 매칭이 끝난 뒤 내 매칭 정보·맞히기 답을 구독
function startPrivWatch() {
  if (!S.room?.matched || S.privWatching || !S.me) return;
  S.privWatching = true;
  const uid = S.user.uid;
  // 매칭을 맡은 기기에는 서버에 저장되기 전의 사본이 먼저 온다. 그때 편지함을 구독하면 서버가 거절하므로 저장이 끝난 뒤에 구독한다.
  S.unsub.push(fb.onSnapshot(roomRef('private', uid), { includeMetadataChanges: true }, (snap) => {
    if (snap.metadata.hasPendingWrites) return;
    const data = snap.exists() ? snap.data() : null;
    const first = S.priv === undefined;
    if (!first && JSON.stringify(data) === JSON.stringify(S.priv)) return;
    S.priv = data;
    if (first && S.priv) { subscribeChat('to', S.priv.giveChat); subscribeChat('from', S.priv.getChat); }
    renderTabBody();
  }, () => { S.priv = null; renderTabBody(); }));
  S.unsub.push(fb.onSnapshot(roomRef('guesses', uid), (snap) => {
    S.guess = snap.exists() ? snap.data() : null; if (S.tab === 'guess' && S.phase === 'guess') renderTabBody();
  }, () => { S.guess = null; }));
  // 내가 쓴 일기(마감 전에는 나만 읽을 수 있다)
  S.unsub.push(fb.onSnapshot(diaryQuery(uid), (snap) => {
    S.myDiary = diaryEntries(snap);
    if (S.tab !== 'diary') return;
    if (S.phase !== 'reveal') renderTabBody();
    else { const box = document.getElementById('myDiaryBox'); if (box) { box.innerHTML = myDiaryRevealHTML(); bindDiary(box); } }
  }, (e) => { console.error(e); S.myDiary = []; if (S.tab === 'diary' && S.phase !== 'reveal') renderTabBody(); }));
}
function subscribeChat(which, chatId, tries = 0) {
  const roomId = S.roomId;
  const q = fb.query(roomCol('chats', chatId, 'messages'), fb.orderBy('createdAt', 'asc'));
  S.unsub.push(fb.onSnapshot(q, (snap) => {
    const list = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
    if (which === 'to') S.toMsgs = list; else S.fromMsgs = list;
    updateBadges();
    if (S.tab === which) renderTabBody();
  }, (e) => {
    // 거절되면 구독이 끊기므로 조금 기다렸다가 다시 구독한다
    console.error(e);
    if (tries < 6) setTimeout(() => { if (S.roomId === roomId && S.priv) subscribeChat(which, chatId, tries + 1); }, 1500 * (tries + 1));
  }));
}

function roomHeader() {
  const r = S.room, phase = S.phase;
  const statusPill = { recruit: '<span class="pill gold">참가자 모집 중</span>', matching: '<span class="pill gold">매칭 중</span>', play: '<span class="pill">마니또 진행 중</span>', guess: '<span class="pill navy">맞히기 진행 중</span>', reveal: '<span class="pill green">결과 공개</span>', failed: '<span class="pill gray">진행되지 않음</span>' }[phase] || '';
  const cnt = r.matched ? roster().length : S.count;
  const now = Date.now();
  const steps = [['모집 마감', r.matchAt], ['맞히기 시작', r.guessFrom], ['마감 · 결과 공개', r.endAt]];
  const nowIdx = steps.findIndex(([, t]) => now < ms(t));
  return `<section class="sec room-head">
    <div class="status-line">${statusPill}<span class="sep"></span><button type="button" class="count-link" id="headCount" data-act="headMembers" aria-haspopup="dialog">${cnt ?? '-'}명 참가</button>${r.budget ? `<span class="sep"></span><span>예산 ${esc(r.budget)}</span>` : ''}</div>
    <h1 class="display">${esc(r.title)}</h1>
    <div class="countdown" id="countdown"></div>
    <ol class="timeline">${steps.map(([label, t], i) => `<li class="${i < nowIdx || nowIdx < 0 ? 'done' : i === nowIdx ? 'now' : ''}"><span class="tl-label">${label}</span><span class="tl-date">${esc(fmtDay(toDate(t)))} ${esc(fmtTime(toDate(t)))}</span></li>`).join('')}</ol>
    ${r.notice ? `<p class="notice">${esc(r.notice)}</p>` : ''}
  </section>`;
}
function updateCountdown() {
  const el = document.getElementById('countdown'); if (!el || !S.room) return;
  const now = Date.now(), r = S.room;
  const big = (label, value, sub = '') => `<div class="cd-label">${label}</div><div class="cd-value">${value}</div>${sub ? `<div class="cd-sub">${sub}</div>` : ''}`;
  el.innerHTML = {
    recruit: big('모집 마감까지', remainHTML(ms(r.matchAt) - now)),
    matching: '<div class="cd-value text">마니또를 정하는 중…</div>',
    play: big('맞히기 시작까지', remainHTML(ms(r.guessFrom) - now), `마니또 마감까지 ${remain(ms(r.endAt) - now)}`),
    guess: big('지금은 맞히기 시간 · 마감까지', remainHTML(ms(r.endAt) - now)),
    reveal: '<div class="cd-value text">마니또가 끝났어요</div>',
    failed: '',
  }[S.phase] ?? '';
}

function renderRoom() {
  if (!S.room || S.me === undefined) return;
  const prevPhase = S.phase;
  S.phase = getPhase();
  if (S.phase === 'reveal' && prevPhase !== 'reveal') S.tab = 'guess';   // 마감 뒤에 열면 결과부터 보인다
  if (S.room.matched && S.count !== roster().length) S.count = roster().length;
  let body = '';
  if (S.phase === 'recruit') body = renderRecruit();
  else if (S.phase === 'matching') body = renderMatching();
  else if (S.phase === 'failed') body = renderFailed();
  else if (!S.me) body = renderOutsider();
  else body = renderPlay();
  $app.innerHTML = roomHeader() + body;
  updateCountdown();
  bindRoom();
  if (S.me && S.room.matched) { startPrivWatch(); renderTabBody(); }
  if (S.phase === 'matching') scheduleMatching();
}

/* 모집 단계 */
function renderRecruit() {
  let html = '';
  if (!S.me) {
    const full = S.count != null && S.count >= MAX_MEMBERS;
    const myName = getStoredName();
    html += full ? `<section class="sec state"><h2>정원(${MAX_MEMBERS}명)이 다 찼어요</h2></section>`
      : `<section class="sec state">${art('mask', 'sm')}<h2>방 비밀번호를 넣고 참가하세요</h2>
      <p class="lead">${myName ? `<b>${esc(myName)}</b>(으)로 참가해요. 비밀번호는 방을 만든 사람에게 받을 수 있어요.` : '로그인한 대화명을 알 수 없어요. 로그아웃한 뒤 다시 로그인해 주세요.'}</p>
      ${myName ? `<form id="joinForm" class="join-form" novalidate>
        <label class="field"><span>방 비밀번호</span><input type="text" name="pw" maxlength="30" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="방 비밀번호" value="${esc(savedRoomPw(S.roomId))}"></label>
        <button class="btn block" data-submit>${ico('key')}참가하기</button></form>` : ''}
      <div class="textlinks"><button class="linkbtn" data-act="logout">다른 대화명으로 참가하기(로그아웃)</button></div></section>`;
  } else {
    html += `<section class="sec state">${art('waiting', 'sm')}<p class="joined-name">${esc(S.me.name)}님, 참가 완료!</p>
      <p class="lead">모집 마감 시각이 지나면 <b>자동으로</b> 내가 몰래 챙겨 줄 친구가 정해져요. 그때 다시 들어와 확인하세요.</p>
      <p class="muted small" style="margin-top:12px">다른 폰이나 브라우저에서는 같은 대화명과 비밀번호로 로그인하세요.</p>
      <div class="textlinks"><button class="linkbtn danger" data-act="leave">참가 취소</button></div></section>`;
    const pw = savedRoomPw(S.roomId);
    html += `<section class="sec"><h2 class="sec-title">친구 초대</h2>
      <p class="muted" style="font-size:14.5px">초대 메시지를 카톡방에 올려 주세요. 링크를 누른 사람이 카톡 대화명으로 가입하고 방 비밀번호를 넣으면 참가돼요.</p>
      ${pw ? `<p class="room-pw">${ico('key')}방 비밀번호 <b>${esc(pw)}</b></p>` : ''}
      <div class="btn-pair" style="margin-top:14px"><button class="btn" data-act="copyInvite">${ico('copy')}초대 메시지 복사</button><button class="btn line" data-act="copyLink">${ico('link')}링크만 복사</button></div></section>`;
  }
  html += membersCard();
  return html;
}
function membersCard() {
  return `<section class="sec"><div class="sec-head"><h2 class="sec-title">참가자 <span id="joinCount">${S.room.matched ? roster().length : S.count ?? '-'}</span>명</h2></div>
    <div id="memberBox"><button class="btn line block" data-act="showMembers">${ico('users')}참가자 명단 보기</button></div></section>`;
}
async function loadMembers() {
  let list;
  if (S.room.matched) list = roster().map(r => ({ id: r.u, name: r.n }));
  else {
    const snap = await fb.getDocs(roomCol('members'));
    list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    S.count = list.length;
    const jc = document.getElementById('joinCount'); if (jc) jc.textContent = S.count;
    const hc = document.getElementById('headCount'); if (hc) hc.textContent = `${S.count}명 참가`;
  }
  return list.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
}
function memberListHTML(list) {
  return `${list.length > 12 ? '<input type="text" class="filter" data-member-filter placeholder="이름으로 찾기">' : ''}
    <div class="members">${list.map(m => `<div class="member ${m.id === S.user?.uid ? 'me' : ''}" data-name="${esc(m.name.toLowerCase())}">${avatar(m.name, m.id)}<span class="name">${esc(m.name)}</span></div>`).join('') || '<p class="muted">아직 아무도 없어요. 링크를 공유해 보세요.</p>'}</div>`;
}
function bindMemberFilter(el) {
  el.querySelector('[data-member-filter]')?.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    el.querySelectorAll('.member').forEach(m => { m.hidden = q && !m.dataset.name.includes(q); });
  });
}
async function showMembers(btn) {
  const box = document.getElementById('memberBox'); if (!box) return;
  const list = await loadMembers();
  box.innerHTML = `${memberListHTML(list)}
    ${S.room.matched ? '' : `<div class="textlinks" style="justify-content:flex-start"><button class="linkbtn" data-act="showMembers">${ico('refresh')}새로고침</button></div>`}`;
  bindMemberFilter(box);
  box.querySelector('[data-act=showMembers]')?.addEventListener('click', (e) => busy(e.currentTarget, () => showMembers()));
}
// 머리의 「N명 참가」를 누르면 참가자 명단을 모달로 띄운다
async function showMembersModal() {
  try {
    const list = await loadMembers();
    openModal(`참가자 ${list.length}명`, memberListHTML(list), bindMemberFilter);
  } catch (e) { console.error(e); toast(errMsg(e), 3500); }
}

/* 자동 매칭 */
function renderMatching() {
  return `<section class="sec state">${art('waiting', 'sm')}<h2>마니또를 정하는 중이에요</h2>
    <p class="lead">${S.me ? '모집이 마감되었어요. 잠시만 기다리면 자동으로 매칭돼요.' : '모집이 마감되어 새로 참가할 수 없어요.'}</p></section>
    ${S.me ? '' : `<section class="sec"><p class="muted small center">다른 대화명으로 참가했다면 로그아웃한 뒤 그 대화명으로 로그인하세요.</p><div class="textlinks"><button class="linkbtn" data-act="logout">로그아웃</button></div></section>`}`;
}
function renderFailed() {
  const ended = Date.now() >= ms(S.room.endAt);
  return `<section class="sec state">${art('mask', 'sm')}<h2>마니또가 진행되지 않았어요</h2>
    <p class="lead">${ended && !S.room.matched ? '모집 후 마감 시각까지 매칭이 이루어지지 않았어요.' : '모집 마감까지 참가자가 3명보다 적었어요.'}<br>방을 만든 사람에게 말씀해 주세요.</p></section>`;
}
function scheduleMatching() {
  if (!S.me || S.matchTimer || S.room.matched) return;
  // 기기 시계 차이를 감안해 모집 마감 15초 뒤 + 0~8초 무작위로 시도(여러 명이 동시에 시도해도 1번만 기록됨)
  const wait = Math.max(0, ms(S.room.matchAt) + SKEW_MS - Date.now()) + Math.floor(Math.random() * (SKEW_MS / 2));
  S.matchTimer = setTimeout(() => tryMatching(0), wait);
}
async function tryMatching(attempt) {
  const roomId = S.roomId;
  try {
    const fresh = await fb.getDoc(roomRef());
    if (!fresh.exists() || fresh.data().matched) return;
    const snap = await fb.getDocs(roomCol('members'));
    const members = snap.docs.map(d => ({ id: d.id, name: d.data().name }));
    if (members.length < 3 || members.length > MAX_MEMBERS) { S.count = members.length; renderRoom(); return; }
    const order = [...members];                       // 무작위 섞기(Fisher–Yates) → 모두가 한 줄로 이어지는 고리
    for (let i = order.length - 1; i > 0; i--) {
      const r = new Uint32Array(1); crypto.getRandomValues(r); const j = r[0] % (i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    const chats = order.map(() => randomString(24, 'abcdefghijklmnopqrstuvwxyz0123456789'));
    const batch = fb.writeBatch(db);
    batch.update(roomRef(), {
      matched: true, matchedAt: fb.serverTimestamp(), matchedCount: order.length,
      roster: members.map(m => ({ u: m.id, n: m.name })).sort((a, b) => a.n.localeCompare(b.n, 'ko')),
    });
    order.forEach((giver, i) => {
      const n = order.length, target = order[(i + 1) % n];
      batch.set(roomRef('private', giver.id), { targetUid: target.id, targetName: target.name, giveChat: chats[i], getChat: chats[(i - 1 + n) % n] });
    });
    await batch.commit();
  } catch (e) {
    console.warn('matching attempt failed', e?.code || e);
    if (S.roomId === roomId && !S.room?.matched && attempt < 6) S.matchTimer = setTimeout(() => tryMatching(attempt + 1), SKEW_MS + Math.random() * SKEW_MS);
  }
}

/* 참가하지 않은 사람 */
function renderOutsider() {
  return `<section class="sec state">${art('mask', 'sm')}<h2>이미 시작된 마니또예요</h2><p class="lead">모집이 마감되어 새로 참가할 수 없어요. 다른 대화명으로 참가했다면 로그아웃한 뒤 그 대화명으로 로그인하세요.</p>
      <div class="textlinks"><a class="linkbtn" href="#/join">다른 방 보기</a><span class="dot"></span><button class="linkbtn" data-act="logout">로그아웃</button></div></section>`;
}

/* 진행 단계(참가자) */
function renderPlay() {
  const tabs = [['to', '내 마니띠'], ['from', '나의 마니또'], ['diary', '일기'], ['guess', S.phase === 'reveal' ? '결과' : '맞히기']];
  return `<nav class="tabs">${tabs.map(([k, l]) => `<button class="tab ${S.tab === k ? 'on' : ''}" data-tab="${k}">${l}<span class="badge" data-badge="${k}" hidden></span></button>`).join('')}</nav>
    <div id="tabBody"></div>`;
}
function renderTabBody() {
  const el = document.getElementById('tabBody'); if (!el) return;
  if (S.tab === 'to') el.innerHTML = tabTo();
  else if (S.tab === 'from') el.innerHTML = tabFrom();
  else if (S.tab === 'diary') el.innerHTML = S.phase === 'reveal' ? '<div id="diaryBox"><section class="sec"><p class="muted center">일기를 불러오는 중…</p></section></div>' : tabDiary();
  else el.innerHTML = S.phase === 'reveal' ? '<div id="resultBox"><section class="sec"><p class="muted center">결과를 불러오는 중…</p></section></div>' : tabGuess();
  bindTab(el);
  markSeen();
  if (S.tab === 'guess' && S.phase === 'reveal') loadResults();
  if (S.tab === 'diary' && S.phase === 'reveal') loadDiaryReveal();
}
function switchTab(k) {
  S.tab = k;
  $app.querySelectorAll('[data-tab]').forEach(t => t.classList.toggle('on', t.dataset.tab === k));
  renderTabBody();
}
const canSend = () => S.phase === 'play' || S.phase === 'guess';
function tabTo() {
  if (S.priv === undefined) return '<p class="muted center" style="padding:40px 0">불러오는 중…</p>';
  if (!S.priv) return '<section class="sec state"><p class="lead">이번 매칭에 포함되지 않았어요.</p></section>';
  const name = S.priv.targetName;
  return `<section class="sec target">${art('letter', 'sm')}<p class="eyebrow">내가 몰래 챙겨 줄 친구, 마니띠</p>
      <div class="target-name"><span>${esc(name)}</span></div><p class="muted small">들키지 않게 조심하세요. 편지에는 내 이름이 표시되지 않아요.</p>
      ${canSend() ? `<div class="btn-pair"><button class="btn accent" data-compose="letter" data-chat="to">${ico('pen')}편지 쓰기</button><button class="btn line" data-compose="gift" data-chat="to">${ico('gift')}기프티콘 보내기</button></div>` : ''}
    </section>
    <section class="sec"><h2 class="sec-title">${esc(name)}님과 주고받은 마음</h2>${thread(S.toMsgs, 'manito', `나 → ${esc(name)}`, `${esc(name)} → 나`)}</section>`;
}
function tabFrom() {
  if (S.priv === undefined) return '<p class="muted center" style="padding:40px 0">불러오는 중…</p>';
  if (!S.priv) return '<section class="sec state"><p class="lead">이번 매칭에 포함되지 않았어요.</p></section>';
  return `<section class="sec target">${art('mask', 'sm')}<p class="eyebrow">나의 마니또</p>
      <div class="target-name" style="font-size:26px">누군가 나를<br>몰래 챙겨 주고 있어요</div>
      <p class="muted small">답장을 보내도 내 마니또만 볼 수 있어요.</p>
      ${canSend() ? `<div class="btn-pair"><button class="btn accent" data-compose="letter" data-chat="from">${ico('pen')}답장 쓰기</button><button class="btn line" data-compose="gift" data-chat="from">${ico('gift')}기프티콘 보내기</button></div>` : ''}
    </section>
    <section class="sec"><h2 class="sec-title">나의 마니또와 주고받은 마음</h2>${thread(S.fromMsgs, 'friend', '나 → 나의 마니또', '나의 마니또 → 나')}</section>`;
}
const SAFE_IMG = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
function thread(msgs, myRole, mineLabel, theirsLabel) {
  if (!msgs.length) return `<div class="empty">아직 주고받은 편지가 없어요.${canSend() ? '<br>먼저 마음을 전해 보세요.' : ''}</div>`;
  const opened = lsGet('manito.opened', []);
  return `<div class="thread">${msgs.map(m => {
    const mine = m.from === myRole;
    const who = mine ? mineLabel : theirsLabel;
    const date = `<div class="date">${esc(fmtShort(toDate(m.createdAt)))}</div>`;
    if (m.type === 'gift') {
      const safe = SAFE_IMG.test(m.image || '');
      const isOpen = mine || opened.includes(m.id);
      return `<div class="msg ${mine ? 'mine' : 'theirs'}"><div class="who">${who}</div>
        <div class="gift"><div class="ribbon">${ico('gift')}기프티콘 선물</div>
          ${!safe ? '<p class="note">이미지를 표시할 수 없어요.</p>' : isOpen ? `<img src="${m.image}" alt="기프티콘" data-view="${esc(m.id)}">` : `<div class="wrap" data-unwrap="${esc(m.id)}"><span>눌러서 선물 열기</span></div>`}
          ${m.text ? `<div class="note">${esc(m.text)}</div>` : ''}
          ${safe && isOpen ? `<div class="actions"><button class="btn line sm block" data-view="${esc(m.id)}">${ico('download')}크게 보기 · 저장</button></div>` : ''}
        </div>${date}</div>`;
    }
    const paper = PAPER_IDS.includes(m.paper) ? m.paper : 'cream', font = FONT_IDS.includes(m.font) ? m.font : 'gaegu';
    return `<div class="msg ${mine ? 'mine' : 'theirs'}"><div class="who">${who}</div>
      <div class="letter paper-${paper} font-${font}"><div class="body">${esc(m.text)}</div></div>${date}</div>`;
  }).join('')}</div>`;
}
const findMsg = (id) => [...S.toMsgs, ...S.fromMsgs].find(m => m.id === id);

function tabGuess() {
  if (S.phase === 'play') {
    return `<section class="sec state">${art('mask', 'sm')}<h2>아직 맞히기 전이에요</h2>
      <p class="lead">${esc(fmtDate(toDate(S.room.guessFrom)))}부터 나의 마니또가 누구인지 맞힐 수 있어요. 그때까지 편지 말투와 선물을 잘 살펴 두세요.</p></section>`;
  }
  const others = roster().filter(m => m.u !== S.user.uid);
  const cur = S.guess?.guessUid;
  return `<section class="sec"><h2>나의 마니또는 누구일까?</h2>
    <p class="muted small">한 명을 골라 제출하세요. 마감 전까지 몇 번이든 바꿀 수 있고, 내 답은 마감 전까지 나만 볼 수 있어요.</p>
    ${cur ? `<p class="current-pick">지금 제출한 답 <b>${esc(rosterName(cur))}</b></p>` : ''}
    ${others.length > 12 ? '<input type="text" data-guess-filter placeholder="이름으로 찾기" style="margin-top:14px">' : ''}
    <div class="choices">${others.map(m => `<button class="choice ${cur === m.u ? 'on' : ''}" data-pick="${esc(m.u)}" data-name="${esc(m.n.toLowerCase())}"><span>${esc(m.n)}</span></button>`).join('')}</div>
    <button class="btn block" data-act="submitGuess" disabled>${cur ? '바꿀 사람을 골라 주세요' : '한 명을 골라 주세요'}</button>
  </section>`;
}

/* ───────────── 결과 ───────────── */
// 결과표 — 결과 탭과 일기 탭이 함께 쓴다(동시에 열어도 한 번만 읽는다)
function ensureResults() {
  if (S.results) return Promise.resolve(S.results);
  if (!S.resultsP) {
    const roomId = S.roomId;
    S.resultsP = (async () => {
      const ref = roomRef('meta', 'results');
      let snap = await fb.getDoc(ref), data;
      if (!snap.exists()) {
        // 처음 결과를 여는 참가자가 집계해 한 번만 저장
        const [priv, gs] = await Promise.all([fb.getDocs(roomCol('private')), fb.getDocs(roomCol('guesses'))]);
        data = compileResults(priv, gs);
        try { await fb.setDoc(ref, { ...data, createdAt: fb.serverTimestamp() }); } catch (e) { console.warn('results already saved', e?.code); }
        snap = await fb.getDoc(ref);
      }
      const R = snap.exists() ? snap.data() : data;
      if (S.roomId === roomId) S.results = R;
      return R;
    })();
    S.resultsP.catch(() => { S.resultsP = null; });
  }
  return S.resultsP;
}
async function loadResults() {
  const box = () => document.getElementById('resultBox');
  if (!box()) return;
  if (!S.results) {
    try {
      await ensureResults();
    } catch (e) {
      console.error(e);
      if (box()) box().innerHTML = `<section class="sec"><p class="muted center">결과를 준비하는 중이에요… (${esc(errMsg(e))})</p></section>`;
      loadResults.tries = (loadResults.tries || 0) + 1;
      // 마감 전에 열어 둔 연결로는 결과를 읽지 못하는 경우가 있어, 마감이 지났는데 거절되면 한 번 새로 불러온다
      const key = `manito.reloaded.${S.roomId}`;
      if (String(e?.code || '').includes('permission-denied') && Date.now() >= ms(S.room.endAt) + 3000 && loadResults.tries >= 2 && !sessionStorage.getItem(key)) {
        try { sessionStorage.setItem(key, '1'); } catch { /* 무시 */ }
        location.reload();
        return;
      }
      if (loadResults.tries <= 6) setTimeout(loadResults, 4000);
      return;
    }
  }
  const R = S.results, el = box(); if (!el) return;
  const myName = S.me?.name, mine = R.rows.find(r => r.name === myName);
  const correct = R.rows.filter(r => r.ok === 1).length;
  el.innerHTML = `
    ${mine ? `<section class="sec target">${art('result', 'sm')}<p class="eyebrow">나의 마니또는</p><div class="target-name"><span>${esc(mine.manito)}</span></div>
      <p class="verdict">${mine.ok === 1 ? '정답! 마니또를 맞혔어요.' : mine.ok === 0 ? `아쉬워요. 내가 고른 답은 ${esc(mine.guess)}였어요.` : '맞히기에 참여하지 않았어요.'}</p>
      ${mine.manito !== '-' ? `<div class="textlinks"><button class="linkbtn" data-go-diary>${ico('book')}${esc(mine.manito)}님의 마니또 일기 보기</button></div>` : ''}</section>` : ''}
    <section class="sec"><h2>전체 결과표</h2>
    <p class="result-sum">참가 ${R.rows.length}명 · 마니또를 맞힌 사람 <b>${correct}명</b></p>
    ${R.rows.length > 12 ? '<input type="text" data-result-filter placeholder="이름으로 찾기" style="margin:0 0 10px">' : ''}
    <table class="result-table"><thead><tr><th>이름</th><th>나의 마니또</th><th>내가 고른 답</th><th>결과</th></tr></thead>
    <tbody>${R.rows.map(r => `<tr class="${r.name === myName ? 'mine' : ''}" data-name="${esc(`${r.name} ${r.manito}`.toLowerCase())}"><td>${esc(r.name)}</td><td>${esc(r.manito)}</td><td>${esc(r.guess || '-')}</td>
      <td><span class="ox ${r.ok === 1 ? 'o' : r.ok === 0 ? 'x' : 'n'}">${r.ok === 1 ? 'O' : r.ok === 0 ? 'X' : '-'}</span></td></tr>`).join('')}</tbody></table>
    </section>
    ${R.chain.length ? `<section class="sec"><h2 class="sec-title">마니또 고리</h2><p class="small muted">왼쪽 사람이 오른쪽 사람의 마니또였어요.</p>
      <div class="chain">${R.chain.map(n => `<b>${esc(n)}</b>`).join(' → ')}</div></section>` : ''}
    <section class="sec"><button class="btn block" data-act="resultImage">${ico('download')}결과표 이미지로 저장</button></section>`;
  el.querySelector('[data-result-filter]')?.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    el.querySelectorAll('tbody tr').forEach(tr => { tr.hidden = q && !tr.dataset.name.includes(q); });
  });
  el.querySelector('[data-act=resultImage]').addEventListener('click', (e) => busy(e.currentTarget, showResultImage));
  el.querySelector('[data-go-diary]')?.addEventListener('click', () => {
    switchTab('diary');
    document.querySelector('.tabs')?.scrollIntoView({ block: 'start' });
  });
}
function compileResults(privSnap, guessSnap) {
  const priv = {}; privSnap.forEach(d => { priv[d.id] = d.data(); });
  const guesses = {}; guessSnap.forEach(d => { guesses[d.id] = d.data(); });
  const manitoOf = {}; for (const [giver, p] of Object.entries(priv)) manitoOf[p.targetUid] = giver;
  const rows = roster().map(m => {
    const manito = manitoOf[m.u], g = guesses[m.u];
    // ok: 1 맞힘 / 0 틀림 / -1 답을 내지 않음
    return { name: m.n, manito: manito ? rosterName(manito) : '-', guess: g ? rosterName(g.guessUid) : '', ok: g ? (g.guessUid === manito ? 1 : 0) : -1 };
  }).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  const chain = []; const start = roster().find(m => priv[m.u])?.u;
  if (start) {
    let cur = start; const seen = new Set();
    while (cur && !seen.has(cur)) { seen.add(cur); chain.push(rosterName(cur)); cur = priv[cur]?.targetUid; }
    if (cur === start) chain.push(rosterName(start));
  }
  return { rows, chain };
}

/* 결과표 이미지(25명씩 나눠 여러 장) */
const ROWS_PER_IMAGE = 25;
async function showResultImage() {
  try { await Promise.all(['bold 60px "Gowun Batang"', '34px "Gowun Batang"', 'bold 30px "Gowun Dodum"', '30px "Gowun Dodum"'].map(f => document.fonts.load(f, '마니또'))); } catch { /* 글꼴 없이 진행 */ }
  const R = S.results, pages = Math.max(1, Math.ceil(R.rows.length / ROWS_PER_IMAGE));
  const urls = Array.from({ length: pages }, (_, i) => drawResultImage(i, pages));
  const base = S.room.title.replace(/[\\/:*?"<>|]/g, '').trim() || '마니또';
  openModal('결과표 이미지', `${pages > 1 ? `<p class="small muted center">참가자가 많아 ${pages}장으로 나눴어요.</p>` : ''}
    ${urls.map((u, i) => `<img class="result-img" src="${u}" alt="마니또 결과표 ${i + 1}" style="margin-bottom:8px">
      <a class="btn ${pages > 1 ? 'line' : ''} block" href="${u}" download="${esc(base)}-마니또-결과${pages > 1 ? `-${i + 1}` : ''}.png" style="margin-bottom:16px">${pages > 1 ? `${i + 1}번 이미지 저장` : '이미지 파일로 저장'}</a>`).join('')}
    <p class="small muted center">휴대폰에서는 이미지를 <b>길게 눌러 저장</b>할 수도 있어요.</p>`);
}
function drawResultImage(page, pages) {
  const R = S.results, W = 1080, P = 64, rowH = 78;
  const rows = R.rows.slice(page * ROWS_PER_IMAGE, (page + 1) * ROWS_PER_IMAGE);
  const last = page === pages - 1;
  const TITLE = '"Gowun Batang", "Gowun Dodum", serif', BODY = '"Gowun Dodum", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
  const meas = document.createElement('canvas').getContext('2d');
  meas.font = `30px ${BODY}`;
  const chainLines = last && R.chain.length ? wrapChain(meas, R.chain, W - P * 2 - 60) : [];
  const tableTop = 360, tableH = 70 + rowH * rows.length;
  const chainTop = tableTop + tableH + 50;
  const H = chainTop + (chainLines.length ? 90 + chainLines.length * 46 : 0) + 120;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#ffe3e8'); g.addColorStop(.5, '#fff6ec'); g.addColorStop(1, '#e4f3ff');
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  let seed = 7 + page; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const conf = ['#ff7a8a', '#f4b740', '#3fa37a', '#6c8cff', '#c77dff'];
  for (let i = 0; i < 40 + H / 30; i++) {
    x.fillStyle = conf[i % conf.length]; x.globalAlpha = .35;
    x.save(); x.translate(rnd() * W, rnd() * H); x.rotate(rnd() * Math.PI);
    if (i % 2) x.fillRect(-7, -3, 14, 6); else { x.beginPath(); x.arc(0, 0, 5, 0, Math.PI * 2); x.fill(); }
    x.restore();
  }
  x.globalAlpha = 1;
  roundRect(x, P - 20, 150, W - (P - 20) * 2, H - 150 - 50, 36);
  x.shadowColor = 'rgba(120,60,50,.15)'; x.shadowBlur = 30; x.shadowOffsetY = 8; x.fillStyle = '#fff'; x.fill();
  x.shadowColor = 'transparent';
  x.textAlign = 'center'; x.fillStyle = '#e85d70'; x.font = `34px ${TITLE}`;
  x.fillText(pages > 1 ? `MANITO RESULT  ${page + 1} / ${pages}` : 'MANITO RESULT', W / 2, 70);
  x.fillStyle = '#2a2321'; x.font = `bold 60px ${TITLE}`;
  x.fillText(fitText(x, S.room.title, W - 160), W / 2, 132);
  drawGiftIcon(x, W / 2, 196);
  x.font = `28px ${BODY}`; x.fillStyle = '#8a7a76';
  x.fillText(`${fmtDate(toDate(S.room.endAt))} 마감`, W / 2, 262);
  const correct = R.rows.filter(r => r.ok === 1).length;
  const stats = [`참가 ${R.rows.length}명`, `맞힌 사람 ${correct}명`];
  x.font = `bold 28px ${BODY}`;
  const sw = stats.map(s => x.measureText(s).width + 48), total = sw.reduce((a, b) => a + b, 0) + 16;
  let sx = W / 2 - total / 2;
  stats.forEach((s, i) => {
    roundRect(x, sx, 286, sw[i], 50, 25); x.fillStyle = i ? '#dff3ea' : '#ffe4e8'; x.fill();
    x.fillStyle = i ? '#23744f' : '#c2475a'; x.textAlign = 'center'; x.fillText(s, sx + sw[i] / 2, 321); sx += sw[i] + 16;
  });
  const colX = [P + 140, P + 420, P + 690, W - P - 70], colW = [250, 270, 250, 110];
  roundRect(x, P + 10, tableTop, W - P * 2 - 20, 60, 18); x.fillStyle = '#ffe4e8'; x.fill();
  x.fillStyle = '#a13d4c'; x.font = `bold 26px ${BODY}`;
  ['이름', '나의 마니또', '내가 고른 답', '결과'].forEach((t, i) => x.fillText(t, colX[i], tableTop + 40));
  rows.forEach((r, i) => {
    const y = tableTop + 70 + i * rowH;
    if (i % 2 === 1) { x.fillStyle = '#fff8f6'; x.fillRect(P + 10, y, W - P * 2 - 20, rowH); }
    x.fillStyle = '#3b2f2f'; x.font = `bold 30px ${BODY}`;
    x.fillText(fitText(x, r.name, colW[0]), colX[0], y + 49);
    x.font = `30px ${BODY}`; x.fillStyle = '#e85d70';
    x.fillText(fitText(x, r.manito, colW[1]), colX[1], y + 49);
    x.fillStyle = '#5a4b48';
    x.fillText(fitText(x, r.guess || '-', colW[2]), colX[2], y + 49);
    const cx = colX[3], cy = y + rowH / 2;
    x.beginPath(); x.arc(cx, cy, 24, 0, Math.PI * 2);
    x.fillStyle = r.ok === 1 ? '#3fa37a' : r.ok === 0 ? '#e06464' : '#c9bcb8'; x.fill();
    x.strokeStyle = '#fff'; x.lineWidth = 5; x.lineCap = 'round'; x.beginPath();
    if (r.ok === 1) x.arc(cx, cy, 11, 0, Math.PI * 2);
    else if (r.ok === 0) { x.moveTo(cx - 9, cy - 9); x.lineTo(cx + 9, cy + 9); x.moveTo(cx + 9, cy - 9); x.lineTo(cx - 9, cy + 9); }
    else { x.moveTo(cx - 9, cy); x.lineTo(cx + 9, cy); }
    x.stroke();
    x.strokeStyle = '#f3e6e1'; x.lineWidth = 1; x.beginPath(); x.moveTo(P + 10, y + rowH); x.lineTo(W - P - 10, y + rowH); x.stroke();
  });
  if (chainLines.length) {
    x.textAlign = 'center'; x.fillStyle = '#2a2321'; x.font = `bold 38px ${TITLE}`;
    x.fillText('마니또 고리', W / 2, chainTop + 30);
    x.font = `24px ${BODY}`; x.fillStyle = '#8a7a76';
    x.fillText('왼쪽 사람이 오른쪽 사람의 마니또였어요', W / 2, chainTop + 66);
    x.font = `30px ${BODY}`; x.fillStyle = '#5a4b48';
    chainLines.forEach((ln, i) => x.fillText(ln, W / 2, chainTop + 116 + i * 46));
  }
  x.font = `24px ${TITLE}`; x.fillStyle = '#c9a9a2'; x.textAlign = 'center';
  x.fillText('우리끼리 마니또', W / 2, H - 20);
  return c.toDataURL('image/png');
}
function wrapChain(ctx, names, maxW) {
  const lines = []; let cur = '';
  names.forEach((n, i) => {
    const piece = (i ? ' → ' : '') + n;
    if (cur && ctx.measureText(cur + piece).width > maxW) { lines.push(cur); cur = '→ ' + n; } else cur += piece;
  });
  if (cur) lines.push(cur);
  return lines;
}
function fitText(ctx, t, maxW) {
  if (ctx.measureText(t).width <= maxW) return t;
  let s = t; while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
  return s + '…';
}
function roundRect(x, l, t, w, h, r) {
  x.beginPath(); x.moveTo(l + r, t); x.arcTo(l + w, t, l + w, t + h, r); x.arcTo(l + w, t + h, l, t + h, r);
  x.arcTo(l, t + h, l, t, r); x.arcTo(l, t, l + w, t, r); x.closePath();
}
function drawGiftIcon(x, cx, cy) {
  x.save(); x.translate(cx, cy);
  x.fillStyle = '#ff7a8a'; roundRect(x, -30, -14, 60, 44, 6); x.fill();
  x.fillStyle = '#ff94a2'; roundRect(x, -36, -26, 72, 16, 5); x.fill();
  x.fillStyle = '#f4b740'; x.fillRect(-6, -26, 12, 56);
  x.beginPath(); x.ellipse(-14, -32, 14, 8, -0.4, 0, Math.PI * 2); x.ellipse(14, -32, 14, 8, 0.4, 0, Math.PI * 2); x.fill();
  x.restore();
}

/* ───────────── 편지 · 기프티콘 작성 ───────────── */
function composer(kind, which) {
  const toLabel = which === 'to' ? S.priv.targetName : '나의 마니또';
  const fromRole = which === 'to' ? 'manito' : 'friend';
  const chatId = which === 'to' ? S.priv.giveChat : S.priv.getChat;
  const st = { kind, paper: lsGet('manito.paper', 'cream'), font: lsGet('manito.font', 'gaegu'), image: '' };
  if (!PAPER_IDS.includes(st.paper)) st.paper = 'cream';
  if (!FONT_IDS.includes(st.font)) st.font = 'gaegu';
  const html = `
    <div class="seg"><button data-kind="letter">${ico('pen')}편지</button><button data-kind="gift">${ico('gift')}기프티콘</button></div>
    <div data-pane="letter">
      <p class="pick-label">편지지</p>
      <div class="pickers">${PAPERS.map(([id, n]) => `<button class="swatch letter paper-${id}" data-paper="${id}"><b>${n}</b></button>`).join('')}</div>
      <p class="pick-label">글씨체</p>
      <div class="fontpick">${FONTS.map(([id, n]) => `<button class="chip font-${id}" data-font="${id}" style="font-size:16px">${n}</button>`).join('')}</div>
      <div class="letter compose-paper" data-paperbox><textarea maxlength="2000" placeholder="To. ${esc(toLabel)}&#10;&#10;마음을 담아 적어 보세요…"></textarea></div>
      <p class="small muted" style="margin-top:10px">받는 사람에게 보낸 사람 이름은 표시되지 않아요. 보낸 편지는 수정·삭제할 수 없어요.</p>
    </div>
    <div data-pane="gift">
      <label class="btn line block" style="margin-bottom:12px">${ico('camera')}기프티콘 사진 고르기<input type="file" accept="image/*" hidden></label>
      <div data-preview class="center"></div>
      <label class="field" style="margin-top:14px"><span>한마디 (선택)</span><input type="text" data-note maxlength="200" placeholder="맛있게 먹어요!"></label>
      <p class="small muted">카카오톡 선물하기 등에서 받은 기프티콘을 <b>이미지로 저장하거나 캡처</b>해서 올리세요. 바코드가 잘 보이도록 화질을 유지해 보내요.</p>
    </div>
    <button class="btn accent block" data-send style="margin-top:16px">${ico('send')}보내기</button>`;
  openModal(`To. ${esc(toLabel)}`, html, (el) => {
    const ta = el.querySelector('textarea');
    const sync = () => {
      el.querySelectorAll('[data-kind]').forEach(b => b.classList.toggle('on', b.dataset.kind === st.kind));
      el.querySelector('[data-pane=letter]').hidden = st.kind !== 'letter';
      el.querySelector('[data-pane=gift]').hidden = st.kind !== 'gift';
      el.querySelectorAll('[data-paper]').forEach(b => b.classList.toggle('on', b.dataset.paper === st.paper));
      el.querySelectorAll('[data-font]').forEach(b => b.classList.toggle('on', b.dataset.font === st.font));
      el.querySelector('[data-paperbox]').className = `letter compose-paper paper-${st.paper} font-${st.font}`;
    };
    el.querySelectorAll('[data-kind]').forEach(b => b.addEventListener('click', () => { st.kind = b.dataset.kind; sync(); }));
    el.querySelectorAll('[data-paper]').forEach(b => b.addEventListener('click', () => { st.paper = b.dataset.paper; lsSet('manito.paper', st.paper); sync(); }));
    el.querySelectorAll('[data-font]').forEach(b => b.addEventListener('click', () => { st.font = b.dataset.font; lsSet('manito.font', st.font); sync(); }));
    el.querySelector('input[type=file]').addEventListener('change', async (e) => {
      const file = e.target.files[0]; if (!file) return;
      const pv = el.querySelector('[data-preview]'); pv.innerHTML = '<p class="muted">사진을 준비하는 중…</p>';
      try {
        st.image = await compressImage(file);
        pv.innerHTML = `<img class="preview-img" src="${st.image}" alt="미리보기">`;
      } catch (err) { st.image = ''; pv.innerHTML = `<p class="muted">${esc(err.message)}</p>`; }
    });
    el.querySelector('[data-send]').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const text = st.kind === 'letter' ? ta.value.trim() : el.querySelector('[data-note]').value.trim();
      if (st.kind === 'letter' && !text) throw new Error('편지 내용을 적어 주세요.');
      if (st.kind === 'gift' && !st.image) throw new Error('기프티콘 사진을 골라 주세요.');
      await fb.addDoc(roomCol('chats', chatId, 'messages'), {
        from: fromRole, type: st.kind, paper: st.paper, font: st.font, text, image: st.kind === 'gift' ? st.image : '',
        createdAt: fb.serverTimestamp(),
      });
      closeModal(); toast(st.kind === 'gift' ? '선물을 보냈어요' : '편지를 보냈어요');
    }));
    sync();
  });
}
async function compressImage(file) {
  if (!file.type.startsWith('image/')) throw new Error('이미지 파일만 보낼 수 있어요.');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('이 사진 형식은 열 수 없어요. 캡처한 사진(JPG/PNG)으로 다시 시도해 주세요.')); i.src = url; });
    let maxSide = 1600, q = 0.9;
    for (let i = 0; i < 12; i++) {
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale));
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
      const data = c.toDataURL('image/jpeg', q);
      if (data.length <= MAX_IMAGE_CHARS) return data;
      if (q > 0.65) q -= 0.08; else maxSide = Math.round(maxSide * 0.85);
    }
    throw new Error('사진이 너무 커요. 캡처해서 다시 올려 주세요.');
  } finally { URL.revokeObjectURL(url); }
}

/* ───────────── 마니또 일기 ─────────────
   마니띠를 몰래 챙긴 일을 글과 캡처로 적어 둔다. 마니또 마감 전까지는 쓴 사람만 읽을 수 있고(보안 규칙),
   마감(결과 공개) 시각이 지나면 방 참가자 모두가 읽는다. 마감 뒤에는 읽는 횟수를 줄이려고 사람마다 눌렀을 때만 불러온다. */
const diaryQuery = (uid) => fb.query(roomCol('diaries'), fb.where('author', '==', uid));
function diaryEntries(snap) {
  const t = (d) => ms(d.createdAt) || Date.now();
  return snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) })).sort((a, b) => t(a) - t(b));
}
const LOADING_HTML = '<p class="muted center" style="padding:40px 0">불러오는 중…</p>';
const NOT_MATCHED_HTML = '<section class="sec state"><p class="lead">이번 매칭에 포함되지 않았어요.</p></section>';
function tabDiary() {
  if (S.priv === undefined) return LOADING_HTML;
  if (!S.priv) return NOT_MATCHED_HTML;
  const name = S.priv.targetName, list = S.myDiary;
  return `<section class="sec target">${art('letter', 'sm')}<p class="eyebrow">마니또 일기</p>
      <h2 class="diary-lead">${esc(name)}님을 몰래 챙긴 일을<br>글과 캡처로 남겨 두세요</h2>
      <p class="muted small">지금은 나만 볼 수 있어요. 마니또가 끝나는 ${esc(fmtDate(toDate(S.room.endAt)))}에 방 사람들 모두에게 공개돼요.</p>
      ${canSend() ? `<button class="btn accent block" data-diary-new style="margin-top:20px">${ico('pen')}일기 쓰기</button>` : ''}
    </section>
    <section class="sec"><h2 class="sec-title">내가 쓴 일기${list?.length ? ` ${list.length}편` : ''}</h2>
      ${list === undefined ? '<p class="muted center">불러오는 중…</p>' : diaryList(list, canSend(), '아직 쓴 일기가 없어요.<br>몰래 한 일을 그날그날 적어 두면 마지막 날 다 같이 볼 수 있어요.')}</section>`;
}
function diaryList(list, editable, emptyMsg) {
  if (!list.length) return `<div class="empty">${emptyMsg}</div>`;
  let day = '';
  return `<div class="diary">${list.map(d => {
    S.diaryById[d.id] = d;
    const at = toDate(d.createdAt), dk = fmtDay(at);
    const head = dk !== day ? `<p class="diary-day">${esc(dk)}</p>` : ''; day = dk;
    const font = FONT_IDS.includes(d.font) ? d.font : 'gaegu';
    const img = SAFE_IMG.test(d.image || '') ? `<img class="diary-img" src="${d.image}" alt="캡처" data-diary-view="${esc(d.id)}">` : '';
    return `${head}<article class="diary-entry">
      ${d.text ? `<div class="letter paper-cream font-${font} diary-body">${esc(d.text)}</div>` : ''}${img}
      <div class="diary-meta"><span>${esc(fmtTime(at))}${d.editedAt ? ' · 고침' : ''}</span>${editable ? `<span class="diary-acts"><button type="button" class="linkbtn" data-diary-edit="${esc(d.id)}">고치기</button><button type="button" class="linkbtn danger" data-diary-del="${esc(d.id)}">지우기</button></span>` : ''}</div>
    </article>`;
  }).join('')}</div>`;
}
function diaryComposer(entry) {
  if (!S.priv) return;
  const name = S.priv.targetName;
  const st = { font: entry?.font || lsGet('manito.font', 'gaegu'), image: entry?.image || '' };
  if (!FONT_IDS.includes(st.font)) st.font = 'gaegu';
  if (!SAFE_IMG.test(st.image)) st.image = '';
  openModal(entry ? '일기 고치기' : '마니또 일기', `
    <p class="small muted" style="margin:0 0 16px">${esc(name)}님을 위해 몰래 한 일을 적어 두세요. 마니또가 끝날 때까지는 나만 볼 수 있어요.</p>
    <p class="pick-label">글씨체</p>
    <div class="fontpick">${FONTS.map(([id, n]) => `<button type="button" class="chip font-${id}" data-font="${id}" style="font-size:16px">${n}</button>`).join('')}</div>
    <div class="letter compose-paper paper-cream" data-paperbox><textarea maxlength="2000" placeholder="예) 오늘 ${esc(name)}님 책상에 몰래 귤 두 개를 두고 왔다."></textarea></div>
    <p class="pick-label" style="margin-top:20px">캡처 · 사진 (선택)</p>
    <label class="btn line block">${ico('camera')}캡처 고르기<input type="file" accept="image/*" hidden></label>
    <div data-preview class="center"></div>
    <p class="small muted">보낸 카톡이나 선물 화면을 캡처해 올리면 돼요. 일기 한 편에 한 장을 붙일 수 있어요.</p>
    <button class="btn accent block" data-save style="margin-top:16px">${ico('book')}${entry ? '고친 내용 저장' : '일기 저장'}</button>`, (el) => {
    const ta = el.querySelector('textarea'); ta.value = entry?.text || '';
    const pv = el.querySelector('[data-preview]');
    const sync = () => {
      el.querySelectorAll('[data-font]').forEach(b => b.classList.toggle('on', b.dataset.font === st.font));
      el.querySelector('[data-paperbox]').className = `letter compose-paper paper-cream font-${st.font}`;
    };
    const showImage = () => {
      pv.innerHTML = st.image ? `<img class="preview-img" src="${st.image}" alt="미리보기" style="margin-top:12px">
        <div class="textlinks" style="margin-top:4px"><button type="button" class="linkbtn danger" data-img-clear>사진 빼기</button></div>` : '';
      pv.querySelector('[data-img-clear]')?.addEventListener('click', () => { st.image = ''; showImage(); });
    };
    el.querySelectorAll('[data-font]').forEach(b => b.addEventListener('click', () => { st.font = b.dataset.font; lsSet('manito.font', st.font); sync(); }));
    el.querySelector('input[type=file]').addEventListener('change', async (e) => {
      const file = e.target.files[0]; e.target.value = ''; if (!file) return;
      pv.innerHTML = '<p class="muted" style="margin-top:12px">사진을 준비하는 중…</p>';
      try { st.image = await compressImage(file); } catch (err) { toast(err.message, 3500); }
      showImage();
    });
    el.querySelector('[data-save]').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const text = ta.value.trim();
      if (!text && !st.image) throw new Error('몰래 한 일을 적거나 캡처를 붙여 주세요.');
      if (Date.now() >= ms(S.room.endAt)) throw new Error('마니또가 끝나서 더 쓸 수 없어요.');
      if (entry) await fb.updateDoc(roomRef('diaries', entry.id), { font: st.font, text, image: st.image, editedAt: fb.serverTimestamp() });
      else await fb.addDoc(roomCol('diaries'), { author: S.user.uid, font: st.font, text, image: st.image, createdAt: fb.serverTimestamp() });
      closeModal(); toast(entry ? '일기를 고쳤어요' : '일기를 저장했어요');
    }));
    sync(); showImage();
  });
}
function viewDiaryImage(id) {
  const d = S.diaryById[id]; if (!d || !SAFE_IMG.test(d.image || '')) return;
  openModal('캡처', `<div class="viewer"><img src="${d.image}" alt="캡처"></div>
    <p class="small muted center" style="margin:10px 0">이미지를 <b>길게 눌러 저장</b>하거나 아래 버튼을 누르세요.</p>
    <a class="btn block" href="${d.image}" download="manito-diary-${esc(d.id)}.jpg">${ico('download')}이미지 저장</a>`);
}
// 마감 뒤 일기 탭 — 나의 마니또가 쓴 일기 · 내가 쓴 일기 · 다른 사람들의 일기(누르면 열림)
const myDiaryRevealHTML = () => S.myDiary === undefined ? '<p class="muted center">불러오는 중…</p>'
  : diaryList(S.myDiary, false, '이번 마니또에서는 일기를 쓰지 않았어요.');
async function loadDiaryReveal() {
  const box = () => document.getElementById('diaryBox');
  if (!box() || S.priv === undefined) return;   // 매칭 정보가 오면 탭을 다시 그리면서 다시 부른다
  if (!S.priv) { box().innerHTML = NOT_MATCHED_HTML; return; }
  const token = loadDiaryReveal.token = (loadDiaryReveal.token || 0) + 1;
  let R;
  try { R = await ensureResults(); }
  catch (e) {
    console.error(e);
    if (token !== loadDiaryReveal.token || !box()) return;
    box().innerHTML = `<section class="sec"><p class="muted center">일기를 준비하는 중이에요… (${esc(errMsg(e))})</p></section>`;
    loadDiaryReveal.tries = (loadDiaryReveal.tries || 0) + 1;
    if (loadDiaryReveal.tries <= 6) setTimeout(loadDiaryReveal, 4000);
    return;
  }
  const el = box(); if (!el || token !== loadDiaryReveal.token) return;
  const mine = R.rows.find(r => r.name === S.me?.name);
  const manito = mine && mine.manito !== '-' ? roster().find(m => m.n === mine.manito) : null;
  const targetOf = (n) => R.rows.find(r => r.manito === n)?.name || '';
  const others = roster().filter(m => m.u !== S.user.uid && m.u !== manito?.u);
  el.innerHTML = `
    ${manito ? `<section class="sec"><p class="eyebrow">나의 마니또가 쓴 일기</p><h2 class="diary-lead">${esc(manito.n)}님이 나를 몰래 챙긴 기록</h2>
      <div data-diary-of="${esc(manito.u)}"><p class="muted center">불러오는 중…</p></div></section>` : ''}
    <section class="sec"><p class="eyebrow">내가 쓴 일기</p><h2 class="diary-lead">내가 ${esc(S.priv.targetName)}님을 몰래 챙긴 기록</h2>
      <div id="myDiaryBox">${myDiaryRevealHTML()}</div></section>
    ${others.length ? `<section class="sec"><h2 class="sec-title">다른 사람들의 마니또 일기</h2>
      <p class="small muted" style="margin:0">이름을 누르면 그 사람이 마니띠를 몰래 챙긴 기록이 열려요. 화살표 오른쪽 사람이 마니띠예요.</p>
      ${others.length > 12 ? '<input type="text" data-diary-filter placeholder="이름으로 찾기" style="margin:14px 0 2px">' : ''}
      <div class="diary-people">${others.map(m => `<div class="diary-person" data-name="${esc(`${m.n} ${targetOf(m.n)}`.toLowerCase())}">
        <button type="button" data-diary-open="${esc(m.u)}" data-who="${esc(m.n)}"><span><b>${esc(m.n)}</b> <span class="muted">→ ${esc(targetOf(m.n))}</span></span>${ico('chev')}</button>
        <div class="diary-panel" data-diary-of="${esc(m.u)}" hidden></div></div>`).join('')}</div></section>` : ''}`;
  bindDiary(el);
  if (manito) fillDiary(manito.u, el.querySelector(`[data-diary-of="${manito.u}"]`), `${esc(manito.n)}님은 일기를 남기지 않았어요.`);
}
async function fillDiary(uid, holder, emptyMsg) {
  if (!holder) return;
  try {
    if (!S.diaryCache[uid]) S.diaryCache[uid] = diaryEntries(await fb.getDocs(diaryQuery(uid)));
    if (!holder.isConnected) return;
    holder.innerHTML = diaryList(S.diaryCache[uid], false, emptyMsg);
    holder.dataset.filled = '1';
    bindDiary(holder);
  } catch (e) {
    console.error(e);
    if (holder.isConnected) holder.innerHTML = `<p class="muted center small">일기를 불러오지 못했어요. 이름을 다시 눌러 주세요. (${esc(errMsg(e))})</p>`;
  }
}
function bindDiary(el) {
  el.querySelectorAll('[data-diary-new]').forEach(b => b.addEventListener('click', () => diaryComposer(null)));
  el.querySelectorAll('[data-diary-edit]').forEach(b => b.addEventListener('click', () => { const d = S.diaryById[b.dataset.diaryEdit]; if (d) diaryComposer(d); }));
  el.querySelectorAll('[data-diary-del]').forEach(b => b.addEventListener('click', () => {
    if (!confirm('이 일기를 지울까요? 지운 일기는 되살릴 수 없어요.')) return;
    busy(b, async () => { await fb.deleteDoc(roomRef('diaries', b.dataset.diaryDel)); toast('일기를 지웠어요'); });
  }));
  el.querySelectorAll('[data-diary-view]').forEach(b => b.addEventListener('click', () => viewDiaryImage(b.dataset.diaryView)));
  el.querySelectorAll('[data-diary-open]').forEach(b => b.addEventListener('click', () => {
    const wrap = b.closest('.diary-person'), panel = wrap.querySelector('[data-diary-of]');
    const open = !wrap.classList.contains('open');
    wrap.classList.toggle('open', open); panel.hidden = !open;
    if (open && panel.dataset.filled !== '1') {
      panel.innerHTML = '<p class="muted center small">불러오는 중…</p>';
      fillDiary(b.dataset.diaryOpen, panel, `${esc(b.dataset.who)}님은 일기를 남기지 않았어요.`);
    }
  }));
  el.querySelector('[data-diary-filter]')?.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    el.querySelectorAll('.diary-person').forEach(p => { p.hidden = q && !p.dataset.name.includes(q); });
  });
}

/* ───────────── 새 편지 표시 ───────────── */
function theirCount(which) {
  const list = which === 'to' ? S.toMsgs : S.fromMsgs, role = which === 'to' ? 'friend' : 'manito';
  return list.filter(m => m.from === role).length;
}
function seenKey(which) { const c = which === 'to' ? S.priv?.giveChat : S.priv?.getChat; return c ? `manito.seen.${c}` : null; }
function markSeen() {
  if (S.tab !== 'to' && S.tab !== 'from') return;
  const k = seenKey(S.tab); if (k) lsSet(k, theirCount(S.tab));
  updateBadges();
}
function updateBadges() {
  ['to', 'from'].forEach(w => {
    const b = document.querySelector(`[data-badge="${w}"]`); if (!b) return;
    const k = seenKey(w); const n = k ? theirCount(w) - lsGet(k, 0) : 0;
    if (S.tab === w && n > 0) { lsSet(k, theirCount(w)); b.hidden = true; return; }
    b.hidden = n <= 0; b.textContent = n;
  });
}

/* ───────────── 이벤트 연결 ───────────── */
function bindRoom() {
  $app.querySelector('[data-act=copyLink]')?.addEventListener('click', () => copyText(shareLink(), '링크를 복사했어요'));
  $app.querySelector('[data-act=copyInvite]')?.addEventListener('click', () => {
    const r = S.room, pw = savedRoomPw(S.roomId);
    copyText(`🎁 [${r.title}] 마니또에 초대합니다!\n아래 링크를 눌러 카톡 대화명과 비밀번호로 가입한 뒤, 방 비밀번호를 넣어 참가해 주세요 💌${pw ? `\n🔑 방 비밀번호: ${pw}` : ''}\n⏰ 참가 마감: ${fmtDate(toDate(r.matchAt))}\n🏁 마니또 마감: ${fmtDate(toDate(r.endAt))}${r.budget ? `\n💰 선물 예산: ${r.budget}` : ''}\n👉 ${shareLink()}`, '초대 메시지를 복사했어요. 카톡방에 붙여 넣으세요!');
  });
  $app.querySelector('[data-act=showMembers]')?.addEventListener('click', (e) => busy(e.currentTarget, () => showMembers()));
  $app.querySelector('[data-act=headMembers]')?.addEventListener('click', () => showMembersModal());
  $app.querySelector('#joinForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    busy(f.querySelector('[data-submit]'), async () => {
      const name = getStoredName(); if (!name) throw new Error('로그아웃한 뒤 다시 로그인해 주세요.');
      const pw = f.pw.value.trim();
      if (!pw) throw new Error('방 비밀번호를 넣어 주세요.');
      if (Date.now() >= ms(S.room.matchAt)) throw new Error('모집이 마감되어 새로 참가할 수 없어요.');
      await assertNameFree(name);
      // 비밀번호 열쇠와 참가 기록을 한 번에 쓴다 — 열쇠가 틀리면 보안 규칙이 둘 다 거절한다
      const key = await roomKey(S.roomId, pw);
      const batch = fb.writeBatch(db);
      batch.set(roomRef('joins', S.user.uid), { key, at: fb.serverTimestamp() });
      batch.set(roomRef('members', S.user.uid), { name, joinedAt: fb.serverTimestamp() });
      try { await batch.commit(); } catch (err) {
        if (String(err?.code || '').includes('permission-denied')) throw new Error('방 비밀번호가 맞지 않아요.');
        throw err;
      }
      lsSet(`manito.roompw.${S.roomId}`, pw);
      rememberRoom(S.roomId).catch((err) => console.warn('remember room', err?.code || err));
      toast('참가 완료! 모집 마감 후 매칭돼요.');
    });
  });
  $app.querySelectorAll('[data-act=logout]').forEach(b => b.addEventListener('click', async () => {
    await fb.signOut(auth); toast('로그아웃했어요'); route();
  }));
  $app.querySelector('[data-act=leave]')?.addEventListener('click', (e) => {
    if (!confirm('참가를 취소할까요?')) return;
    const roomId = S.roomId;
    busy(e.currentTarget, async () => {
      await fb.deleteDoc(roomRef('members', S.user.uid));
      forgetRoom(roomId).catch((err) => console.warn('forget room', err?.code || err));
    });
  });
  $app.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));
}
async function assertNameFree(name) {
  const snap = await fb.getDocs(fb.query(roomCol('members'), fb.where('name', '==', name), fb.limit(2)));
  if (snap.docs.some(d => d.id !== S.user.uid)) throw new Error('이 방에 같은 이름으로 참가한 사람이 있어요. 방을 만든 사람에게 말씀해 주세요.');
}
function bindTab(el) {
  bindDiary(el);
  el.querySelectorAll('[data-compose]').forEach(b => b.addEventListener('click', () => composer(b.dataset.compose, b.dataset.chat)));
  el.querySelectorAll('[data-unwrap]').forEach(w => w.addEventListener('click', () => {
    const opened = lsGet('manito.opened', []); opened.push(w.dataset.unwrap); lsSet('manito.opened', opened.slice(-300));
    toast('선물이 도착했어요'); renderTabBody();
  }));
  el.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => {
    const m = findMsg(b.dataset.view); if (!m || !SAFE_IMG.test(m.image || '')) return;
    openModal('기프티콘', `<div class="viewer"><img src="${m.image}" alt="기프티콘"></div>
      <p class="small muted center" style="margin:10px 0">이미지를 <b>길게 눌러 저장</b>하거나 아래 버튼을 누르세요.</p>
      <a class="btn block" href="${m.image}" download="gifticon-${esc(m.id)}.jpg">${ico('download')}이미지 저장</a>`);
  }));
  el.querySelector('[data-guess-filter]')?.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    el.querySelectorAll('[data-pick]').forEach(c => { c.hidden = q && !c.dataset.name.includes(q); });
  });
  el.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => {
    el.querySelectorAll('[data-pick]').forEach(x => x.classList.toggle('on', x === b));
    const btn = el.querySelector('[data-act=submitGuess]');
    btn.disabled = false; btn.textContent = `“${rosterName(b.dataset.pick)}”(으)로 제출`; btn.dataset.pick = b.dataset.pick;
  }));
  el.querySelector('[data-act=submitGuess]')?.addEventListener('click', (e) => {
    const pick = e.currentTarget.dataset.pick; if (!pick) return;
    busy(e.currentTarget, async () => {
      await fb.setDoc(roomRef('guesses', S.user.uid), { guessUid: pick, guessName: rosterName(pick).slice(0, 20), at: fb.serverTimestamp() });
      toast('답을 제출했어요! 마감 후 결과를 확인하세요.');
    });
  });
}

/* ───────────── 설정 안내(Firebase 미설정) ───────────── */
function renderSetup() {
  $app.innerHTML = `<section class="card setup"><h1>⚙️ 처음 한 번만 설정해 주세요</h1>
    <p>이 앱은 참가자끼리 편지와 기프티콘을 주고받기 위해 무료 <b>Firebase</b>(구글) 저장소를 사용해요.
    아직 <code>firebase-config.js</code>에 프로젝트 정보가 입력되지 않았어요.</p>
    <ol class="steps">
      <li>Firebase 콘솔에서 프로젝트를 만들고 <b>Authentication → 이메일/비밀번호</b>를 사용 설정해요.</li>
      <li><b>Firestore Database</b>를 만들고, 저장소의 <code>manito/firestore.rules</code> 내용을 규칙 탭에 붙여 넣어 게시해요.</li>
      <li>프로젝트 설정 → 웹 앱 추가 → 나오는 설정값을 <code>manito/firebase-config.js</code>에 붙여 넣어요.</li>
    </ol>
    <p class="muted small">자세한 방법은 저장소의 <code>manito/README.md</code>를 보세요.</p></section>`;
}

/* ───────────── 시작 ───────────── */
if (!configured) {
  renderSetup();
} else {
  app = fb.initializeApp(useEmulator ? { apiKey: 'demo-key', authDomain: 'localhost', projectId: 'demo-manito' } : firebaseConfig);
  auth = fb.getAuth(app);
  db = fb.getFirestore(app);
  if (useEmulator) {
    fb.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    fb.connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
  fb.onAuthStateChanged(auth, (user) => {
    if (user && String(user.email || '').endsWith(`@${CODE_DOMAIN}`)) {
      try { localStorage.removeItem('manito.code'); } catch { /* 무시 */ }
      fb.signOut(auth);
      return;
    }
    const changed = (S.user?.uid || null) !== (user?.uid || null);
    S.user = user;
    if (changed) S.myRooms = null;
    if (!S.authReady) { S.authReady = true; route(); return; }
    if (changed && !quietAuth) route();
  });
}
