function isTokenActive(token) {
  if (!token) return false;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    return !payload?.exp || payload.exp * 1000 > Date.now();
  } catch {
    return false;
  }
}

function readSavedToken() {
  try {
    const token = window.localStorage.getItem('cybersafe_token') || '';
    if (token && !isTokenActive(token)) {
      window.localStorage.removeItem('cybersafe_token');
      window.localStorage.removeItem('cybersafe_user');
      return '';
    }
    return token;
  } catch {
    return '';
  }
}

function readSavedUser(token) {
  if (!token) return null;
  try {
    const raw = window.localStorage.getItem('cybersafe_user');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.id === 'number' && typeof parsed.display_name === 'string') {
      return { id: parsed.id, email: parsed.email, display_name: parsed.display_name };
    }
  } catch { /* Ignore malformed cache */ }
  return null;
}

function saveSessionCache(token, user) {
  try {
    if (token) window.localStorage.setItem('cybersafe_token', token);
    if (user) {
      window.localStorage.setItem('cybersafe_user', JSON.stringify({
        id: user.id,
        email: user.email,
        display_name: user.display_name,
      }));
    }
  } catch { /* Storage can be disabled in private or sandboxed contexts. */ }
}

function removeSessionCache() {
  try {
    window.localStorage.removeItem('cybersafe_token');
    window.localStorage.removeItem('cybersafe_user');
  } catch { /* The in-memory session is still cleared. */ }
}

const DEFAULT_CAMPAIGNS = [
  { code: 'canh-giac-lua-dao', title: 'Nhận diện lừa đảo', topic: 'Phishing • giả mạo • social engineering', icon: '🎣' },
  { code: 'tai-khoan-xac-thuc', title: 'Tài khoản & xác thực', topic: 'Mật khẩu • MFA • quyền ứng dụng', icon: '🔐' },
  { code: 'thiet-bi-mang', title: 'Thiết bị & kết nối', topic: 'Wi-Fi • USB • mã độc • cập nhật', icon: '💻' },
  { code: 'du-lieu-rieng-tu', title: 'Dữ liệu & quyền riêng tư', topic: 'Sao lưu • dữ liệu • AI • chia sẻ', icon: '🛡️' },
  { code: 'lam-viec-an-toan', title: 'Làm việc an toàn', topic: 'Bảo mật nơi làm việc • ứng phó sự cố', icon: '🚦' },
];

function campaignByCode(code) {
  return DEFAULT_CAMPAIGNS.find((item) => item.code === code) || DEFAULT_CAMPAIGNS[0];
}

function blankQuestion(difficulty = 'Cơ bản') {
  return {
    question: '',
    context: '',
    choices: ['', '', '', ''],
    correct_index: 0,
    explanation: '',
    difficulty,
  };
}

function emptyBuilder(campaignCode = 'canh-giac-lua-dao') {
  const camp = campaignByCode(campaignCode);
  return {
    mode: 'new', // 'new' | 'draft' | 'quiz'
    editorTab: 'cards', // 'cards' | 'bulk'
    bulkText: '',
    quizId: null,
    draftId: null,
    isCore: false,
    isPublished: true,
    campaignCode: camp.code,
    title: '',
    category: camp.topic,
    description: '',
    questions: [blankQuestion(), blankQuestion(), blankQuestion()],
  };
}

const initialToken = readSavedToken();
const initialUser = readSavedUser(initialToken);

const state = {
  token: initialToken,
  user: initialUser,
  authVerifying: Boolean(initialToken),
  page: 'home',
  afterLogin: { page: 'home' },
  authAttempt: 0,
  campaignRequest: 0,
  resultRequest: 0,
  game: null,
  playMode: 'branching',
  playerCampaignFilter: 'all',
  playerCampaignPages: {},
  leaderboard: { scope: 'all', metric: 'avg', revision: 0 },
  resultsCache: null,
  resultsFilter: 'all',
  mistakesFilter: 'all',
  mistakesCampaignFilter: 'all',
  activeReview: null,
  adminCampaignFilter: 'all',
  accountList: { query: '', roleFilter: 'admins', offset: 0, revision: 0, editingUserId: null, showCreateForm: false },
  feedbackInbox: { difficulty: '', pageSize: 20, page: 1, revision: 0 },
  builder: emptyBuilder(),
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const homeMarkup = $('#page-content').innerHTML;
const esc = (value = '') => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

const ACCOUNT_PAGE_SIZE = 20;
const FEEDBACK_PAGE_SIZES = [20, 30, 40, 50];
const CAMPAIGN_PAGE_SIZE = 3;
const difficultyLabels = { easy: 'Dễ', medium: 'Vừa', hard: 'Khó' };
const roleLabels = {
  player: 'Người chơi',
  admin: 'Quản trị viên thường',
  super_admin: 'Quản trị viên cấp cao',
};
const hasAdminAccess = () => ['admin', 'super_admin'].includes(state.user?.role);
const hasSeniorAdminAccess = () => state.user?.role === 'super_admin';
const sameViewer = (a, b) => (a?.id ?? null) === (b?.id ?? null);

function cleanExplanation(text = '', isCorrect = true) {
  const raw = String(text || '').trim();
  if (isCorrect) return raw;
  return raw.replace(/^(Chính xác|Xuất sắc|Tỉnh táo|Tuyệt vời|Tuyệt lắm|Đúng vậy|Đúng rồi|Làm tốt lắm|Chuẩn xác)!\s*/i, '');
}

function scoreTier(score = 0) {
  const val = Number(score) || 0;
  if (val >= 85) {
    return {
      label: 'Lá chắn Vững vàng',
      risk: 'Rủi ro rất thấp',
      hygiene: 'Vệ sinh an toàn: Tốt',
      klass: 'tier-great',
      color: '#287d69',
      track: '#d8efe3',
      icon: '🛡️',
      mascot: 'happy',
      advice: 'Xuất sắc! Bạn có phản xạ nhận diện mối đe dọa rất tốt và biết cách tự bảo vệ an toàn.',
    };
  }
  if (val >= 70) {
    return {
      label: 'Người dùng Tỉnh táo',
      risk: 'Rủi ro thấp',
      hygiene: 'Vệ sinh an toàn: Khá',
      klass: 'tier-good',
      color: '#4b9c86',
      track: '#dff0e7',
      icon: '🌿',
      mascot: 'happy',
      advice: 'Làm tốt lắm! Bạn đã xử lý an toàn phần lớn tình huống, hãy xem lại vài câu sai để đạt điểm tuyệt đối.',
    };
  }
  if (val >= 50) {
    return {
      label: 'Đang rèn phản xạ',
      risk: 'Rủi ro trung bình',
      hygiene: 'Cần củng cố thói quen số',
      klass: 'tier-warn',
      color: '#cf8428',
      track: '#faecd6',
      icon: '🧭',
      mascot: 'think',
      advice: 'Bạn đã nắm được kiến thức cơ bản nhưng vẫn còn một số lỗ hổng dễ bị kẻ gian khai thác. Cùng ôn lại nhé!',
    };
  }
  return {
    label: 'Cần cảnh giác cao',
    risk: 'Rủi ro cao',
    hygiene: 'Dễ mắc bẫy lừa đảo',
    klass: 'tier-danger',
    color: '#c85a48',
    track: '#fae2dc',
    icon: '⚠️',
    mascot: 'sad',
    advice: 'Đừng nản nhé! Mỗi tình huống sai bên dưới chính là một bài học thực tế giúp bạn tránh mất tài khoản ngoài đời.',
  };
}

const CIA_DIMENSIONS = [
  { key: 'confidentiality', code: 'C', short: 'Bảo mật (C)', label: 'Bảo mật thông tin (Confidentiality)', icon: '🔒', color: '#287d69' },
  { key: 'integrity', code: 'I', short: 'Toàn vẹn (I)', label: 'Toàn vẹn dữ liệu (Integrity)', icon: '🧩', color: '#2f6ec9' },
  { key: 'availability', code: 'A', short: 'Sẵn sàng (A)', label: 'Tính sẵn sàng (Availability)', icon: '⚡', color: '#7d53c7' },
  { key: 'hygiene', code: 'H', short: 'Security Hygiene', label: 'Vệ sinh an toàn số (Security Hygiene)', icon: '🧼', color: '#c4791b' },
];

function postureToneClass(tone = '') {
  if (tone === 'excellent') return 'tier-great';
  if (tone === 'good') return 'tier-good';
  if (tone === 'warn') return 'tier-warn';
  if (tone === 'danger') return 'tier-danger';
  return 'tier-good';
}

function dimensionBarColor(val = 100, fallback = '#287d69') {
  const n = Number(val) || 0;
  if (n >= 80) return fallback;
  if (n >= 55) return '#cf8428';
  return '#c85a48';
}

function dimensionCostBadgesMarkup(costs, isCorrect = false) {
  if (isCorrect) {
    return '<div class="cia-cost-row"><span class="cia-cost-chip is-safe">🛡️ Bảo toàn 100% chỉ số CIA &amp; Security Hygiene</span></div>';
  }
  if (!costs || typeof costs !== 'object') return '';
  const items = CIA_DIMENSIONS.filter((d) => Number(costs[d.key] || 0) > 0);
  if (!items.length) return '';
  return `<div class="cia-cost-row" aria-label="Tác động lên chỉ số CIA và Security Hygiene">
    ${items.map((d) => `<span class="cia-cost-chip is-loss">${d.icon} ${esc(d.short)} <b>-${Number(costs[d.key])}</b></span>`).join('')}
  </div>`;
}

function ciaMetersGridMarkup(dimensions = {}) {
  return `<div class="cia-meters-grid">
    ${CIA_DIMENSIONS.map((d) => {
      const val = Math.max(0, Math.min(100, Math.round(Number(dimensions[d.key] ?? 100))));
      const barColor = dimensionBarColor(val, d.color);
      return `
        <div class="cia-meter-card">
          <div class="cia-meter-top">
            <span class="cia-meter-label">${d.icon} <b>${esc(d.short)}</b></span>
            <strong class="cia-meter-val" style="color:${barColor}">${val}<small>/100</small></strong>
          </div>
          <div class="cia-meter-sub">${esc(d.label)}</div>
          <div class="cia-meter-track"><span style="width:${val}%;background:${barColor}"></span></div>
        </div>`;
    }).join('')}
  </div>`;
}

function scoreRingSvg(score = 0, size = 128) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(score) || 0)));
  const tier = scoreTier(clamped);
  const stroke = 11;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (clamped / 100) * circumference;
  return `
    <div class="score-ring ${tier.klass}" style="width:${size}px;height:${size}px">
      <svg viewBox="0 0 ${size} ${size}" aria-hidden="true">
        <circle cx="${size / 2}" cy="${size / 2}" r="${radius}" fill="none" stroke="${tier.track}" stroke-width="${stroke}" />
        <circle cx="${size / 2}" cy="${size / 2}" r="${radius}" fill="none" stroke="${tier.color}" stroke-width="${stroke}"
          stroke-linecap="round" stroke-dasharray="${circumference.toFixed(2)}" stroke-dashoffset="${dashOffset.toFixed(2)}"
          transform="rotate(-90 ${size / 2} ${size / 2})" />
      </svg>
      <div class="score-ring-label">
        <strong>${clamped}</strong>
        <span>/100 điểm</span>
      </div>
    </div>`;
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (state.token && options.auth !== false) headers.Authorization = `Bearer ${state.token}`;
  let response;
  try {
    response = await fetch(path, {
      method: options.method || 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: 'no-store',
    });
  } catch {
    throw new Error('Không kết nối được máy chủ. Kiểm tra server và thử tải lại trang.');
  }
  let body;
  try { body = await response.json(); } catch { body = {}; }
  if (!response.ok || body.success === false) {
    const detail = body.detail || body.message || 'Đã xảy ra lỗi, vui lòng thử lại.';
    const message = (Array.isArray(detail) && detail[0]?.msg)
      ? detail[0].msg
      : (typeof detail === 'string' ? detail : 'Dữ liệu gửi lên chưa hợp lệ.');
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return body.data ?? body;
}

function toast(message, type = '') {
  const host = $('#toast-region');
  const item = document.createElement('div');
  item.className = `toast ${type}`;
  item.textContent = message;
  host.append(item);
  setTimeout(() => item.remove(), 3900);
}

function setPasswordVisibility(button, visible) {
  const field = document.getElementById(button.getAttribute('aria-controls'));
  if (!field) return;
  field.type = visible ? 'text' : 'password';
  button.textContent = visible ? 'Ẩn' : 'Hiện';
  button.setAttribute('aria-label', visible ? 'Ẩn mật khẩu' : 'Hiện mật khẩu');
}

function maskAuthPasswords() {
  $$('#auth-view [data-action="toggle-password"]').forEach((button) => setPasswordVisibility(button, false));
}

function setAuthMode(mode) {
  maskAuthPasswords();
  const isLogin = mode === 'login';
  $('#login-form').classList.toggle('hidden', !isLogin);
  $('#register-form').classList.toggle('hidden', isLogin);
  $$('.auth-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.authMode === mode));
  $('#auth-heading').textContent = isLogin ? 'Mừng bạn quay lại!' : 'Tạo tài khoản mới';
  $('#auth-subtitle').textContent = isLogin
    ? 'Đăng nhập để tiếp tục hành trình an toàn số.'
    : 'Tham gia cùng các bạn Chibi và bắt đầu luyện tập.';
}

function syncTopbarAuthUI() {
  const authState = state.user ? 'authenticated' : (state.authVerifying ? 'verifying' : 'guest');
  document.documentElement.dataset.authState = authState;
  $('#guest-login-btn').classList.toggle('hidden', authState !== 'guest');
  $('#auth-loading-pill')?.classList.toggle('hidden', authState !== 'verifying');
  $('#user-menu').classList.toggle('hidden', !state.user);
  $('#user-name').textContent = state.user?.display_name || '';
  $('#user-avatar').textContent = state.user ? (state.user.display_name || 'C').trim().charAt(0).toUpperCase() : '';
  $('#user-role').textContent = roleLabels[state.user?.role] || '';
  $('#admin-nav').classList.toggle('hidden', !hasSeniorAdminAccess());
  const quizMenu = $('#admin-quizzes-nav');
  quizMenu.classList.toggle('hidden', !hasAdminAccess());
  quizMenu.textContent = hasSeniorAdminAccess() ? 'Bộ đề chiến dịch' : 'Bộ đề của tôi';
  $('#admin-feedback-nav').classList.toggle('hidden', !hasAdminAccess());
  $('#admin-users-nav').classList.toggle('hidden', !hasAdminAccess());
}

const ADMIN_PAGES = new Set([
  'admin-quizzes', 'quiz-editor', 'admin-users', 'admin', 'admin-feedback',
]);
const VALID_PAGES = new Set(['home', 'campaigns', 'leaderboard', 'results', ...ADMIN_PAGES]);

function buildRouteHash() {
  const page = state.page || 'home';
  if (page === 'home') return '#home';
  const params = new URLSearchParams();
  if (page === 'campaigns') {
    if (state.playerCampaignFilter && state.playerCampaignFilter !== 'all') params.set('c', state.playerCampaignFilter);
    const nonFirstPages = Object.entries(state.playerCampaignPages || {})
      .filter(([, p]) => Number(p) > 1)
      .map(([code, p]) => `${code}:${Number(p)}`)
      .join(',');
    if (nonFirstPages) params.set('pages', nonFirstPages);
  } else if (page === 'leaderboard') {
    if (state.leaderboard.scope && state.leaderboard.scope !== 'all') params.set('c', state.leaderboard.scope);
    if (state.leaderboard.metric && state.leaderboard.metric !== 'avg') params.set('m', state.leaderboard.metric);
  } else if (page === 'results') {
    if (state.activeReview?.result?.id) params.set('attempt', String(state.activeReview.result.id));
  } else if (page === 'admin-quizzes') {
    if (state.adminCampaignFilter && state.adminCampaignFilter !== 'all') params.set('c', state.adminCampaignFilter);
  } else if (page === 'admin-feedback') {
    if (state.feedbackInbox.difficulty) params.set('d', state.feedbackInbox.difficulty);
    if (state.feedbackInbox.pageSize && state.feedbackInbox.pageSize !== 20) params.set('size', String(state.feedbackInbox.pageSize));
    if ((state.feedbackInbox.page || 1) > 1) params.set('p', String(state.feedbackInbox.page));
  } else if (page === 'quiz-editor') {
    if (state.builder.mode === 'quiz' && state.builder.quizId) params.set('quiz', String(state.builder.quizId));
    else if (state.builder.draftId) params.set('draft', String(state.builder.draftId));
    else if (state.builder.campaignCode) params.set('c', state.builder.campaignCode);
  }
  const qs = params.toString();
  return qs ? `#${page}?${qs}` : `#${page}`;
}

function syncUrlHash(replace = false) {
  const nextHash = buildRouteHash();
  if (window.location.hash === nextHash) return;
  if (replace) window.history.replaceState(null, '', nextHash);
  else window.history.pushState(null, '', nextHash);
}

function parseLocationRoute() {
  const raw = (window.location.hash || '').replace(/^#/, '');
  if (!raw || raw === 'home') return { page: 'home', params: new URLSearchParams() };
  if (raw === 'auth-view') return { page: 'home', openAuth: true, params: new URLSearchParams() };
  if (raw === 'campaign-showcase') return { page: 'home', showcase: true, params: new URLSearchParams() };
  const [rawPage, rawQuery = ''] = raw.split('?');
  const page = VALID_PAGES.has(rawPage) ? rawPage : 'home';
  return { page, params: new URLSearchParams(rawQuery) };
}

async function restoreRouteFromUrl(fromHistory = false) {
  const route = parseLocationRoute();
  const { page, params } = route;
  if (state.authVerifying && page !== 'home' && (!state.user || ADMIN_PAGES.has(page))) {
    state.afterLogin = { page, restoreFromHash: true };
    return;
  }

  if (page === 'campaigns') {
    state.playerCampaignFilter = params.get('c') || 'all';
    const pagesMap = {};
    (params.get('pages') || '').split(',').filter(Boolean).forEach((pair) => {
      const [code, num] = pair.split(':');
      if (code && Number(num) > 1) pagesMap[code] = Number(num);
    });
    state.playerCampaignPages = pagesMap;
  } else if (page === 'leaderboard') {
    state.leaderboard.scope = params.get('c') || 'all';
    state.leaderboard.metric = params.get('m') === 'best' ? 'best' : 'avg';
  } else if (page === 'admin-quizzes') {
    state.adminCampaignFilter = params.get('c') || 'all';
  } else if (page === 'admin-feedback') {
    state.feedbackInbox.difficulty = params.get('d') || '';
    const reqSize = Number(params.get('size') || 20);
    state.feedbackInbox.pageSize = FEEDBACK_PAGE_SIZES.includes(reqSize) ? reqSize : 20;
    state.feedbackInbox.page = Math.max(1, Number(params.get('p') || 1));
  } else if (page === 'results' && params.get('attempt') && state.user) {
    state.page = 'results';
    state.game = null;
    $$('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.page === 'results'));
    await viewResult(Number(params.get('attempt')));
    return;
  } else if (page === 'quiz-editor' && hasAdminAccess()) {
    if (params.get('quiz')) {
      await editLiveQuiz(Number(params.get('quiz')));
      return;
    }
    if (params.get('draft')) {
      await loadDraft(Number(params.get('draft')));
      return;
    }
    if (params.get('c')) {
      state.builder = emptyBuilder(params.get('c'));
    }
  }

  await navigate(page, undefined, { replaceHash: true, skipHashSync: fromHistory });
}

function showApp(page = 'home', campaignCode, options = {}) {
  state.authAttempt += 1;
  maskAuthPasswords();
  $('#auth-view').classList.add('hidden');
  $('#app-view').classList.remove('hidden');
  syncTopbarAuthUI();
  navigate(page, campaignCode, options);
  if (hasSeniorAdminAccess()) refreshAdminBadge();
}

function showLogin(page = 'home', campaignCode) {
  state.afterLogin = { page, campaignCode };
  $('#app-view').classList.add('hidden');
  $('#auth-view').classList.remove('hidden');
  setAuthMode('login');
  $('#login-form input[name="email"]').focus();
}

function enterAuthenticatedApp(user) {
  state.user = user;
  state.authVerifying = false;
  saveSessionCache(state.token, user);
  const pending = state.afterLogin || { page: 'home' };
  state.afterLogin = { page: 'home' };
  $('#auth-view').classList.add('hidden');
  $('#app-view').classList.remove('hidden');
  syncTopbarAuthUI();
  if (hasSeniorAdminAccess()) refreshAdminBadge();
  if (pending.restoreFromHash) {
    restoreRouteFromUrl(true);
  } else {
    navigate(pending.page || 'home', pending.campaignCode);
  }
}

function clearSession() {
  state.token = '';
  state.user = null;
  state.authVerifying = false;
  state.game = null;
  state.playMode = 'branching';
  state.playerCampaignFilter = 'all';
  state.playerCampaignPages = {};
  state.leaderboard = { scope: 'all', metric: 'avg', revision: 0 };
  state.resultsCache = null;
  state.mistakesFilter = 'all';
  state.mistakesCampaignFilter = 'all';
  state.activeReview = null;
  state.afterLogin = { page: 'home' };
  state.accountList = { query: '', roleFilter: 'admins', offset: 0, revision: 0, editingUserId: null, showCreateForm: false };
  state.feedbackInbox = { difficulty: '', pageSize: 20, page: 1, revision: 0 };
  state.builder = emptyBuilder();
  removeSessionCache();
  $('#login-form').reset();
  $('#register-form').reset();
  showApp('home', undefined, { replaceHash: true });
}

async function refreshAdminBadge() {
  if (!hasSeniorAdminAccess()) return;
  const viewer = state.user;
  try {
    const items = await api('/api/admin/inbox');
    if (!sameViewer(state.user, viewer)) return;
    $('#admin-badge').textContent = items.length;
    $('#admin-badge').classList.toggle('hidden', items.length === 0);
  } catch { /* The page itself will show any permission or connection error. */ }
}

function stickman(type = 'happy', extraClass = '') {
  const faces = {
    happy: '<path class="face" d="M65 35 q4 5 8 0 M82 35 q4 5 8 0 M67 46 q8 10 17 0"/>',
    sad: '<path class="face" d="M65 39 q4 -5 8 0 M82 39 q4 -5 8 0 M68 52 q7 -8 15 0"/><path class="tear" d="M59 48 q-5 8 0 11 q5 -3 0 -11 M96 48 q-5 8 0 11 q5 -3 0 -11"/>',
    think: '<path class="face" d="M65 35 q4 5 8 0 M82 35 q4 5 8 0 M70 49 q6 -5 12 0"/><circle class="thought" cx="111" cy="26" r="4"/><circle class="thought" cx="123" cy="15" r="7"/>',
    guide: '<path class="face" d="M65 35 q4 5 8 0 M82 35 q4 5 8 0 M68 47 q7 8 16 0"/><path class="accent-line" d="M104 89 l15 -14"/>',
  };
  const pose = type === 'sad'
    ? 'M75 61 L75 122 M75 77 L40 105 M75 77 L110 105 M75 122 L54 156 M75 122 L96 156'
    : type === 'think'
      ? 'M75 61 L75 122 M75 78 L45 99 M75 78 L105 65 M75 122 L48 165 M75 122 L102 165'
      : 'M75 61 L75 122 M75 78 L39 100 M75 78 L112 95 M75 122 L46 166 M75 122 L106 166';
  return `<svg class="stickman-svg ${extraClass}" viewBox="0 0 150 190" role="img" aria-label="Bạn Chibi ${type === 'happy' ? 'vui vẻ' : type === 'sad' ? 'buồn' : 'đang suy nghĩ'}"><circle class="head" cx="75" cy="37" r="23"/><path class="line" d="${pose}"/>${faces[type] || faces.happy}</svg>`;
}

async function navigate(page, campaignCode, options = {}) {
  if (page === 'feedback') page = 'results';
  if (!state.user && !state.authVerifying && ['campaigns', 'results', 'leaderboard'].includes(page)) {
    showLogin(page, campaignCode);
    return;
  }
  if (state.authVerifying && page !== 'home' && (!state.user || ADMIN_PAGES.has(page))) {
    state.afterLogin = { page, campaignCode };
    return;
  }
  if (ADMIN_PAGES.has(page) && !hasAdminAccess()) {
    toast('Khu vực này chỉ dành cho quản trị viên.', 'error');
    if (state.page !== 'home') navigate('home', undefined, { replaceHash: true });
    return;
  }
  if (page === 'admin' && !hasSeniorAdminAccess()) {
    toast('Chỉ quản trị viên cấp cao được duyệt bộ đề.', 'error');
    return;
  }
  state.page = page;
  state.game = null;
  state.activeReview = null;
  state.resultRequest += 1;
  if (!options.skipHashSync) syncUrlHash(Boolean(options.replaceHash));
  const activePage = page === 'quiz-editor' ? 'admin-quizzes' : page;
  $$('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.page === activePage));
  if (page === 'home') renderHome();
  if (page === 'campaigns') renderCampaigns(campaignCode);
  if (page === 'results') renderResults();
  if (page === 'leaderboard') renderCampaignLeaderboard();
  if (page === 'admin') renderAdmin();
  if (page === 'admin-quizzes') renderAdminQuizzes();
  if (page === 'admin-feedback') renderAdminFeedback();
  if (page === 'quiz-editor') renderQuizEditor();
  if (page === 'admin-users') renderAdminUsers();
}

function pageHeader(kicker, title, description, action = '') {
  return `<div class="page-head"><div>${kicker ? `<div class="section-kicker">${esc(kicker)}</div>` : ''}<h1>${title}</h1><p>${description}</p></div>${action}</div>`;
}

function leaderboardPodiumMarkup(items, isBestMetric) {
  if (!items.length) return '';
  const first = items[0] || null;
  const second = items[1] || null;
  const third = items[2] || null;
  const slots = [second, first, third].filter(Boolean);
  const scoreUnit = isBestMetric ? 'điểm kỷ lục' : 'điểm trung bình';

  return `
    <section class="lb-podium ${slots.length === 1 ? 'is-single' : slots.length === 2 ? 'is-duo' : ''}" aria-label="Top 3 dẫn đầu">
      ${slots.map((entry) => {
        const place = entry.rank === 1 ? 'gold' : entry.rank === 2 ? 'silver' : 'bronze';
        const medal = entry.rank === 1 ? '👑' : entry.rank === 2 ? '🥈' : '🥉';
        const tier = scoreTier(entry.avg_score);
        const initial = (entry.display_name || 'C').trim().charAt(0).toUpperCase();
        return `
          <article class="lb-podium-card card lb-${place} ${entry.is_me ? 'is-me' : ''}">
            <div class="lb-podium-medal">${medal} <span>Hạng #${entry.rank}</span></div>
            <div class="lb-podium-avatar">${esc(initial)}</div>
            <div class="lb-podium-name">
              <h3>${esc(entry.display_name)}</h3>
              ${entry.is_me ? '<span class="pill pill-mint">Bạn</span>' : ''}
            </div>
            <span class="tier-pill-mini ${tier.klass}">${tier.icon} ${esc(tier.label)}</span>
            <div class="lb-podium-score">
              <strong>${entry.score}</strong>
              <small>${scoreUnit}</small>
            </div>
            <div class="lb-podium-meta">
              <span>🎯 ${entry.accuracy_pct}% đúng</span>
              <span>📋 ${entry.attempt_count} lượt</span>
            </div>
          </article>`;
      }).join('')}
    </section>`;
}

async function renderCampaignLeaderboard() {
  const viewer = state.user;
  const lb = state.leaderboard;
  const request = ++lb.revision;
  const isCurrent = () => sameViewer(state.user, viewer) && state.page === 'leaderboard' && lb.revision === request;
  const host = $('#page-content');

  const activeScope = lb.scope || 'all';
  const isSingleCampaign = activeScope !== 'all';
  const activeCamp = isSingleCampaign ? campaignByCode(activeScope) : null;
  const activeMetric = isSingleCampaign ? (lb.metric || 'avg') : 'avg';

  const scopeTabs = `
    <div class="filter-bar lb-scope-bar" role="tablist" aria-label="Chọn phạm vi bảng xếp hạng">
      <button type="button" class="filter-chip ${activeScope === 'all' ? 'active' : ''}" data-action="filter-leaderboard-scope" data-scope="all">
        🌟 Điểm trung bình chung
      </button>
      ${DEFAULT_CAMPAIGNS.map((camp) => `
        <button type="button" class="filter-chip ${activeScope === camp.code ? 'active' : ''}" data-action="filter-leaderboard-scope" data-scope="${camp.code}">
          ${camp.icon} ${esc(camp.title)}
        </button>
      `).join('')}
    </div>`;

  const subToolbar = isSingleCampaign ? `
    <div class="lb-context-banner card">
      <div class="lb-context-left">
        <span class="campaign-section-icon" style="background:${campaignTints[activeCamp.code] || '#e3f1e6'}">${activeCamp.icon}</span>
        <div>
          <h2>${esc(activeCamp.title)}</h2>
          <p>${esc(activeCamp.topic)} · Xếp hạng người chơi trong chiến dịch này</p>
        </div>
      </div>
      <div class="studio-modes lb-metric-toggle" role="tablist" aria-label="Tiêu chí xếp hạng chiến dịch">
        <button type="button" class="mode-btn ${activeMetric === 'avg' ? 'active' : ''}" data-action="filter-leaderboard-metric" data-metric="avg">
          📊 Điểm trung bình
        </button>
        <button type="button" class="mode-btn ${activeMetric === 'best' ? 'active' : ''}" data-action="filter-leaderboard-metric" data-metric="best">
          🏆 Điểm cao nhất
        </button>
      </div>
    </div>` : '';

  const headerHtml = pageHeader(
    'ĐẤU TRƯỜNG AN TOÀN SỐ',
    'Bảng xếp hạng người chơi',
    'Vinh danh những người dùng có phản xạ bảo mật vững vàng theo điểm trung bình chung và theo từng chiến dịch.',
    '<button class="btn btn-primary btn-small" type="button" data-page="campaigns">⚔️ Vào thi nâng hạng →</button>'
  );

  host.innerHTML = `${headerHtml}${scopeTabs}${subToolbar}<div class="empty-state"><div class="empty-icon">🏆</div><h3>Đang cập nhật bảng xếp hạng…</h3></div>`;

  try {
    const params = new URLSearchParams({ campaign: activeScope, metric: activeMetric, limit: '20' });
    const payload = await api(`/api/leaderboard?${params}`);
    if (!isCurrent()) return;

    const entries = Array.isArray(payload) ? payload : (payload.items || []);
    const myRank = Array.isArray(payload) ? null : payload.my_rank;
    const totalPlayers = Array.isArray(payload) ? entries.length : (payload.total_players || entries.length);

    if (!entries.length) {
      host.innerHTML = `
        ${headerHtml}
        ${scopeTabs}
        ${subToolbar}
        <div class="empty-state">
          <div class="empty-icon">🌱</div>
          <h3>Chưa có người chơi nào ghi điểm ở mục này</h3>
          <p>Hãy là người đầu tiên hoàn thành bộ đề để dẫn đầu bảng vàng!</p>
          <button type="button" class="btn btn-primary" data-page="campaigns">Khám phá chiến dịch →</button>
        </div>`;
      return;
    }

    const myStandingBanner = myRank ? `
      <section class="lb-my-card card">
        <div class="lb-my-left">
          <span class="lb-my-rank-badge">#${myRank.rank}</span>
          <div>
            <span class="section-kicker">THỨ HẠNG CỦA BẠN · ĐỨNG THỨ ${myRank.rank} TRONG TỔNG SỐ ${totalPlayers} NGƯỜI CHƠI</span>
            <h3>${esc(myRank.display_name)}</h3>
          </div>
        </div>
        <div class="lb-my-stats">
          <div class="lb-my-stat"><span>Điểm TB</span><strong>${myRank.avg_score}</strong></div>
          <div class="lb-my-stat"><span>Cao nhất</span><strong>${myRank.best_score}/100</strong></div>
          <div class="lb-my-stat"><span>Chính xác</span><strong>${myRank.accuracy_pct}%</strong></div>
          <div class="lb-my-stat"><span>Số lượt</span><strong>${myRank.attempt_count}</strong></div>
        </div>
      </section>` : (hasAdminAccess() ? '' : `
      <section class="lb-my-card lb-my-card--unranked card">
        <div>
          <span class="section-kicker">CHƯA XẾP HẠNG Ở MỤC NÀY</span>
          <h3>Bạn chưa hoàn thành bộ đề nào thuộc phạm vi đang chọn</h3>
        </div>
        <button class="btn btn-primary btn-small" type="button" data-page="campaigns">Làm bài để ghi danh →</button>
      </section>`);

    const isBestMetric = isSingleCampaign && activeMetric === 'best';
    // Top 3 đã hiển thị trên bục vinh danh → bảng chi tiết chỉ hiển thị hạng 4 đến 20.
    const LB_TABLE_START = 3;
    const LB_TABLE_END = 20;
    const tableEntries = entries.slice(LB_TABLE_START, LB_TABLE_END);
    const tableRows = tableEntries.map((entry) => {
      const tier = scoreTier(entry.avg_score);
      const rankMedal = entry.rank === 1 ? '🥇' : entry.rank === 2 ? '🥈' : entry.rank === 3 ? '🥉' : `#${entry.rank}`;
      const initial = (entry.display_name || 'C').trim().charAt(0).toUpperCase();
      const barWidth = Math.max(6, Math.min(100, Math.round(Number(entry.score) || 0)));
      const activityText = isSingleCampaign
        ? `${entry.quizzes_played} bộ đề · ${entry.attempt_count} lượt · TB ${formatDuration(entry.avg_elapsed)}`
        : `${entry.campaigns_played}/5 chiến dịch · ${entry.attempt_count} lượt · TB ${formatDuration(entry.avg_elapsed)}`;

      return `
        <article class="lb-row ${entry.is_me ? 'is-me' : ''} ${entry.rank <= 3 ? `top-${entry.rank}` : ''}">
          <div class="lb-col-rank"><span class="lb-rank-pill">${rankMedal}</span></div>
          <div class="lb-col-user">
            <span class="avatar lb-row-avatar">${esc(initial)}</span>
            <div class="lb-user-copy">
              <div class="lb-user-title">
                <strong>${esc(entry.display_name)}</strong>
                ${entry.is_me ? '<span class="pill pill-mint">Bạn</span>' : ''}
                <span class="tier-pill-mini ${tier.klass}">${esc(tier.label)}</span>
              </div>
              <small>${esc(activityText)}</small>
            </div>
          </div>
          <div class="lb-col-bar">
            <div class="lb-bar-labels">
              <span>Độ chính xác: <b>${entry.accuracy_pct}%</b></span>
              <span>Kỷ lục: <b>${entry.best_score}/100</b></span>
            </div>
            <div class="lb-bar-track"><span style="width:${barWidth}%;background:${tier.color}"></span></div>
          </div>
          <div class="lb-col-score">
            <strong>${entry.score}${isBestMetric ? '<small>/100</small>' : ''}</strong>
            <span>${isBestMetric ? 'Cao nhất' : 'Điểm TB'}</span>
          </div>
        </article>`;
    }).join('');

    host.innerHTML = `
      ${headerHtml}
      ${scopeTabs}
      ${subToolbar}
      ${myStandingBanner}
      ${leaderboardPodiumMarkup(entries, isBestMetric)}
      <section class="lb-board-card card" aria-label="Bảng xếp hạng chi tiết">
        <div class="lb-board-head">
          <h3>Bảng xếp hạng từ hạng 4 đến hạng 20</h3>
          <span>${isBestMetric ? 'Sắp xếp theo Điểm cao nhất trong chiến dịch' : (isSingleCampaign ? 'Sắp xếp theo Điểm trung bình trong chiến dịch' : 'Sắp xếp theo Điểm trung bình tất cả lượt thi')} · ${totalPlayers} người chơi</span>
        </div>
        ${tableRows
          ? `<div class="lb-rows">${tableRows}</div>`
          : '<p class="soft-text lb-empty-rows">Hiện mới có tối đa 3 người chơi — tất cả đã được vinh danh trên bục Top 3 ở trên.</p>'}
      </section>`;
  } catch (error) {
    if (isCurrent()) {
      host.innerHTML = `${headerHtml}${scopeTabs}<div class="empty-state"><p>${esc(error.message)}</p>
        <button type="button" class="btn btn-secondary" data-action="retry-page">Thử lại</button></div>`;
    }
  }
}

function renderHome() {
  const host = $('#page-content');
  if (!$('#home-welcome', host)) host.innerHTML = homeMarkup;
  const name = state.user?.display_name;
  const welcome = $('#home-welcome', host);
  if (welcome) {
    welcome.textContent = name ? '✦ CHÀO MỪNG, ' + name.toLocaleUpperCase('vi-VN') : '✦ CHÀO MỪNG BẠN';
  }
}

const campaignTints = {
  'canh-giac-lua-dao': '#fae6dc',
  'tai-khoan-xac-thuc': '#e2f1e6',
  'thiet-bi-mang': '#e6ecfa',
  'du-lieu-rieng-tu': '#efe8f8',
  'lam-viec-an-toan': '#faefd4',
};

function sectionPaginationControlsMarkup(campaignCode, currentPage, totalPages) {
  const pages = [];
  for (let p = 1; p <= totalPages; p += 1) {
    if (p === 1 || p === totalPages || Math.abs(p - currentPage) <= 1) {
      pages.push(p);
    } else if (pages[pages.length - 1] !== '...') {
      pages.push('...');
    }
  }

  return `
    <nav class="section-pagination" aria-label="Phân trang bộ đề">
      <button type="button" class="page-nav-btn page-nav-btn--compact" data-action="campaign-page" data-campaign="${campaignCode}" data-page-num="${currentPage - 1}" ${currentPage <= 1 ? 'disabled' : ''}>
        ← Trước
      </button>
      <div class="page-num-list">
        ${pages.map((p) => (p === '...'
          ? '<span class="page-ellipsis" aria-hidden="true">…</span>'
          : `<button type="button" class="page-num-btn page-num-btn--compact ${p === currentPage ? 'active' : ''}" data-action="campaign-page" data-campaign="${campaignCode}" data-page-num="${p}" aria-label="Trang ${p}" ${p === currentPage ? 'aria-current="page"' : ''}>${p}</button>`)).join('')}
      </div>
      <button type="button" class="page-nav-btn page-nav-btn--compact" data-action="campaign-page" data-campaign="${campaignCode}" data-page-num="${currentPage + 1}" ${currentPage >= totalPages ? 'disabled' : ''}>
        Tiếp →
      </button>
    </nav>`;
}

function renderPlayerCampaignBoard(quizzes) {
  const host = $('#page-content');
  const activeFilter = state.playerCampaignFilter || 'all';
  if (!state.playerCampaignPages) state.playerCampaignPages = {};

  const countsByCampaign = {};
  DEFAULT_CAMPAIGNS.forEach((c) => { countsByCampaign[c.code] = 0; });
  quizzes.forEach((q) => {
    const cCode = q.campaign_code || 'canh-giac-lua-dao';
    countsByCampaign[cCode] = (countsByCampaign[cCode] || 0) + 1;
  });

  const filterTabs = `
    <div class="filter-bar" role="tablist" aria-label="Lọc theo chiến dịch">
      <button type="button" class="filter-chip ${activeFilter === 'all' ? 'active' : ''}" data-action="filter-player-campaign" data-campaign="all">
        🗺️ Tất cả chiến dịch <span>${quizzes.length}</span>
      </button>
      ${DEFAULT_CAMPAIGNS.map((camp) => `
        <button type="button" class="filter-chip ${activeFilter === camp.code ? 'active' : ''}" data-action="filter-player-campaign" data-campaign="${camp.code}">
          ${camp.icon} ${esc(camp.title)} <span>${countsByCampaign[camp.code] || 0}</span>
        </button>
      `).join('')}
    </div>`;

  const visibleCampaigns = activeFilter === 'all'
    ? DEFAULT_CAMPAIGNS
    : DEFAULT_CAMPAIGNS.filter((c) => c.code === activeFilter);

  const sections = visibleCampaigns.map((camp) => {
    const campQuizzes = quizzes.filter((q) => (q.campaign_code || 'canh-giac-lua-dao') === camp.code);
    if (!campQuizzes.length && activeFilter === 'all') return '';

    const totalInCamp = campQuizzes.length;
    const totalPages = Math.max(1, Math.ceil(totalInCamp / CAMPAIGN_PAGE_SIZE));
    const currentPage = Math.min(Math.max(1, state.playerCampaignPages[camp.code] || 1), totalPages);
    state.playerCampaignPages[camp.code] = currentPage;
    const startIdx = (currentPage - 1) * CAMPAIGN_PAGE_SIZE;
    const pageItems = campQuizzes.slice(startIdx, startIdx + CAMPAIGN_PAGE_SIZE);
    const tint = campaignTints[camp.code] || '#e3f1e6';

    const rangeLabel = totalInCamp
      ? `Hiển thị ${startIdx + 1}–${startIdx + pageItems.length} / ${totalInCamp} bộ đề`
      : '0 bộ đề';

    return `
      <section id="player-camp-${camp.code}" class="campaign-section campaign-section-block">
        <div class="campaign-section-head">
          <div class="campaign-section-title">
            <span class="campaign-section-icon" style="background:${tint}">${camp.icon}</span>
            <div>
              <h2>${esc(camp.title)}</h2>
              <p>${esc(camp.topic)} · <b>${rangeLabel}</b></p>
            </div>
          </div>
          ${totalInCamp > 0 ? sectionPaginationControlsMarkup(camp.code, currentPage, totalPages) : ''}
        </div>
        ${pageItems.length ? `
          <div class="campaign-grid">
            ${pageItems.map((quiz, idx) => {
              const globalOrder = startIdx + idx + 1;
              return `
                <article class="campaign-card card" style="--card-tint:${tint}">
                  <div class="campaign-card-top">
                    <span class="pill ${quiz.is_community ? 'pill-lav' : 'pill-mint'}">${quiz.is_community ? `Bộ đề #${globalOrder}` : 'Đề tiêu chuẩn'}</span>
                    ${quiz.best_score !== null && quiz.best_score !== undefined
                      ? `<span class="best-score-pill">🏆 Cao nhất: ${quiz.best_score}/100</span>`
                      : '<span class="best-score-pill is-new">✦ Chưa thử sức</span>'}
                  </div>
                  <h3>${esc(quiz.title)}</h3>
                  <p>${esc(quiz.description || camp.topic)}</p>
                  <div class="campaign-meta">
                    <span>📋 ${quiz.question_count} câu · ${quiz.attempt_count} lượt làm</span>
                    <button class="btn btn-primary btn-small" type="button" data-action="start-quiz" data-id="${quiz.id}">${quiz.attempt_count ? 'Làm lại →' : 'Vào thi →'}</button>
                  </div>
                </article>`;
            }).join('')}
          </div>
        ` : `<div class="empty-state" style="padding:26px"><p>Chiến dịch này hiện chưa có bộ đề nào đang mở.</p></div>`}
      </section>`;
  }).join('');

  const isBranchingMode = state.playMode !== 'full';
  const modeBanner = `
    <div class="campaign-mode-banner card">
      <div class="campaign-mode-copy">
        <span class="section-kicker">CÂY KỊCH BẢN &amp; CHẤM ĐIỂM CIA + SECURITY HYGIENE</span>
        <strong>${isBranchingMode ? '🌿 Chế độ Kịch bản phân nhánh đang bật (Mặc định)' : '📋 Chế độ Luyện tuần tự toàn bộ câu hỏi đang bật'}</strong>
        <p>${isBranchingMode
          ? 'Mỗi lựa chọn quyết định nhánh đi tiếp theo (Tiến cấp khi xử lý an toàn · Rẽ vào tình huống củng cố khi mắc rủi ro) và tác động trực tiếp lên 4 chỉ số Bảo mật (C), Toàn vẹn (I), Sẵn sàng (A) &amp; Security Hygiene.'
          : 'Đi tuần tự qua toàn bộ các câu hỏi trong bộ đề; điểm vẫn được chấm theo tác động thực tế lên CIA Triad &amp; Security Hygiene.'}</p>
      </div>
      <div class="studio-modes" role="tablist" aria-label="Chế độ trải nghiệm chiến dịch">
        <button type="button" class="mode-btn ${isBranchingMode ? 'active' : ''}" data-action="set-play-mode" data-mode="branching">🌿 Kịch bản phân nhánh</button>
        <button type="button" class="mode-btn ${!isBranchingMode ? 'active' : ''}" data-action="set-play-mode" data-mode="full">📋 Tuần tự đủ câu</button>
      </div>
    </div>`;

  host.innerHTML = `
    ${pageHeader('BẢN ĐỒ KỸ NĂNG AN TOÀN SỐ', 'Chọn chiến dịch & bộ đề thi', 'Hiển thị đầy đủ các chiến dịch trên cùng một trang; mỗi chiến dịch tự động phân trang tối đa 3 bộ đề mỗi trang.')}
    ${modeBanner}
    ${filterTabs}
    ${sections || '<div class="empty-state"><div class="empty-icon">🌱</div><h3>Chưa có bộ đề nào</h3></div>'}
  `;
}

async function renderCampaigns(campaignCode) {
  const viewer = state.user;
  const request = ++state.campaignRequest;
  const isCurrent = () => sameViewer(state.user, viewer) && state.page === 'campaigns' && state.campaignRequest === request;
  const host = $('#page-content');
  host.innerHTML = `${pageHeader('BẢN ĐỒ KỸ NĂNG', 'Chọn chiến dịch để bắt đầu', 'Mỗi chiến dịch gồm các bộ câu hỏi tình huống và giải thích phản xạ an toàn.')}<div class="empty-state"><div class="empty-icon">🧭</div><h3>Đang mở bản đồ chiến dịch…</h3><p>Các bạn Chibi đang chuẩn bị bộ đề thi.</p></div>`;
  try {
    const quizzes = await api('/api/quizzes');
    if (!isCurrent()) return;
    state.quizzesCache = quizzes;
    if (campaignCode) {
      const matching = quizzes.filter((q) => q.campaign_code === campaignCode || q.code === campaignCode);
      if (matching.length === 1) {
        if (await startQuiz(matching[0].id)) return;
        if (!isCurrent()) return;
      } else if (matching.length > 1) {
        state.playerCampaignFilter = 'all';
        renderPlayerCampaignBoard(quizzes);
        document.getElementById(`player-camp-${campaignCode}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        toast(`Chiến dịch "${matching[0].campaign_title}" có ${matching.length} bộ đề. Hãy chọn bộ đề bạn muốn thi!`, 'success');
        return;
      } else {
        toast('Chiến dịch này hiện chưa có bộ đề mở. Bạn có thể chọn chiến dịch khác.', 'error');
      }
    }
    if (!quizzes.length) {
      host.innerHTML = `${pageHeader('BẢN ĐỒ KỸ NĂNG', 'Chọn chiến dịch để bắt đầu', 'Chưa có bộ đề được xuất bản.')}<div class="empty-state"><div class="empty-icon">🌱</div><h3>Chưa có chiến dịch</h3><p>Quản trị viên đang cập nhật bộ đề thi mới.</p></div>`;
      return;
    }
    renderPlayerCampaignBoard(quizzes);
  } catch (error) {
    if (!isCurrent()) return;
    host.innerHTML = `${pageHeader('BẢN ĐỒ KỸ NĂNG', 'Chọn chiến dịch để bắt đầu', 'Không tải được danh sách chiến dịch.')}<div class="empty-state"><p>${esc(error.message)}</p><button class="btn btn-secondary" data-action="retry-page">Thử lại</button></div>`;
  }
}

// ------------------------------- Branching Scenario & CIA Gameplay -------------------------------

function branchTreeSidebarMarkup(game) {
  const questions = game.quiz.questions;
  const currentQ = questions[game.index];
  const orderById = Object.fromEntries(questions.map((q, i) => [q.id, i + 1]));

  const nodesHtml = questions.map((q, idx) => {
    const num = idx + 1;
    const isCurrent = idx === game.index;
    const isAnswered = Object.hasOwn(game.history, q.id);
    const isSafe = Boolean(game.history[q.id]);
    const isBypassed = Boolean(game.bypassedIds?.[q.id]) && !isAnswered && !isCurrent;
    const branchKind = game.branchTaken?.[q.id];

    let stateClass = 'is-upcoming';
    let badgeText = 'Chờ mở nhánh';
    let icon = `${num}`;
    if (isCurrent) {
      stateClass = 'is-current';
      icon = '●';
      if (game.feedback) {
        badgeText = game.feedback.is_correct ? '✓ An toàn' : '✕ Có rủi ro';
      } else {
        badgeText = 'Đang xử lý';
      }
    } else if (isAnswered) {
      stateClass = isSafe ? 'is-safe' : 'is-risky';
      icon = isSafe ? '✓' : '✕';
      if (game.branching) {
        badgeText = branchKind === 'advance'
          ? '↷ Tiến cấp'
          : (branchKind === 'reinforce' ? '↳ Củng cố' : '🏁 Về đích');
      } else {
        badgeText = isSafe ? 'An toàn' : 'Rủi ro';
      }
    } else if (isBypassed) {
      stateClass = 'is-bypassed';
      icon = '⏭';
      badgeText = 'Vượt qua (An toàn)';
    }

    const safeTarget = q.safe_next_id ? `Nút #${orderById[q.safe_next_id]}` : 'Kết thúc';
    const riskyTarget = q.risky_next_id ? `Nút #${orderById[q.risky_next_id]}` : 'Kết thúc';
    const previewRoutes = (isCurrent && game.branching && !game.feedback)
      ? `<div class="tree-node-routes">
          <span class="route-safe">✓ An toàn → <b>${safeTarget}</b></span>
          <span class="route-risk">✕ Rủi ro → <b>${riskyTarget}</b></span>
        </div>`
      : '';

    return `
      <div class="branch-tree-node ${stateClass}">
        <span class="branch-node-dot">${icon}</span>
        <div class="branch-node-body">
          <div class="branch-node-head">
            <strong>Nút #${num}</strong>
            <span class="branch-node-tag">${badgeText}</span>
          </div>
          <p>${esc(q.prompt)}</p>
          ${previewRoutes}
        </div>
      </div>`;
  }).join('');

  return `
    <div class="guide-tree-box">
      <div class="guide-box-head">
        <span class="section-kicker">${game.branching ? '🌿 CÂY KỊCH BẢN PHÂN NHÁNH' : '📋 LỘ TRÌNH CÂU HỎI'}</span>
        <strong>Nút #${(currentQ?.order_no || game.index + 1)}/${questions.length}</strong>
      </div>
      <div class="branch-tree-list">${nodesHtml}</div>
    </div>`;
}

function liveCiaSidebarMarkup(game) {
  const dims = game.dimensions || { confidentiality: 100, integrity: 100, availability: 100, hygiene: 100 };
  const composite = Math.round((dims.confidentiality + dims.integrity + dims.availability + dims.hygiene) / 4);
  return `
    <div class="guide-cia-box">
      <div class="guide-box-head">
        <span class="section-kicker">🛡️ CHỈ SỐ CIA &amp; HYGIENE</span>
        <strong>${composite} điểm · Rủi ro ${game.riskTotal || 0}</strong>
      </div>
      <div class="live-cia-bars">
        ${CIA_DIMENSIONS.map((d) => {
          const val = Math.max(0, Math.min(100, Math.round(Number(dims[d.key] ?? 100))));
          const color = dimensionBarColor(val, d.color);
          return `
            <div class="live-cia-row">
              <div class="live-cia-label">
                <span>${d.icon} ${esc(d.short)}</span>
                <b style="color:${color}">${val}</b>
              </div>
              <div class="live-cia-track"><span style="width:${val}%;background:${color}"></span></div>
            </div>`;
        }).join('')}
      </div>
    </div>`;
}

async function startQuiz(id, forceMode) {
  const viewer = state.user;
  if (forceMode === 'branching' || forceMode === 'full') {
    state.playMode = forceMode;
  }
  if (state.page !== 'campaigns') {
    state.page = 'campaigns';
    $$('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.page === 'campaigns'));
  }
  const request = ++state.campaignRequest;
  const isCurrent = () => sameViewer(state.user, viewer) && state.page === 'campaigns' && state.campaignRequest === request;
  try {
    const quiz = await api(`/api/quizzes/${id}`);
    if (!isCurrent()) return false;
    state.game = {
      quiz,
      branching: state.playMode !== 'full',
      index: 0,
      selectedId: null,
      feedback: null,
      answers: {},
      history: {},
      branchTaken: {},
      bypassedIds: {},
      pathOrder: [],
      dimensions: { confidentiality: 100, integrity: 100, availability: 100, hygiene: 100 },
      riskTotal: 0,
      startedAt: Date.now(),
      checking: false,
    };
    renderGame();
    window.scrollTo(0, 0);
    return true;
  } catch (error) {
    if (isCurrent()) toast(error.message, 'error');
    return false;
  }
}

function renderGame() {
  const game = state.game;
  if (!game) return;
  const total = game.quiz.questions.length;
  const question = game.quiz.questions[game.index];
  const letters = ['A', 'B', 'C', 'D'];
  const answeredCount = game.pathOrder.length;
  const feedback = game.feedback;
  const orderById = Object.fromEntries(game.quiz.questions.map((q, i) => [q.id, i + 1]));

  const isTerminalStep = game.branching
    ? (feedback ? feedback.next_question_id === null : game.index === total - 1)
    : game.index === total - 1;
  const percent = Math.min(100, ((game.index + (feedback ? 1 : 0)) / total) * 100);

  const options = question.choices.map((answer, i) => {
    let klass = '';
    let statusIcon = '';
    if (feedback) {
      if (answer.id === feedback.correct_id) {
        klass = 'correct';
        statusIcon = '✓';
      } else if (answer.id === game.selectedId && !feedback.is_correct) {
        klass = 'wrong';
        statusIcon = '✕';
      } else {
        klass = 'dimmed';
      }
    } else if (game.checking && answer.id === game.selectedId) {
      klass = 'selected';
      statusIcon = '•';
    }
    return `
      <button class="answer-option ${klass}" type="button" data-action="answer" data-answer-id="${answer.id}" ${feedback || game.checking ? 'disabled' : ''}>
        <span class="answer-letter">${letters[i]}</span>
        <span class="answer-text">${esc(answer.text)}</span>
        <span class="answer-status" aria-hidden="true">${statusIcon}</span>
      </button>`;
  }).join('');

  let footerSlot = '';
  if (game.checking && !feedback) {
    footerSlot = `
      <div class="feedback-slot feedback-slot--checking">
        <div class="feedback-copy">
          <span class="feedback-badge checking">⏳ Đang phân tích tác động CIA &amp; nhánh kịch bản</span>
          <p class="feedback-main">Chibi đang tính toán rủi ro, tác động CIA Triad và xác định nhánh tình huống tiếp theo…</p>
        </div>
        <div class="feedback-actions">
          <button class="btn btn-secondary" type="button" disabled>Đang chấm…</button>
        </div>
      </div>`;
  } else if (feedback) {
    const explanationText = cleanExplanation(feedback.explanation, feedback.is_correct);
    const nextOrderNum = feedback.next_question_id ? orderById[feedback.next_question_id] : null;
    let branchCallout = '';
    let nextBtnLabel = isTerminalStep ? 'Hoàn tất & Xem báo cáo →' : 'Câu tiếp theo →';
    if (game.branching) {
      if (feedback.branch_kind === 'advance' && nextOrderNum) {
        branchCallout = `<div class="branch-route-banner is-advance">🌿 <strong>Nhánh tiến cấp (Advance):</strong> Phản xạ an toàn giúp bạn vượt qua tình huống sự cố trung gian, tiến thẳng tới <b>Nút #${nextOrderNum}</b>.</div>`;
        nextBtnLabel = `Đi tiếp nhánh an toàn (Nút #${nextOrderNum}) →`;
      } else if (feedback.branch_kind === 'reinforce' && nextOrderNum) {
        branchCallout = `<div class="branch-route-banner is-reinforce">🔀 <strong>Nhánh củng cố (Reinforce):</strong> Lựa chọn có rủi ro nên kịch bản rẽ vào <b>Nút #${nextOrderNum}</b> để xử lý hậu quả và rèn lại kỹ năng.</div>`;
        nextBtnLabel = `Vào nhánh củng cố (Nút #${nextOrderNum}) →`;
      } else {
        branchCallout = `<div class="branch-route-banner is-finish">🏁 <strong>Đích kịch bản:</strong> Bạn đã đi tới nút kết thúc của cây kịch bản chiến dịch này!</div>`;
        nextBtnLabel = 'Hoàn tất nhánh & Xem báo cáo →';
      }
    }
    footerSlot = `
      <div class="feedback-slot ${feedback.is_correct ? 'feedback-slot--correct' : 'feedback-slot--wrong'}">
        <div class="feedback-copy">
          <span class="feedback-badge ${feedback.is_correct ? 'good' : 'bad'}">
            ${feedback.is_correct ? '🎉 Chính xác! Phản xạ an toàn tốt' : '⚠️ Chưa an toàn! Đã ghi nhận tác động rủi ro'}
          </span>
          ${branchCallout}
          ${choiceEffectMarkup(feedback)}
          ${dimensionCostBadgesMarkup(feedback.dimension_costs, feedback.is_correct)}
          ${!feedback.is_correct ? `<p class="feedback-correct-line"><strong>Phương án an toàn:</strong> ${esc(feedback.correct_answer)}</p>` : ''}
          <p class="feedback-main">${esc(explanationText)}</p>
        </div>
        <div class="feedback-actions">
          <button class="btn btn-primary" type="button" data-action="next-question">
            ${nextBtnLabel}
          </button>
        </div>
      </div>`;
  } else {
    const safeTarget = question.safe_next_id ? `Nút #${orderById[question.safe_next_id]}` : 'Đích kết thúc';
    const riskyTarget = question.risky_next_id ? `Nút #${orderById[question.risky_next_id]}` : 'Đích kết thúc';
    footerSlot = `
      <div class="feedback-slot feedback-slot--idle">
        <div class="feedback-copy">
          <span class="feedback-badge idle">${game.branching ? '🌿 Nút quyết định phân nhánh' : '🧭 Chưa chọn đáp án'}</span>
          <p class="feedback-main">${game.branching
            ? `Lựa chọn <b>A, B, C, D</b> sẽ quyết định nhánh đi tiếp theo (An toàn → <b>${safeTarget}</b> · Rủi ro → <b>${riskyTarget}</b>) và cập nhật trực tiếp điểm CIA &amp; Security Hygiene.`
            : 'Đọc kỹ tình huống và chọn một trong bốn hành động <b>A, B, C, D</b> phía trên để nhận phân tích CIA &amp; Security Hygiene.'}</p>
        </div>
        <div class="feedback-actions">
          <button class="btn btn-secondary" type="button" disabled>Chọn hành động →</button>
        </div>
      </div>`;
  }

  const correctSoFar = Object.values(game.history).filter(Boolean).length;
  const wrongSoFar = answeredCount - correctSoFar;

  const modeSwitchInline = answeredCount === 0 && !feedback && !game.checking
    ? `<button class="btn btn-ghost btn-small" type="button" data-action="toggle-active-game-mode" title="Đổi chế độ trước khi bắt đầu trả lời">
        ${game.branching ? '🌿 Đang bật: Phân nhánh (Đổi sang Đủ câu)' : '📋 Đang bật: Đủ câu (Đổi sang Phân nhánh)'}
      </button>`
    : `<span class="pill ${game.branching ? 'pill-mint' : 'pill-yellow'}">${game.branching ? '🌿 Kịch bản phân nhánh' : '📋 Chế độ tuần tự'}</span>`;

  const contextHtml = question.context
    ? `<div class="scenario-context"><span class="scenario-tag">Tình huống thực tế</span><p>${esc(question.context)}</p></div>`
    : `<div class="scenario-context scenario-context--subtle"><span class="scenario-tag">Gợi ý phân tích</span><p>Hãy đặt mình vào bối cảnh thực tế và chọn cách xử lý giảm thiểu rủi ro nhất.</p></div>`;

  $('#page-content').innerHTML = `
    <div class="game-shell">
      <div class="game-top">
        <div class="game-top-left">
          <button class="back-btn game-leave-btn" type="button" data-action="leave-game">← Rời chiến dịch</button>
        </div>
        <div class="progress-wrap">
          <div class="progress-label">
            <span>${esc(game.quiz.campaign_icon || '🧭')} ${esc(game.quiz.title)}</span>
            <span>Bước ${answeredCount + (feedback ? 0 : 1)} · Nút #${game.index + 1}/${total}</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${percent}%"></div></div>
        </div>
        <div class="game-top-right">
          ${modeSwitchInline}
        </div>
      </div>

      <div class="game-board">
        <section class="question-card card" data-question-id="${question.id}">
          <div class="question-main">
            <div class="question-topline">
              <div class="question-badges">
                <span class="pill pill-mint">NÚT TÌNH HUỐNG #${game.index + 1}</span>
                <span class="pill pill-lav">${esc(question.difficulty || 'Tình huống')}</span>
              </div>
              <span class="question-state-label ${feedback ? (feedback.is_correct ? 'is-good' : 'is-bad') : ''}">
                ${feedback ? (feedback.is_correct ? '✓ Phản xạ an toàn' : '✕ Đã ghi nhận rủi ro') : '• Chọn hướng xử lý'}
              </span>
            </div>
            <h2 class="question-prompt">${esc(question.prompt)}</h2>
            ${contextHtml}
            <div class="answer-grid">${options}</div>
          </div>
          ${footerSlot}
        </section>

        <aside class="game-guide card">
          ${liveCiaSidebarMarkup(game)}
          ${branchTreeSidebarMarkup(game)}
          <div class="guide-live-stats">
            <div class="guide-stat-pill good">
              <span>Nhánh an toàn</span>
              <strong>${correctSoFar}</strong>
            </div>
            <div class="guide-stat-pill bad">
              <span>Nhánh rủi ro</span>
              <strong>${wrongSoFar}</strong>
            </div>
          </div>
        </aside>
      </div>
    </div>`;
}

async function chooseAnswer(answerId) {
  const game = state.game;
  if (!game || game.feedback || game.checking) return;
  game.checking = true;
  game.selectedId = Number(answerId);
  renderGame();
  const question = game.quiz.questions[game.index];
  try {
    const response = await api('/api/quiz/check', { method: 'POST', body: { question_id: question.id, answer_id: Number(answerId) } });
    if (state.game !== game) return;
    game.checking = false;
    game.feedback = response;
    game.answers[question.id] = Number(answerId);
    game.history[question.id] = Boolean(response.is_correct);
    if (!game.pathOrder.some((step) => step.question_id === question.id)) {
      game.pathOrder.push({ question_id: question.id, answer_id: Number(answerId) });
    }
    const costs = response.dimension_costs || {};
    CIA_DIMENSIONS.forEach((d) => {
      game.dimensions[d.key] = Math.max(0, (game.dimensions[d.key] ?? 100) - Number(costs[d.key] || 0));
    });
    game.riskTotal = (game.riskTotal || 0) + Math.max(0, Number(response.risk_points || 0));

    if (game.branching) {
      game.branchTaken[question.id] = response.branch_kind;
      if (response.next_question_id !== null && response.next_question_id !== undefined) {
        const nextIdx = game.quiz.questions.findIndex((q) => q.id === response.next_question_id);
        for (let m = game.index + 1; m < nextIdx; m += 1) {
          game.bypassedIds[game.quiz.questions[m].id] = true;
        }
      }
    }
    renderGame();
  } catch (error) {
    if (state.game !== game) return;
    game.checking = false;
    game.selectedId = null;
    toast(error.message, 'error');
    renderGame();
  }
}

async function nextQuestion() {
  const game = state.game;
  if (!game || !game.feedback || game.savingAttempt) return;

  if (game.branching) {
    const nextId = game.feedback.next_question_id;
    if (nextId !== null && nextId !== undefined) {
      const nextIdx = game.quiz.questions.findIndex((q) => q.id === nextId);
      if (nextIdx >= 0 && !Object.hasOwn(game.history, nextId)) {
        game.index = nextIdx;
        game.selectedId = null;
        game.feedback = null;
        game.checking = false;
        renderGame();
        return;
      }
    }
  } else if (game.index < game.quiz.questions.length - 1) {
    game.index += 1;
    game.selectedId = null;
    game.feedback = null;
    game.checking = false;
    renderGame();
    return;
  }

  game.savingAttempt = true;
  try {
    if (!game.attemptId) {
      const answers = game.branching
        ? game.pathOrder
        : game.quiz.questions.map((question) => ({
            question_id: question.id,
            answer_id: game.answers[question.id] ?? null,
          }));
      const saved = await api('/api/attempts', {
        method: 'POST',
        body: {
          quiz_id: game.quiz.id,
          answers,
          branching: Boolean(game.branching),
          elapsed_seconds: Math.max(0, Math.round((Date.now() - game.startedAt) / 1000)),
        },
      });
      game.attemptId = saved.attempt_id;
    }
    if (state.game !== game) return;
    const result = await api(`/api/results/${game.attemptId}`);
    if (state.game !== game) return;
    state.game = null;
    renderReview(result);
    window.scrollTo(0, 0);
    toast('Đã lưu báo cáo kết quả CIA & Security Hygiene của bạn!', 'success');
  } catch (error) {
    if (state.game === game) toast(error.message, 'error');
  } finally {
    game.savingAttempt = false;
  }
}

// ------------------------------- Redesigned Results & Review UI -------------------------------

function quizFeedbackMarkup(result) {
  const feedback = result.feedback;
  const difficultyIcons = { easy: '🌱', medium: '⚖️', hard: '🔥' };
  if (feedback) {
    return `<section class="quiz-feedback-panel quiz-feedback-panel--locked card" aria-labelledby="quiz-feedback-title">
      <div class="quiz-feedback-locked-row">
        <div class="quiz-feedback-locked-main">
          <span class="section-kicker">🔒 ĐÃ GHI NHẬN ĐÁNH GIÁ · KHÔNG THỂ CHỈNH SỬA</span>
          <h3 id="quiz-feedback-title" tabindex="-1">Cảm ơn bạn đã gửi đánh giá cho bộ đề này!</h3>
          <p class="soft-text">${feedback.comment ? `Góp ý đã gửi: “${esc(feedback.comment)}”` : 'Bạn đã hoàn tất đánh giá độ khó cho lượt làm bài này.'}</p>
        </div>
        <div class="quiz-feedback-locked-badges">
          <span class="feedback-locked-pill">${difficultyIcons[feedback.difficulty] || ''} Độ khó đã chọn: <b>${esc(difficultyLabels[feedback.difficulty] || feedback.difficulty)}</b></span>
          <span class="feedback-locked-time">Gửi lúc ${formatDate(feedback.created_at)}</span>
        </div>
      </div>
    </section>`;
  }

  const choices = Object.entries(difficultyLabels).map(([value, label]) => `
    <label class="quiz-feedback-option">
      <input type="radio" name="difficulty" value="${value}" required>
      <span>${difficultyIcons[value] || ''} ${label}</span>
    </label>`).join('');
  return `<section class="quiz-feedback-panel card" aria-labelledby="quiz-feedback-title">
    <form id="quiz-feedback-form" class="quiz-feedback-grid" data-attempt-id="${Number(result.id)}">
      <div class="quiz-feedback-left">
        <span class="section-kicker">✦ PHẢN HỒI NGƯỜI HỌC (CHỈ ĐÁNH GIÁ 1 LẦN)</span>
        <h3 id="quiz-feedback-title" tabindex="-1">Đánh giá độ khó bộ đề này</h3>
        <p class="soft-text">Ý kiến của bạn giúp quản trị viên cân chỉnh câu hỏi. Lưu ý: sau khi gửi sẽ không thể sửa lại.</p>
        <fieldset>
          <legend>Cảm nhận độ khó</legend>
          <div class="quiz-feedback-options">${choices}</div>
        </fieldset>
      </div>
      <div class="quiz-feedback-right">
        <div class="field" style="margin-bottom:10px">
          <label for="quiz-feedback-comment">Góp ý thêm (không bắt buộc)</label>
          <textarea id="quiz-feedback-comment" name="comment" rows="2" maxlength="1000" placeholder="Câu hỏi nào thú vị hoặc cần diễn đạt rõ hơn?"></textarea>
        </div>
        <div class="quiz-feedback-actions">
          <button class="btn btn-primary btn-small" type="submit">Gửi đánh giá ✓</button>
          <p class="quiz-feedback-status" role="status"></p>
        </div>
      </div>
    </form>
  </section>`;
}

async function submitQuizFeedback(form) {
  const viewer = state.user;
  const submit = $('button[type="submit"]', form);
  if (submit.disabled) return;
  const status = $('.quiz-feedback-status', form);
  const body = Object.fromEntries(new FormData(form));
  submit.disabled = true;
  status.classList.remove('is-error');
  status.textContent = 'Đang gửi đánh giá…';
  try {
    const saved = await api(`/api/results/${Number(form.dataset.attemptId)}/feedback`, { method: 'PUT', body });
    if (!sameViewer(state.user, viewer) || !form.isConnected) return;
    if (state.activeReview?.result) {
      state.activeReview.result.feedback = saved;
      const panel = form.closest('.quiz-feedback-panel');
      if (panel) panel.outerHTML = quizFeedbackMarkup(state.activeReview.result);
    }
    toast('Đã gửi đánh giá thành công!', 'success');
  } catch (error) {
    if (!sameViewer(state.user, viewer) || !form.isConnected) return;
    status.classList.add('is-error');
    status.textContent = error.message;
    submit.disabled = false;
  }
}

function choiceEffectMarkup(effect) {
  const risk = effect?.risk_points;
  const hasRisk = Number.isInteger(risk);
  if (!effect?.consequence && !hasRisk) return '';
  return `<div class="choice-effect">
    ${hasRisk ? `<span class="choice-risk ${risk > 0 ? 'is-risky' : ''}">Điểm rủi ro <strong>${risk}/100</strong></span>` : ''}
    ${effect.consequence ? `<p><strong>Hậu quả</strong> ${esc(effect.consequence)}</p>` : ''}
  </div>`;
}

function renderReviewQuestionsList() {
  const host = $('#review-questions-container');
  if (!host || !state.activeReview) return;
  const { result, filter } = state.activeReview;
  const indexed = result.questions.map((item, index) => ({ ...item, orderNumber: index + 1 }));
  const filtered = indexed.filter((item) => {
    if (filter === 'wrong') return !item.is_correct;
    if (filter === 'correct') return item.is_correct;
    return true;
  });

  if (!filtered.length) {
    host.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">${filter === 'wrong' ? '🎉' : '📋'}</div>
        <h3>${filter === 'wrong' ? 'Tuyệt vời! Bạn không mắc lỗi nào ở bộ đề này.' : 'Không có câu hỏi nào trong bộ lọc này.'}</h3>
        <button class="btn btn-secondary btn-small" type="button" data-action="filter-review" data-filter="all">Xem tất cả câu hỏi</button>
      </div>`;
    return;
  }

  host.innerHTML = filtered.map((item) => {
    const lesson = cleanExplanation(item.explanation, item.is_correct);
    const nodeNum = item.node_order || item.orderNumber;
    const reviewBtn = (!item.is_correct && item.question_id)
      ? `<button type="button" class="btn btn-small mistake-review-btn ${item.reviewed ? 'is-reviewed' : ''}" data-action="toggle-mistake-review" data-question-id="${item.question_id}" data-reviewed="${Boolean(item.reviewed)}">
          ${item.reviewed ? '✓ Đã ôn trong sổ lỗi · Nhấn để đánh dấu cần ôn' : '📕 Đánh dấu đã ôn'}
        </button>`
      : '';
    return `
      <article id="review-q-${item.orderNumber}" class="review-card card ${item.is_correct ? 'is-correct' : 'is-wrong'}">
        <div class="review-card-top">
          <div class="review-card-badges">
            <span class="review-q-num">Bước ${item.orderNumber} · Nút #${nodeNum}</span>
            ${item.difficulty ? `<span class="pill pill-lav">${esc(item.difficulty)}</span>` : ''}
            ${!item.is_correct && item.reviewed ? '<span class="pill pill-mint">✓ Đã ôn</span>' : ''}
          </div>
          <span class="review-verdict ${item.is_correct ? 'good' : 'bad'}">
            ${item.is_correct ? '✓ Phản xạ an toàn' : '✕ Mắc bẫy rủi ro'}
          </span>
        </div>
        <h4 class="review-q-title">${esc(item.question)}</h4>
        ${item.context ? `<div class="review-q-context">${esc(item.context)}</div>` : ''}
        <div class="review-compare-grid ${item.is_correct ? 'single' : ''}">
          <div class="compare-box ${item.is_correct ? 'good' : 'bad'}">
            <span class="compare-label">${item.is_correct ? '✓ Hành động bạn đã chọn (Chính xác)' : '✕ Hành động bạn đã chọn (Tiềm ẩn rủi ro)'}</span>
            <p>${esc(item.selected_answer)}</p>
          </div>
          ${!item.is_correct ? `
            <div class="compare-box good">
              <span class="compare-label">✓ Hành động an toàn khuyến nghị</span>
              <p>${esc(item.correct_answer)}</p>
            </div>
          ` : ''}
        </div>
        ${choiceEffectMarkup(item)}
        ${dimensionCostBadgesMarkup(item.dimension_costs, item.is_correct)}
        <div class="review-lesson-row">
          <div class="review-lesson">
            <span class="review-lesson-icon" aria-hidden="true">💡</span>
            <div>
              <strong>Bài học ghi nhớ:</strong>
              <p>${esc(lesson)}</p>
            </div>
          </div>
          ${reviewBtn ? `<div class="review-mistake-action">${reviewBtn}</div>` : ''}
        </div>
      </article>`;
  }).join('');
}

function renderReview(result, focusFeedback = false) {
  const host = $('#page-content');
  state.page = 'results';
  state.activeReview = { result, filter: 'all' };
  $$('.nav-item').forEach((item) => item.classList.toggle('active', item.dataset.page === 'results'));
  syncUrlHash();
  const tier = scoreTier(result.score);
  const wrongCount = Math.max(0, result.total_count - result.correct_count);
  const accuracyPct = result.total_count ? Math.round((result.correct_count / result.total_count) * 100) : 0;
  const wrongPct = 100 - accuracyPct;

  const ciaScore = result.cia_score ?? result.score;
  const hygieneScore = result.hygiene_score ?? result.score;
  const riskScore = result.risk_score ?? 0;
  const riskPosture = result.risk_posture || { level: tier.risk, tone: 'good', detail: '' };
  const hygienePosture = result.hygiene_posture || { level: tier.hygiene, tone: 'good', detail: '' };
  const riskToneKlass = postureToneClass(riskPosture.tone);
  const hygieneToneKlass = postureToneClass(hygienePosture.tone);

  const stepByQuestionId = {};
  result.questions.forEach((q, idx) => {
    if (q.question_id) stepByQuestionId[q.question_id] = { stepIdx: idx + 1, is_correct: q.is_correct };
  });

  const allNodes = Array.isArray(result.all_nodes) && result.all_nodes.length
    ? result.all_nodes
    : result.questions.map((q, idx) => ({ id: q.question_id || idx + 1, order_no: q.node_order || idx + 1, prompt: q.question }));

  const minimap = allNodes.map((node) => {
    const visited = stepByQuestionId[node.id];
    if (visited) {
      return `
        <button type="button" class="review-map-chip ${visited.is_correct ? 'good' : 'bad'}" data-action="jump-review-q" data-index="${visited.stepIdx}" title="Nút #${node.order_no}: ${visited.is_correct ? 'An toàn (Nhánh tiến cấp)' : 'Mắc rủi ro (Nhánh củng cố)'}">
          <span>Nút #${node.order_no}</span>
          <small>${visited.is_correct ? '✓ Tiến' : '✕ Củng cố'}</small>
        </button>`;
    }
    return `
      <span class="review-map-chip bypassed" title="Nút #${node.order_no}: Đã vượt qua nhờ quyết định an toàn ở nút trước">
        <span>Nút #${node.order_no}</span>
        <small>⏭ Bỏ qua</small>
      </span>`;
  }).join('');

  host.innerHTML = `
    <div class="review-page">
      <div class="review-topbar">
        <button class="btn btn-ghost btn-small" type="button" data-page="results">← Về Tiến bộ &amp; Sổ tay lỗi</button>
        <div class="review-topbar-actions">
          ${result.quiz_id ? `<button class="btn btn-secondary btn-small" type="button" data-action="start-quiz" data-id="${result.quiz_id}">🔄 Làm lại bộ đề này</button>` : ''}
          <button class="btn btn-primary btn-small" type="button" data-page="campaigns">🗺️ Chiến dịch khác →</button>
        </div>
      </div>

      ${quizFeedbackMarkup(result)}

      <section class="result-hero-card card">
        <div class="result-hero-left">
          ${scoreRingSvg(result.score, 138)}
          <span class="tier-pill ${tier.klass}">${tier.icon} ${esc(tier.label)}</span>
          <small class="soft-text" style="font-size:11px;text-align:center">Điểm tổng hợp CIA + Hygiene</small>
        </div>

        <div class="result-hero-center">
          <div class="section-kicker">${esc(result.campaign_icon || '📜')} BÁO CÁO PHÂN TÍCH CIA &amp; SECURITY HYGIENE · ${esc(result.campaign_title || 'CHIẾN DỊCH')}</div>
          <h2>${esc(result.quiz_title)}</h2>
          <p class="result-advice">${esc(hygienePosture.detail || tier.advice)}</p>

          <div class="segmented-bar-wrap">
            <div class="segmented-bar-labels">
              <span class="good-text">✓ Xử lý an toàn: ${result.correct_count} nút (${accuracyPct}%)</span>
              <span class="bad-text">✕ Nút phát sinh rủi ro: ${wrongCount} nút (${wrongPct}%)</span>
            </div>
            <div class="segmented-bar">
              <div class="seg-good" style="width:${accuracyPct}%"></div>
              <div class="seg-bad" style="width:${wrongPct}%"></div>
            </div>
          </div>

          <div class="result-kpi-grid">
            <div class="result-kpi">
              <span>Chỉ số CIA (C·I·A)</span>
              <strong>${ciaScore}/100</strong>
            </div>
            <div class="result-kpi">
              <span>Security Hygiene</span>
              <strong class="kpi-tier ${hygieneToneKlass}">${hygieneScore}/100 · ${esc(hygienePosture.level)}</strong>
            </div>
            <div class="result-kpi">
              <span>Mức độ rủi ro</span>
              <strong class="kpi-tier ${riskToneKlass}">${esc(riskPosture.level)} (${riskScore}đ)</strong>
            </div>
            <div class="result-kpi">
              <span>Lộ trình cây kịch bản</span>
              <strong>${result.total_count}/${result.quiz_question_count || allNodes.length} nút (${result.is_branching ? 'Phân nhánh' : 'Đủ câu'})</strong>
            </div>
          </div>
        </div>

        <div class="result-hero-mascot">
          <div class="hero-mascot-frame">${stickman(tier.mascot)}</div>
          <span>Hoàn thành ${formatDate(result.created_at)} · ${formatDuration(result.elapsed_seconds)}</span>
        </div>
      </section>

      <section class="review-cia-card card">
        <div class="review-nav-head">
          <div>
            <span class="section-kicker">🛡️ ĐÁNH GIÁ ĐỘC LẬP 4 TRỤ CỘT BẢO MẬT</span>
            <h3>Điểm CIA Triad &amp; Security Hygiene của lượt chơi</h3>
          </div>
          <span class="pill ${riskToneKlass}">Tổng điểm rủi ro tích lũy: ${riskScore}</span>
        </div>
        ${ciaMetersGridMarkup(result.dimensions || {})}
      </section>

      <section class="review-nav-card card">
        <div class="review-nav-head">
          <div>
            <span class="section-kicker">🌿 SƠ ĐỒ ĐƯỜNG ĐI TRÊN CÂY KỊCH BẢN &amp; LỌC TÌNH HUỐNG</span>
            <h3>Lộ trình nhánh bạn đã đi qua</h3>
          </div>
          <div class="filter-bar review-filter-bar" role="tablist">
            <button type="button" class="filter-chip active" data-action="filter-review" data-filter="all">Đã đi qua <span>${result.total_count}</span></button>
            <button type="button" class="filter-chip" data-action="filter-review" data-filter="wrong">✕ Lỗi cần khắc phục <span>${wrongCount}</span></button>
            <button type="button" class="filter-chip" data-action="filter-review" data-filter="correct">✓ Xử lý an toàn <span>${result.correct_count}</span></button>
          </div>
        </div>
        <div class="review-minimap review-branch-map" aria-label="Sơ đồ các nút trong cây kịch bản">${minimap}</div>
      </section>

      <div id="review-questions-container" class="review-questions-list"></div>

      <div class="review-actions">
        ${result.quiz_id ? `<button class="btn btn-secondary" type="button" data-action="start-quiz" data-id="${result.quiz_id}">🔄 Luyện lại để khám phá nhánh khác</button>` : ''}
        <button class="btn btn-primary" type="button" data-page="results">📕 Mở Bộ sưu tập lỗi chung →</button>
      </div>
    </div>`;

  renderReviewQuestionsList();

  if (focusFeedback) {
    const heading = $('#quiz-feedback-title', host);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'start' });
  }
}

function renderResultsHistoryList() {
  const container = $('#results-history-container');
  if (!container || !state.resultsCache) return;
  const { results } = state.resultsCache;
  const filter = state.resultsFilter || 'all';
  const filtered = results.filter((item) => {
    if (filter === 'pass') return item.score >= 70;
    if (filter === 'retry') return item.score < 70;
    return true;
  });

  if (!filtered.length) {
    container.innerHTML = `<div class="empty-state" style="padding:28px"><p>Không có lượt làm bài nào trong nhóm này.</p></div>`;
    return;
  }

  container.innerHTML = filtered.map((item) => {
    const tier = scoreTier(item.score);
    const wrong = Math.max(0, item.total_count - item.correct_count);
    const diffLabel = difficultyLabels[item.feedback?.difficulty];
    const ciaVal = item.cia_score ?? item.score;
    const hygVal = item.hygiene_score ?? item.score;
    const riskVal = item.risk_score ?? 0;
    return `
      <article class="history-card card">
        <div class="history-score-badge ${tier.klass}">
          <strong>${item.score}</strong>
          <span>điểm</span>
        </div>
        <div class="history-info">
          <div class="history-title-row">
            <span class="history-camp-tag">${esc(item.campaign_icon || '🧭')} ${esc(item.campaign_title || 'Chiến dịch')}</span>
            <span class="pill ${item.is_branching ? 'pill-mint' : 'pill-lav'}">${item.is_branching ? '🌿 Phân nhánh' : '📋 Đủ câu'}</span>
            ${diffLabel ? `<span class="feedback-tag">Độ khó: ${diffLabel}</span>` : ''}
          </div>
          <h3>${esc(item.quiz_title)}</h3>
          <div class="history-meta-row">
            <span>🕒 ${formatDate(item.created_at)}</span>
            <span>🛡️ CIA: <b>${ciaVal}/100</b></span>
            <span>🧼 Hygiene: <b>${hygVal}/100</b></span>
            <span>⚠️ Rủi ro: <b>${riskVal}đ</b></span>
            <span class="good-text">✓ ${item.correct_count} an toàn</span>
            <span class="bad-text">✕ ${wrong} rủi ro</span>
          </div>
          <div class="history-mini-bar"><span style="width:${item.score}%;background:${tier.color}"></span></div>
        </div>
        <div class="history-actions">
          <button class="btn btn-ghost btn-small" type="button" data-action="start-quiz" data-id="${item.quiz_id}">Làm lại</button>
          <button class="btn btn-secondary btn-small" type="button" data-action="view-result" data-id="${item.id}">Xem phân tích →</button>
        </div>
      </article>`;
  }).join('');
}

function updateMistakeSummaryUI() {
  const cache = state.resultsCache?.mistakesPayload;
  if (!cache) return;
  const items = cache.items || [];
  const total = items.length;
  const reviewed = items.filter((m) => m.reviewed).length;
  const unreviewed = total - reviewed;
  cache.summary = { total, reviewed, unreviewed };
  const pct = total ? Math.round((reviewed / total) * 100) : 100;

  const progressText = $('#mistakes-progress-label');
  if (progressText) {
    progressText.innerHTML = total
      ? `Đã ôn <b>${reviewed}/${total}</b> tình huống lỗi (${pct}%) · Còn <b>${unreviewed}</b> mục cần ôn`
      : 'Bạn chưa có tình huống lỗi nào cần ôn tập';
  }
  const progressFill = $('#mistakes-progress-fill');
  if (progressFill) progressFill.style.width = `${pct}%`;

  const bentoStat = $('#bento-mistakes-value');
  if (bentoStat) bentoStat.innerHTML = `${reviewed}<small>/${total}</small>`;
  const bentoSub = $('#bento-mistakes-sub');
  if (bentoSub) {
    bentoSub.innerHTML = total
      ? `Đã ôn xong · Còn <b>${unreviewed} lỗi</b> cần ôn lại`
      : 'Tuyệt vời! Chưa mắc lỗi nào';
  }

  $$('[data-action="filter-mistakes-status"]').forEach((btn) => {
    const f = btn.dataset.filter;
    btn.classList.toggle('active', f === state.mistakesFilter);
    const countSpan = $('span', btn);
    if (countSpan) {
      countSpan.textContent = f === 'unreviewed' ? unreviewed : (f === 'reviewed' ? reviewed : total);
    }
  });
}

function renderMistakesCollection() {
  const container = $('#mistakes-collection-container');
  if (!container || !state.resultsCache) return;
  const items = state.resultsCache.mistakesPayload?.items || [];
  const statusFilter = state.mistakesFilter || 'all';
  const campFilter = state.mistakesCampaignFilter || 'all';

  if (!items.length) {
    container.innerHTML = `
      <div class="empty-state" style="padding:32px">
        <div class="empty-icon">🌟</div>
        <h3>Bộ sưu tập lỗi đang trống!</h3>
        <p>Bạn đã xử lý an toàn mọi tình huống đã gặp. Tiếp tục chinh phục thêm chiến dịch mới nhé!</p>
      </div>`;
    return;
  }

  const filtered = items.filter((item) => {
    if (statusFilter === 'unreviewed' && item.reviewed) return false;
    if (statusFilter === 'reviewed' && !item.reviewed) return false;
    if (campFilter !== 'all' && item.campaign_code !== campFilter) return false;
    return true;
  });

  if (!filtered.length) {
    container.innerHTML = `
      <div class="empty-state" style="padding:28px">
        <p>${statusFilter === 'unreviewed' ? '🎉 Tuyệt vời! Bạn đã ôn xong tất cả các lỗi trong phạm vi này.' : 'Không có tình huống lỗi nào khớp với bộ lọc đang chọn.'}</p>
        <button type="button" class="btn btn-secondary btn-small" data-action="filter-mistakes-status" data-filter="all">Xem tất cả lỗi (${items.length})</button>
      </div>`;
    return;
  }

  container.innerHTML = filtered.map((item) => {
    const lesson = cleanExplanation(item.explanation, false);
    return `
      <article class="mistake-card card ${item.reviewed ? 'is-reviewed' : 'is-unreviewed'}">
        <div class="mistake-card-head">
          <div class="mistake-card-badges">
            <span class="history-camp-tag">${esc(item.campaign_icon || '🧭')} ${esc(item.campaign_title)}</span>
            <span class="pill pill-lav">${esc(item.quiz_title)}</span>
            <span class="pill ${item.wrong_count > 1 ? 'tier-danger' : 'tier-warn'}">Sai ${item.wrong_count} lần</span>
            ${item.fixed_later ? '<span class="pill pill-mint">🌟 Đã làm đúng ở lượt sau</span>' : ''}
          </div>
          <span class="mistake-status-pill ${item.reviewed ? 'reviewed' : 'pending'}">
            ${item.reviewed ? '✓ Đã ôn' : '⏳ Cần ôn lại'}
          </span>
        </div>

        <h3 class="mistake-title">${esc(item.question)}</h3>
        ${item.context ? `<div class="review-q-context">${esc(item.context)}</div>` : ''}

        <div class="review-compare-grid">
          <div class="compare-box bad">
            <span class="compare-label">✕ Lựa chọn rủi ro gần nhất của bạn</span>
            <p>${esc(item.selected_answer)}</p>
          </div>
          <div class="compare-box good">
            <span class="compare-label">✓ Phản xạ an toàn chuẩn cần nhớ</span>
            <p>${esc(item.correct_answer)}</p>
          </div>
        </div>

        ${choiceEffectMarkup(item)}
        ${dimensionCostBadgesMarkup(item.dimension_costs, false)}

        <div class="mistake-card-foot">
          <div class="review-lesson" style="margin:0;flex:1">
            <span class="review-lesson-icon" aria-hidden="true">💡</span>
            <div>
              <strong>Bài học khắc phục:</strong>
              <p>${esc(lesson)}</p>
            </div>
          </div>
          <div class="mistake-card-actions">
            ${item.quiz_id ? `<button type="button" class="btn btn-ghost btn-small" data-action="start-quiz" data-id="${item.quiz_id}">🔄 Thi lại đề</button>` : ''}
            <button type="button" class="btn btn-small mistake-review-btn ${item.reviewed ? 'is-reviewed' : ''}" data-action="toggle-mistake-review" data-question-id="${item.question_id}" data-reviewed="${Boolean(item.reviewed)}">
              ${item.reviewed ? '✓ Đã ôn · Chuyển về Cần ôn' : '✓ Đánh dấu đã ôn'}
            </button>
          </div>
        </div>
      </article>`;
  }).join('');
}

async function toggleMistakeReview(button) {
  const viewer = state.user;
  const questionId = Number(button.dataset.questionId);
  if (!questionId || button.disabled) return;
  const nextReviewed = button.dataset.reviewed !== 'true';
  button.disabled = true;
  try {
    await api(`/api/mistakes/${questionId}`, { method: 'PUT', body: { reviewed: nextReviewed } });
    if (!sameViewer(state.user, viewer)) return;

    const cachedItems = state.resultsCache?.mistakesPayload?.items;
    if (Array.isArray(cachedItems)) {
      const found = cachedItems.find((m) => m.question_id === questionId);
      if (found) found.reviewed = nextReviewed;
    }
    const reviewQuestions = state.activeReview?.result?.questions;
    if (Array.isArray(reviewQuestions)) {
      reviewQuestions.forEach((q) => {
        if (q.question_id === questionId) q.reviewed = nextReviewed;
      });
    }

    if ($('#mistakes-collection-container')) {
      updateMistakeSummaryUI();
      renderMistakesCollection();
    }
    if ($('#review-questions-container') && state.activeReview) {
      renderReviewQuestionsList();
    }
    toast(nextReviewed ? 'Đã đánh dấu "Đã ôn" trong Bộ sưu tập lỗi!' : 'Đã chuyển tình huống về "Cần ôn lại".', 'success');
  } catch (error) {
    if (sameViewer(state.user, viewer)) toast(error.message, 'error');
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

async function renderResults() {
  const viewer = state.user;
  const host = $('#page-content');
  host.innerHTML = `${pageHeader('BẢNG ĐIỀU KHIỂN TIẾN BỘ', 'Hồ sơ năng lực, CIA & Sổ tay lỗi', 'Theo dõi chỉ số CIA Triad, Security Hygiene, tiến độ từng chiến dịch và ôn tập bộ sưu tập lỗi chung.')}<div class="empty-state"><div class="empty-icon">📊</div><h3>Đang tổng hợp dữ liệu học tập…</h3></div>`;
  try {
    const [results, quizzes, mistakesPayload] = await Promise.all([
      api('/api/results'),
      api('/api/quizzes'),
      api('/api/mistakes'),
    ]);
    if (!sameViewer(state.user, viewer) || state.page !== 'results') return;
    if (!results.length) {
      host.innerHTML = `${pageHeader('BẢNG ĐIỀU KHIỂN TIẾN BỘ', 'Hồ sơ năng lực, CIA & Sổ tay lỗi', 'Bắt đầu một chiến dịch để xây dựng hồ sơ phản xạ an toàn thông tin của bạn.')}<div class="empty-state"><div class="empty-icon">🌱</div><h3>Chưa có dữ liệu kết quả</h3><p>Hoàn thành bộ đề đầu tiên để mở khóa chỉ số CIA Triad, Security Hygiene và bộ sưu tập lỗi chung.</p><button class="btn btn-primary" data-page="campaigns">Khám phá chiến dịch →</button></div>`;
      return;
    }

    state.resultsCache = { results, quizzes, mistakesPayload };
    state.resultsFilter = 'all';
    if (!['all', 'unreviewed', 'reviewed'].includes(state.mistakesFilter)) state.mistakesFilter = 'all';

    const avg = Math.round(results.reduce((sum, item) => sum + item.score, 0) / results.length);
    const avgTier = scoreTier(avg);

    const avgDims = {};
    CIA_DIMENSIONS.forEach((d) => {
      avgDims[d.key] = Math.round(
        results.reduce((sum, item) => sum + Number(item.dimensions?.[d.key] ?? item.score ?? 0), 0) / results.length
      );
    });
    const avgCia = Math.round((avgDims.confidentiality + avgDims.integrity + avgDims.availability) / 3);
    const avgHygiene = avgDims.hygiene;
    const avgRisk = Math.round(results.reduce((sum, item) => sum + Number(item.risk_score || 0), 0) / results.length);
    const latestHygieneLabel = avgHygiene >= 90 ? 'Chuẩn mực' : (avgHygiene >= 75 ? 'Tốt' : (avgHygiene >= 55 ? 'Cần củng cố' : 'Yếu'));
    const latestRiskLabel = avgRisk === 0 ? 'Rất thấp' : (avgRisk <= 45 ? 'Thấp' : (avgRisk <= 120 ? 'Trung bình' : 'Cao'));

    const mSummary = mistakesPayload?.summary || { total: 0, reviewed: 0, unreviewed: 0 };
    const mPct = mSummary.total ? Math.round((mSummary.reviewed / mSummary.total) * 100) : 100;

    const campaignStats = DEFAULT_CAMPAIGNS.map((camp) => {
      const campAttempts = results.filter((r) => (r.campaign_code || 'canh-giac-lua-dao') === camp.code);
      const best = campAttempts.length ? Math.max(...campAttempts.map((a) => a.score)) : null;
      const firstQuiz = quizzes.find((q) => (q.campaign_code || 'canh-giac-lua-dao') === camp.code);
      return {
        ...camp,
        attempts: campAttempts.length,
        best,
        quizId: firstQuiz?.id || null,
      };
    });

    const recentChronological = [...results].slice(0, 10).reverse();
    const passCount = results.filter((r) => r.score >= 70).length;
    const retryCount = results.length - passCount;

    host.innerHTML = `
      ${pageHeader(
        'BẢNG ĐIỀU KHIỂN TIẾN BỘ',
        'Hồ sơ CIA, Security Hygiene & Bộ sưu tập lỗi',
        'Theo dõi độc lập 4 trụ cột Bảo mật (C), Toàn vẹn (I), Sẵn sàng (A), Vệ sinh an toàn số (Security Hygiene) và quản lý trạng thái ôn tập lỗi.',
        '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-secondary btn-small" type="button" data-action="scroll-mistakes">📕 Sổ tay lỗi (' + mSummary.unreviewed + ' cần ôn)</button><button class="btn btn-primary btn-small" data-page="campaigns">＋ Luyện chiến dịch mới</button></div>'
      )}

      <section class="results-bento">
        <div class="bento-score-card card">
          ${scoreRingSvg(avg, 116)}
          <div class="bento-score-copy">
            <span class="section-kicker">ĐIỂM TỔNG HỢP TRUNG BÌNH</span>
            <span class="tier-pill ${avgTier.klass}">${avgTier.icon} ${esc(avgTier.label)}</span>
            <p>Rủi ro TB: <b>${latestRiskLabel} (${avgRisk}đ)</b> · ${results.length} lượt thi</p>
          </div>
        </div>

        <div class="bento-stat-card card">
          <span class="section-kicker">CHỈ SỐ CIA TRIAD TB</span>
          <div class="bento-stat-value">${avgCia}<small>/100</small></div>
          <div class="mini-progress"><span style="width:${avgCia}%"></span></div>
          <p>C: <b>${avgDims.confidentiality}</b> · I: <b>${avgDims.integrity}</b> · A: <b>${avgDims.availability}</b></p>
        </div>

        <div class="bento-stat-card card">
          <span class="section-kicker">SECURITY HYGIENE TB</span>
          <div class="bento-stat-value">${avgHygiene}<small>/100</small></div>
          <div class="mini-progress"><span style="width:${avgHygiene}%"></span></div>
          <p>Mức vệ sinh số: <b>${latestHygieneLabel}</b></p>
        </div>

        <div class="bento-stat-card card">
          <span class="section-kicker">BỘ SƯU TẬP LỖI ĐÃ ÔN</span>
          <div id="bento-mistakes-value" class="bento-stat-value">${mSummary.reviewed}<small>/${mSummary.total}</small></div>
          <div class="mini-progress"><span style="width:${mPct}%"></span></div>
          <p id="bento-mistakes-sub">${mSummary.total ? `Đã ôn xong · Còn <b>${mSummary.unreviewed} lỗi</b> cần ôn lại` : 'Tuyệt vời! Chưa mắc lỗi nào'}</p>
        </div>
      </section>

      <section class="review-cia-card card" style="margin-bottom:22px">
        <div class="review-nav-head">
          <div>
            <span class="section-kicker">🛡️ PHÂN TÍCH NĂNG LỰC BẢO MẬT ĐA CHIỀU</span>
            <h3>Trung bình 4 trụ cột CIA Triad &amp; Security Hygiene</h3>
          </div>
          <span class="soft-text" style="font-size:12px">Tính trực tiếp từ tác động của từng quyết định trong Chiến dịch</span>
        </div>
        ${ciaMetersGridMarkup(avgDims)}
      </section>

      <section class="results-analytics-grid">
        <div class="analytics-card card">
          <div class="analytics-head">
            <div>
              <span class="section-kicker">BẢN ĐỒ KỸ NĂNG PHÒNG VỆ</span>
              <h3>Tiến độ theo từng chiến dịch</h3>
            </div>
          </div>
          <div class="campaign-mastery-list">
            ${campaignStats.map((camp) => {
              const tier = camp.best !== null ? scoreTier(camp.best) : null;
              return `
                <div class="mastery-item">
                  <span class="mastery-icon" style="background:${campaignTints[camp.code]}">${camp.icon}</span>
                  <div class="mastery-body">
                    <div class="mastery-top">
                      <strong>${esc(camp.title)}</strong>
                      <span>${camp.best !== null ? `Kỷ lục: ${camp.best}/100 (${camp.attempts} lượt)` : 'Chưa làm bài'}</span>
                    </div>
                    <div class="mastery-track">
                      <span style="width:${camp.best ?? 0}%;background:${tier ? tier.color : '#cbd5cf'}"></span>
                    </div>
                  </div>
                  ${camp.quizId ? `<button class="btn btn-ghost btn-small" type="button" data-action="start-quiz" data-id="${camp.quizId}">${camp.attempts ? 'Ôn lại' : 'Thi ngay'}</button>` : ''}
                </div>`;
            }).join('')}
          </div>
        </div>

        <div class="analytics-card card">
          <div class="analytics-head">
            <div>
              <span class="section-kicker">XU HƯỚNG PHONG ĐỘ</span>
              <h3>${recentChronological.length} lượt làm bài gần nhất</h3>
            </div>
            <span class="soft-text" style="font-size:11px">Chạm cột để xem chi tiết CIA &amp; nhánh</span>
          </div>
          <div class="trend-chart" role="list" aria-label="Biểu đồ điểm số các lượt gần nhất">
            ${recentChronological.map((item, idx) => {
              const tier = scoreTier(item.score);
              const barHeight = Math.max(12, item.score);
              return `
                <button type="button" class="trend-bar-col" data-action="view-result" data-id="${item.id}" title="${esc(item.quiz_title)} — ${item.score}/100 điểm · Hygiene ${item.hygiene_score ?? item.score}/100 (${formatDate(item.created_at)})">
                  <span class="trend-score">${item.score}</span>
                  <div class="trend-bar-track">
                    <div class="trend-bar-fill" style="height:${barHeight}%;background:${tier.color}"></div>
                  </div>
                  <span class="trend-label">Lần ${results.length - recentChronological.length + idx + 1}</span>
                </button>`;
            }).join('')}
          </div>
        </div>
      </section>

      <section id="mistakes-notebook-section" class="mistakes-section">
        <div class="mistakes-header-card card">
          <div class="mistakes-header-top">
            <div>
              <span class="section-kicker">📕 BỘ SƯU TẬP LỖI CHUNG (TỔNG HỢP TOÀN BỘ CHIẾN DỊCH)</span>
              <h2>Sổ tay tình huống rủi ro &amp; Trạng thái ôn tập</h2>
              <p id="mistakes-progress-label" class="soft-text">
                ${mSummary.total
                  ? `Đã ôn <b>${mSummary.reviewed}/${mSummary.total}</b> tình huống lỗi (${mPct}%) · Còn <b>${mSummary.unreviewed}</b> mục cần ôn`
                  : 'Bạn chưa có tình huống lỗi nào cần ôn tập'}
              </p>
            </div>
            <div class="mistakes-controls">
              <div class="filter-bar" style="margin:0" role="tablist" aria-label="Lọc theo trạng thái đã ôn">
                <button type="button" class="filter-chip ${state.mistakesFilter === 'all' ? 'active' : ''}" data-action="filter-mistakes-status" data-filter="all">Tất cả <span>${mSummary.total}</span></button>
                <button type="button" class="filter-chip ${state.mistakesFilter === 'unreviewed' ? 'active' : ''}" data-action="filter-mistakes-status" data-filter="unreviewed">⏳ Cần ôn <span>${mSummary.unreviewed}</span></button>
                <button type="button" class="filter-chip ${state.mistakesFilter === 'reviewed' ? 'active' : ''}" data-action="filter-mistakes-status" data-filter="reviewed">✓ Đã ôn <span>${mSummary.reviewed}</span></button>
              </div>
              <select id="mistakes-campaign-select" class="mistakes-campaign-select" aria-label="Lọc lỗi theo chiến dịch">
                <option value="all">Tất cả 5 chiến dịch</option>
                ${DEFAULT_CAMPAIGNS.map((c) => `<option value="${c.code}" ${state.mistakesCampaignFilter === c.code ? 'selected' : ''}>${c.icon} ${esc(c.title)}</option>`).join('')}
              </select>
            </div>
          </div>
          <div class="mistakes-progress-bar"><span id="mistakes-progress-fill" style="width:${mPct}%"></span></div>
        </div>
        <div id="mistakes-collection-container" class="mistakes-list"></div>
      </section>

      <section class="history-section">
        <div class="history-section-head">
          <div>
            <span class="section-kicker">NHẬT KÝ CHI TIẾT</span>
            <h2>Lịch sử các lượt hoàn thành</h2>
          </div>
          <div class="filter-bar">
            <button type="button" class="filter-chip active" data-action="filter-results" data-filter="all">Tất cả <span>${results.length}</span></button>
            <button type="button" class="filter-chip" data-action="filter-results" data-filter="pass">Đạt tốt ≥70đ <span>${passCount}</span></button>
            <button type="button" class="filter-chip" data-action="filter-results" data-filter="retry">Cần ôn lại &lt;70đ <span>${retryCount}</span></button>
          </div>
        </div>
        <div id="results-history-container" class="result-list"></div>
      </section>`;

    renderMistakesCollection();
    renderResultsHistoryList();
  } catch (error) {
    if (!sameViewer(state.user, viewer) || state.page !== 'results') return;
    host.innerHTML = `${pageHeader('NHẬT KÝ HỌC TẬP', 'Kết quả của bạn', 'Không tải được lịch sử.')}<div class="empty-state"><p>${esc(error.message)}</p><button class="btn btn-secondary" data-action="retry-page">Thử lại</button></div>`;
  }
}

async function renderFeedback() {
  const viewer = state.user;
  const request = ++state.resultRequest;
  const isCurrent = () => sameViewer(state.user, viewer) && state.page === 'feedback' && state.resultRequest === request;
  const host = $('#page-content');
  const header = pageHeader('GÓP Ý CẢI THIỆN', 'Đánh giá bộ đề đã làm', 'Chọn một lượt thi đã hoàn thành để đánh giá độ khó hoặc gửi góp ý cho quản trị viên.');
  host.innerHTML = `${header}<div class="empty-state"><p>Đang tải các bộ đề đã làm…</p></div>`;
  try {
    const results = (await api('/api/results')).filter((attempt) => attempt.total_count > 0);
    if (!isCurrent()) return;
    if (!results.length) {
      host.innerHTML = `${header}<div class="empty-state"><h3>Bạn chưa hoàn thành bộ đề nào</h3><p>Chơi xong một chiến dịch để gửi đánh giá.</p><button class="btn btn-primary" data-page="campaigns">Chọn chiến dịch →</button></div>`;
      return;
    }
    const cards = results.map((attempt) => {
      const difficulty = difficultyLabels[attempt.feedback?.difficulty];
      return `<article class="result-row card feedback-result-row">
        <div>
          <span class="history-camp-tag">${esc(attempt.campaign_icon || '🧭')} ${esc(attempt.campaign_title || 'Chiến dịch')}</span>
          <h3 style="margin-top:4px">${esc(attempt.quiz_title)}</h3>
          <p>${formatDate(attempt.created_at)} · ${attempt.score}/100 điểm</p>
        </div>
        <div class="result-row-actions">
          <span class="feedback-tag">${difficulty ? `Đã đánh giá · ${difficulty}` : 'Chưa đánh giá'}</span>
          <button class="btn btn-secondary btn-small" data-action="view-feedback" data-id="${Number(attempt.id)}">${difficulty ? 'Sửa đánh giá' : 'Đánh giá'}</button>
        </div>
      </article>`;
    }).join('');
    host.innerHTML = `${header}<div class="result-list">${cards}</div>`;
  } catch (error) {
    if (!isCurrent()) return;
    host.innerHTML = `${header}<div class="empty-state"><p>${esc(error.message)}</p><button class="btn btn-secondary" data-action="retry-page">Thử lại</button></div>`;
  }
}

async function viewResult(id, focusFeedback = false) {
  const viewer = state.user;
  const page = state.page;
  const request = ++state.resultRequest;
  const isCurrent = () => sameViewer(state.user, viewer) && state.page === page && state.resultRequest === request;
  try {
    const result = await api(`/api/results/${id}`);
    if (isCurrent()) {
      renderReview(result, focusFeedback);
      if (!focusFeedback) window.scrollTo(0, 0);
    }
  } catch (error) {
    if (isCurrent()) toast(error.message, 'error');
  }
}

// ------------------------------- Admin Quiz & Campaign Exam Set Studio -------------------------------

const SAMPLE_BULK_TEXT = `Câu 1: Email thông báo khóa tài khoản ngân hàng khẩn cấp
Bối cảnh: Bạn nhận email lạ từ 'support@bank-verify-vn.com' báo tài khoản sẽ bị khóa sau 2 giờ nếu không bấm link xác thực mật khẩu và OTP.
Mức độ: Cơ bản
A. Chuyển tiếp email vào nhóm chat công ty để mọi người bấm thử
B. Bấm ngay vào liên kết và nhập mật khẩu cùng mã OTP
*C. Kiểm tra kỹ địa chỉ người gửi, xóa email và tự mở ứng dụng chính thức của ngân hàng
D. Trả lời lại email để hỏi nhân viên ngân hàng xem có thật không
Giải thích: Ngân hàng không bao giờ yêu cầu nhập mật khẩu và mã OTP qua đường dẫn gửi trong email.

Câu 2: Mạng Wi-Fi miễn phí không mật khẩu ở sân bay
Bối cảnh: Bạn cần đăng nhập tài khoản ngân hàng để chuyển khoản gấp khi đang ngồi chờ tại sân bay có mạng 'Airport_Free_WiFi' không cần mật khẩu.
Mức độ: Vận dụng
A. Kết nối ngay mạng Wi-Fi miễn phí để chuyển khoản cho nhanh
*B. Tắt Wi-Fi công cộng, bật kết nối 4G/5G cá nhân trước khi mở ứng dụng ngân hàng
C. Mượn điện thoại người ngồi cạnh để đăng nhập ngân hàng của mình
D. Nhắn mật khẩu ngân hàng nhờ bạn ở nhà đăng nhập chuyển giúp
Giải thích: Mạng Wi-Fi công cộng mở rất dễ bị tấn công nghe lén (Man-in-the-Middle); giao dịch nhạy cảm luôn nên dùng mạng di động cá nhân.`;

function isQuestionBlank(q) {
  if (!q) return true;
  const choicesEmpty = !Array.isArray(q.choices) || q.choices.every((c) => !String(c || '').trim());
  return !String(q.question || '').trim()
    && !String(q.context || '').trim()
    && !String(q.explanation || '').trim()
    && choicesEmpty
    && !q.choice_effects?.some((effect) => effect.consequence || effect.risk_points != null);
}

function isQuestionComplete(q) {
  if (!q) return false;
  const promptOk = String(q.question || '').trim().length >= 5;
  const expOk = String(q.explanation || '').trim().length >= 5;
  const choices = Array.isArray(q.choices) ? q.choices.map((c) => String(c || '').trim()) : [];
  if (choices.length !== 4 || choices.some((c) => !c)) return false;
  const unique = new Set(choices.map((c) => c.toLocaleLowerCase('vi-VN')));
  return promptOk && expOk && unique.size === 4 && q.correct_index >= 0 && q.correct_index <= 3;
}

function normaliseDifficulty(raw = '') {
  const text = String(raw || '').trim().toLocaleLowerCase('vi-VN');
  if (text.includes('nâng cao') || text.includes('khó')) return 'Nâng cao';
  if (text.includes('vận dụng') || text.includes('vừa') || text.includes('trung bình')) return 'Vận dụng';
  return 'Cơ bản';
}

function normaliseChoiceEffects(effects) {
  if (effects == null) return undefined;
  if (!Array.isArray(effects) || effects.length !== 4) {
    throw new Error('Hậu quả và điểm rủi ro cần có đúng 4 mục theo thứ tự A, B, C, D.');
  }
  return effects.map((effect, index) => {
    const option = 'ABCD'[index];
    if (!effect || typeof effect !== 'object' || Array.isArray(effect)) {
      throw new Error(`Phương án ${option}: Dữ liệu hậu quả và rủi ro chưa hợp lệ.`);
    }
    const consequence = effect.consequence ?? '';
    const rawRisk = effect.risk_points;
    const risk = String(rawRisk ?? '').trim();
    if (typeof consequence !== 'string' || Array.from(consequence.trim()).length > 1500) {
      throw new Error(`Phương án ${option}: Hậu quả cần là văn bản tối đa 1500 ký tự.`);
    }
    if ((rawRisk != null && typeof rawRisk !== 'string' && !Number.isInteger(rawRisk))
      || (risk && (!/^\d{1,3}$/.test(risk) || Number(risk) > 100))) {
      throw new Error(`Phương án ${option}: Điểm rủi ro phải là số nguyên từ 0 đến 100.`);
    }
    return { consequence: consequence.trim(), risk_points: risk ? Number(risk) : null };
  });
}

function parseBulkQuestions(rawText = '') {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return { valid: [], errors: ['Vui lòng dán nội dung câu hỏi hoặc chọn tệp để nhập.'] };

  // Support JSON array or { questions: [...] }
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.questions) ? parsed.questions : null);
      if (!list) return { valid: [], errors: ['JSON cần là mảng câu hỏi [...] hoặc đối tượng có trường "questions".'] };
      const valid = [];
      const errors = [];
      list.forEach((item, idx) => {
        const q = {
          question: String(item.question || item.prompt || '').trim(),
          context: String(item.context || '').trim(),
          choices: Array.isArray(item.choices) ? item.choices.slice(0, 4).map((c) => String(c || '').trim()) : [],
          correct_index: Number(item.correct_index ?? 0),
          explanation: String(item.explanation || '').trim(),
          difficulty: normaliseDifficulty(item.difficulty || 'Cơ bản'),
        };
        if (!isQuestionComplete(q)) {
          errors.push(`Mục JSON #${idx + 1}: Thiếu câu hỏi, 4 đáp án khác nhau hoặc lời giải thích.`);
          return;
        }
        try {
          q.choice_effects = normaliseChoiceEffects(item.choice_effects);
          valid.push(q);
        } catch (error) {
          errors.push(`Mục JSON #${idx + 1}: ${error.message}`);
        }
      });
      return { valid, errors };
    } catch {
      return { valid: [], errors: ['Định dạng JSON chưa hợp lệ. Hãy kiểm tra dấu ngoặc hoặc dấu phẩy.'] };
    }
  }

  // Plain-text multi-question parser
  const normalized = trimmed.replace(/\r\n/g, '\n');
  let blocks = [];
  if (/^\s*---+\s*$/m.test(normalized)) {
    blocks = normalized.split(/^\s*---+\s*$/m).map((b) => b.trim()).filter(Boolean);
  } else {
    blocks = normalized
      .split(/\n(?=\s*(?:Câu\s*\d+\s*[:.)-]|Question\s*\d+\s*[:.)-]))/i)
      .map((b) => b.trim())
      .filter(Boolean);
    if (blocks.length === 1) {
      const byDoubleNewline = normalized.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
      if (byDoubleNewline.length > 1 && byDoubleNewline.every((b) => /^[*\s✓x[\]]*[ABCD]\s*[.):-]/im.test(b))) {
        blocks = byDoubleNewline;
      }
    }
  }

  const valid = [];
  const errors = [];
  blocks.forEach((block, bIdx) => {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return;
    let question = '';
    let context = '';
    let difficulty = 'Cơ bản';
    const choices = ['', '', '', ''];
    let correctIndex = -1;
    let explanation = '';
    let activeField = '';

    lines.forEach((line) => {
      const qMatch = line.match(/^(?:Câu(?:\s*hỏi)?\s*\d*\s*[:.)-]\s*|Question\s*\d*\s*[:.)-]\s*)(.+)$/i);
      const ctxMatch = line.match(/^(?:Bối cảnh|Tình huống|Ngữ cảnh)\s*[:.-]\s*(.*)$/i);
      const diffMatch = line.match(/^(?:Mức độ|Độ khó)\s*[:.-]\s*(.*)$/i);
      const choiceMatch = line.match(/^(\*|\[\s*x\s*\]|✓)?\s*([ABCD])\s*[.):-]\s*(.+)$/i);
      const ansMatch = line.match(/^(?:Đáp án(?:\s*đúng)?|Correct)\s*[:.-]\s*([ABCD])\b/i);
      const expMatch = line.match(/^(?:Giải thích|Bài học|Lời giải)\s*[:.-]\s*(.*)$/i);

      if (ctxMatch) {
        context = ctxMatch[1].trim();
        activeField = 'context';
      } else if (diffMatch) {
        difficulty = normaliseDifficulty(diffMatch[1]);
        activeField = '';
      } else if (choiceMatch) {
        const letterIdx = 'ABCD'.indexOf(choiceMatch[2].toUpperCase());
        choices[letterIdx] = choiceMatch[3].trim();
        if (choiceMatch[1]) correctIndex = letterIdx;
        activeField = '';
      } else if (ansMatch) {
        correctIndex = 'ABCD'.indexOf(ansMatch[1].toUpperCase());
        activeField = '';
      } else if (expMatch) {
        explanation = expMatch[1].trim();
        activeField = 'explanation';
      } else if (qMatch && !question) {
        question = qMatch[1].trim();
        activeField = 'question';
      } else if (!question) {
        question = line.replace(/^\d+\s*[.):-]\s*/, '').trim();
        activeField = 'question';
      } else if (activeField === 'explanation') {
        explanation = `${explanation} ${line}`.trim();
      } else if (activeField === 'context') {
        context = `${context} ${line}`.trim();
      } else if (activeField === 'question' && !choices.some(Boolean)) {
        question = `${question} ${line}`.trim();
      }
    });

    if (correctIndex < 0) {
      errors.push(`Khối câu #${bIdx + 1} ("${question.slice(0, 36)}…"): Chưa đánh dấu đáp án đúng (thêm dấu * trước đáp án đúng như *C. ... hoặc dòng "Đáp án: C").`);
      return;
    }
    const item = { question, context, choices, correct_index: correctIndex, explanation, difficulty };
    if (!String(question).trim() || String(question).trim().length < 5) {
      errors.push(`Khối câu #${bIdx + 1}: Tiêu đề câu hỏi cần ít nhất 5 ký tự.`);
    } else if (choices.some((c) => !c)) {
      errors.push(`Khối câu #${bIdx + 1} ("${question.slice(0, 32)}…"): Chưa đủ 4 phương án A, B, C, D.`);
    } else if (new Set(choices.map((c) => c.toLocaleLowerCase('vi-VN'))).size !== 4) {
      errors.push(`Khối câu #${bIdx + 1} ("${question.slice(0, 32)}…"): 4 phương án A, B, C, D bị trùng nhau.`);
    } else if (!explanation || explanation.length < 5) {
      errors.push(`Khối câu #${bIdx + 1} ("${question.slice(0, 32)}…"): Thiếu dòng "Giải thích: ..." (ít nhất 5 ký tự).`);
    } else {
      valid.push(item);
    }
  });

  return { valid, errors };
}

function syncBuilderMeta() {
  const b = state.builder;
  if ($('#builder-campaign') && !b.isCore) {
    const nextCamp = $('#builder-campaign').value;
    if (nextCamp && nextCamp !== b.campaignCode) {
      const prevDefaultTopic = campaignByCode(b.campaignCode).topic;
      b.campaignCode = nextCamp;
      if (!$('#builder-category')?.value.trim() || $('#builder-category')?.value.trim() === prevDefaultTopic) {
        b.category = campaignByCode(nextCamp).topic;
      }
    }
  }
  if ($('#builder-title')) b.title = $('#builder-title').value.trim();
  if ($('#builder-category')) b.category = $('#builder-category').value.trim() || campaignByCode(b.campaignCode).topic;
  if ($('#builder-description')) b.description = $('#builder-description').value.trim();
  if ($('#builder-published')) b.isPublished = $('#builder-published').checked;
  if ($('#bulk-import-textarea')) b.bulkText = $('#bulk-import-textarea').value;
}

function validateAndCollectBuilderPayload() {
  syncBuilderMeta();
  const b = state.builder;
  const indexed = b.questions.map((q, idx) => ({ q, idx }));
  const nonBlank = indexed.filter((entry) => !isQuestionBlank(entry.q));

  if (!nonBlank.length) {
    throw new Error('Hãy nhập ít nhất 1 câu hỏi (hoặc dùng tab Nhập nhanh hàng loạt).');
  }

  const cleanedQuestions = nonBlank.map(({ q, idx }) => {
    const num = idx + 1;
    const focusCard = () => {
      if (b.editorTab !== 'cards') {
        b.editorTab = 'cards';
        renderQuizEditor();
      }
      document.getElementById(`builder-q-card-${idx}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    const prompt = String(q.question || '').trim();
    const choices = (q.choices || ['', '', '', '']).map((c) => String(c || '').trim());
    const explanation = String(q.explanation || '').trim();

    if (prompt.length < 5) {
      focusCard();
      throw new Error(`Câu ${num}: Tiêu đề / nội dung câu hỏi cần ít nhất 5 ký tự.`);
    }
    if (choices.some((c) => !c)) {
      focusCard();
      throw new Error(`Câu ${num}: Vui lòng nhập đầy đủ cả 4 phương án A, B, C, D.`);
    }
    if (new Set(choices.map((c) => c.toLocaleLowerCase('vi-VN'))).size !== 4) {
      focusCard();
      throw new Error(`Câu ${num}: Bốn phương án A, B, C, D phải khác nhau.`);
    }
    if (explanation.length < 5) {
      focusCard();
      throw new Error(`Câu ${num}: Phần giải thích cần ít nhất 5 ký tự.`);
    }
    let choiceEffects;
    try {
      choiceEffects = normaliseChoiceEffects(q.choice_effects);
    } catch (error) {
      focusCard();
      throw new Error(`Câu ${num}: ${error.message}`);
    }
    return {
      question: prompt,
      context: String(q.context || '').trim(),
      choices,
      choice_effects: choiceEffects,
      correct_index: Number(q.correct_index ?? 0),
      explanation,
      difficulty: q.difficulty || 'Cơ bản',
    };
  });

  b.questions = cleanedQuestions;
  return {
    title: b.title,
    campaign_code: b.campaignCode,
    category: b.category || campaignByCode(b.campaignCode).topic,
    description: b.description,
    is_published: b.isPublished,
    questions: cleanedQuestions,
  };
}

function refreshQuestionCardIndicators(qIndex) {
  const b = state.builder;
  const q = b.questions[qIndex];
  if (!q) return;
  const ready = isQuestionComplete(q);
  const pill = document.getElementById(`q-status-pill-${qIndex}`);
  if (pill) {
    pill.className = `q-card-status ${ready ? 'is-ready' : ''}`;
    pill.textContent = ready ? '✓ Đã điền đủ' : '○ Đang soạn';
  }
  const mapBtn = document.getElementById(`q-map-btn-${qIndex}`);
  if (mapBtn) {
    mapBtn.classList.toggle('is-ready', ready);
  }
  const readyCount = b.questions.filter(isQuestionComplete).length;
  const counterEl = document.getElementById('builder-ready-count');
  if (counterEl) {
    counterEl.textContent = `${readyCount}/${b.questions.length} câu hoàn chỉnh`;
  }
}

function multiQuestionCardMarkup(q, i, total) {
  const diffOptions = ['Cơ bản', 'Vận dụng', 'Nâng cao'];
  const currentDiff = q.difficulty || 'Cơ bản';
  const choices = Array.isArray(q.choices) && q.choices.length === 4 ? q.choices : ['', '', '', ''];
  const ready = isQuestionComplete(q);
  return `
    <article id="builder-q-card-${i}" class="multi-q-card ${ready ? 'is-ready' : ''}">
      <div class="multi-q-head">
        <div class="multi-q-head-left">
          <span class="multi-q-number">CÂU ${i + 1}</span>
          <span id="q-status-pill-${i}" class="q-card-status ${ready ? 'is-ready' : ''}">${ready ? '✓ Đã điền đủ' : '○ Đang soạn'}</span>
        </div>
        <div class="multi-q-head-right">
          <select class="multi-q-diff" data-q-index="${i}" data-q-field="difficulty" aria-label="Mức độ câu ${i + 1}">
            ${diffOptions.map((d) => `<option value="${d}" ${currentDiff === d ? 'selected' : ''}>${d}</option>`).join('')}
          </select>
          <button class="btn btn-ghost btn-small" type="button" data-action="clone-question" data-index="${i}" title="Nhân bản câu này">📋</button>
          <button class="btn btn-ghost btn-small" type="button" data-action="move-question" data-index="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} title="Đưa lên">↑</button>
          <button class="btn btn-ghost btn-small" type="button" data-action="move-question" data-index="${i}" data-dir="1" ${i === total - 1 ? 'disabled' : ''} title="Đưa xuống">↓</button>
          <button class="btn btn-danger btn-small" type="button" data-action="remove-question" data-index="${i}" ${total <= 1 ? 'disabled title="Cần giữ ít nhất 1 khung câu hỏi"' : 'title="Xóa câu này"'}>×</button>
        </div>
      </div>

      <div class="editor-field">
        <label>Tiêu đề / câu hỏi tình huống <span class="req-mark">*</span></label>
        <input type="text" maxlength="1600" data-q-index="${i}" data-q-field="question"
          placeholder="Ví dụ: Email thông báo khóa tài khoản ngân hàng…" value="${esc(q.question || '')}">
      </div>

      <div class="editor-field">
        <label>Bối cảnh chi tiết (tùy chọn)</label>
        <textarea rows="2" data-q-index="${i}" data-q-field="context"
          placeholder="Mô tả nội dung tin nhắn, đường link giả mạo hoặc lời dụ dỗ để người chơi phân tích…">${esc(q.context || '')}</textarea>
      </div>

      <div class="editor-heading" style="margin-bottom:8px">
        <span style="font-size:11.5px;font-weight:900;color:#617169">4 phương án hành động (chấm tròn bên trái là đáp án đúng) <span class="req-mark">*</span></span>
      </div>
      <p class="choice-editor-hint">Có thể nhập hậu quả và điểm rủi ro từ 0 đến 100 cho từng phương án.</p>
      <div class="choice-editor">
        ${choices.map((choice, ci) => {
          const letter = 'ABCD'[ci];
          const effect = q.choice_effects?.[ci];
          return `<div class="choice-editor-option">
            <div class="choice-input-wrap">
              <input type="radio" name="correct-choice-${i}" value="${ci}" data-q-index="${i}" data-q-field="correct_index"
                ${Number(q.correct_index ?? 0) === ci ? 'checked' : ''} aria-label="Câu ${i + 1} đáp án ${letter} đúng">
              <span class="choice-badge">${letter}</span>
              <input type="text" maxlength="600" data-q-index="${i}" data-q-field="choice" data-choice-index="${ci}"
                aria-label="Câu ${i + 1} phương án ${letter}" placeholder="Phương án ${letter}" value="${esc(choice)}">
            </div>
            <div class="choice-effect-fields">
              <label><span>Hậu quả</span>
                <textarea rows="2" maxlength="1500" aria-label="Câu ${i + 1} hậu quả phương án ${letter}"
                  data-q-index="${i}" data-q-field="consequence" data-choice-index="${ci}">${esc(effect?.consequence ?? '')}</textarea>
              </label>
              <label><span>Điểm rủi ro</span>
                <input type="text" inputmode="numeric" maxlength="3" aria-label="Câu ${i + 1} điểm rủi ro phương án ${letter}"
                  data-q-index="${i}" data-q-field="risk_points" data-choice-index="${ci}" placeholder="0–100" value="${esc(effect?.risk_points ?? '')}">
              </label>
            </div>
          </div>`;
        }).join('')}
      </div>

      <div class="editor-field" style="margin-top:11px;margin-bottom:0">
        <label>Giải thích & bài học phản xạ sau khi trả lời <span class="req-mark">*</span></label>
        <textarea rows="2" data-q-index="${i}" data-q-field="explanation"
          placeholder="Giải thích dấu hiệu nhận diện rủi ro và nguyên tắc an toàn…">${esc(q.explanation || '')}</textarea>
      </div>
    </article>`;
}

function bulkImportMarkup() {
  const b = state.builder;
  const preview = b.bulkText.trim() ? parseBulkQuestions(b.bulkText) : null;
  return `
    <div class="bulk-import-panel">
      <div class="bulk-import-top">
        <div>
          <h3>⚡ Dán hoặc tải lên hàng loạt câu hỏi cùng lúc</h3>
          <p class="soft-text">Copy từ Word / Docs / Notepad theo mẫu bên dưới (đặt dấu <code>*</code> trước đáp án đúng như <code>*C. ...</code>) hoặc dán mảng <code>JSON</code> để nạp 10–50 câu chỉ trong 1 lần bấm.</p>
          <p class="soft-text">Trong JSON, có thể thêm mảng <code>choice_effects</code> theo thứ tự A, B, C, D. Mỗi mục gồm <code>consequence</code> và <code>risk_points</code>.</p>
        </div>
        <div class="bulk-import-tools">
          <button class="btn btn-secondary btn-small" type="button" data-action="fill-bulk-sample">📋 Chèn mẫu 2 câu chuẩn</button>
          <label class="btn btn-secondary btn-small bulk-file-label">
            📂 Chọn tệp .txt / .json
            <input type="file" id="bulk-file-input" accept=".txt,.json" class="hidden">
          </label>
        </div>
      </div>

      <textarea id="bulk-import-textarea" class="bulk-textarea" rows="14"
        placeholder="Dán danh sách nhiều câu hỏi vào đây…&#10;&#10;Câu 1: Tiêu đề câu hỏi...&#10;Bối cảnh: Mô tả tình huống...&#10;Mức độ: Cơ bản&#10;A. Phương án A&#10;B. Phương án B&#10;*C. Phương án C (đặt dấu * trước đáp án đúng)&#10;D. Phương án D&#10;Giải thích: Bài học an toàn rút ra...">${esc(b.bulkText || '')}</textarea>

      <div id="bulk-preview-summary" class="bulk-preview-box">
        ${preview ? `
          <div class="bulk-preview-counts">
            <span class="good-text">✓ Nhận diện hợp lệ: <b>${preview.valid.length} câu hỏi</b></span>
            ${preview.errors.length ? `<span class="bad-text">⚠️ Cần kiểm tra: <b>${preview.errors.length} mục</b></span>` : ''}
          </div>
          ${preview.errors.length ? `<ul class="bulk-error-list">${preview.errors.slice(0, 5).map((err) => `<li>${esc(err)}</li>`).join('')}</ul>` : ''}
        ` : '<span class="soft-text">Dán nội dung vào ô trên để hệ thống tự động đếm và kiểm tra số câu hỏi hợp lệ.</span>'}
      </div>

      <div class="bulk-import-actions">
        <button class="btn btn-secondary" type="button" data-action="switch-editor-tab" data-tab="cards">← Quay lại khung soạn trực tiếp</button>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-secondary" type="button" data-action="apply-bulk-import" data-mode="replace">🔄 Thay thế toàn bộ câu hiện tại</button>
          <button class="btn btn-primary" type="button" data-action="apply-bulk-import" data-mode="append">＋ Nối thêm tất cả vào bộ đề →</button>
        </div>
      </div>
    </div>`;
}

function quickAddSlotsToolbar() {
  return `
    <div class="multi-add-bar">
      <span class="multi-add-label">Thêm nhanh nhiều khung câu hỏi:</span>
      <div class="multi-add-buttons">
        <button class="btn btn-secondary btn-small" type="button" data-action="add-question-slots" data-count="1">＋ 1 câu</button>
        <button class="btn btn-secondary btn-small" type="button" data-action="add-question-slots" data-count="3">＋ 3 câu</button>
        <button class="btn btn-secondary btn-small" type="button" data-action="add-question-slots" data-count="5">＋ 5 câu</button>
        <button class="btn btn-secondary btn-small" type="button" data-action="add-question-slots" data-count="10">＋ 10 câu</button>
        <button class="btn btn-ghost btn-small" type="button" data-action="prune-empty-questions" title="Gỡ bỏ các khung câu hỏi chưa nhập gì">🧹 Xóa khung trống</button>
      </div>
    </div>`;
}

function renderQuizEditor() {
  if (state.page !== 'quiz-editor' || !hasAdminAccess()) return;
  const host = $('#page-content');
  const b = state.builder;
  if (!b.questions.length) b.questions = [blankQuestion()];
  const activeTab = b.editorTab || 'cards';
  const isEditingLive = b.mode === 'quiz' && b.quizId;
  const isSenior = hasSeniorAdminAccess();
  if (isEditingLive && !isSenior) return;
  const campInfo = campaignByCode(b.campaignCode);
  const readyCount = b.questions.filter(isQuestionComplete).length;

  const sidebar = `
    <div class="studio-help card studio-sticky-card">
      <span class="section-kicker">TIẾN ĐỘ SOẠN ĐỀ</span>
      <h3 id="builder-ready-count">${readyCount}/${b.questions.length} câu hoàn chỉnh</h3>
      <p>Bạn có thể nhập liên tiếp nhiều câu hỏi trên cùng một trang hoặc dán hàng loạt, sau đó nhấn <b>Lưu</b> một lần duy nhất.</p>
      <div class="builder-q-minimap">
        ${b.questions.map((q, idx) => `
          <button id="q-map-btn-${idx}" type="button" class="builder-map-pill ${isQuestionComplete(q) ? 'is-ready' : ''}"
            data-action="jump-builder-q" data-index="${idx}" title="Nhảy tới Câu ${idx + 1}">
            ${idx + 1}
          </button>
        `).join('')}
      </div>
      <div class="studio-quick-links">
        <button class="btn btn-secondary btn-small" type="button" data-action="add-question-slots" data-count="5" style="width:100%">＋ Thêm nhanh 5 khung câu</button>
        <button class="btn btn-ghost btn-small" type="button" data-page="admin-quizzes" style="width:100%">← ${isSenior ? 'Bộ đề chiến dịch' : 'Bộ đề của tôi'}</button>
      </div>
    </div>`;

  const footerActions = isEditingLive
    ? `
      <span class="soft-text" style="font-size:12px">Đang chỉnh sửa bộ đề #${b.quizId} thuộc chiến dịch <b>${esc(campInfo.title)}</b></span>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn btn-secondary" type="button" data-page="admin-quizzes">Hủy</button>
        <button class="btn btn-primary" type="button" data-action="save-live-quiz">💾 Lưu toàn bộ câu hỏi (${b.questions.length} câu)</button>
      </div>`
    : `
      <span class="soft-text" style="font-size:12px">${isSenior ? 'Lưu để tiếp tục chỉnh sửa hoặc đăng đề vào Chiến dịch.' : 'Bạn có thể lưu bản nháp để làm tiếp. Khi có ít nhất 3 câu hoàn chỉnh, bấm Lưu và gửi duyệt.'}</span>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn btn-secondary" type="button" data-action="save-draft">Lưu bản nháp</button>
        ${isSenior
          ? '<button class="btn btn-primary" type="button" data-action="save-and-publish-quiz">Lưu và đăng vào Chiến dịch</button>'
          : '<button class="btn btn-primary" type="button" data-action="save-and-submit-draft">Lưu và gửi duyệt</button>'}
      </div>`;

  const editorBody = activeTab === 'bulk'
    ? bulkImportMarkup()
    : `
      ${quickAddSlotsToolbar()}
      <div class="multi-q-stack">
        ${b.questions.map((q, i) => multiQuestionCardMarkup(q, i, b.questions.length)).join('')}
      </div>
      ${quickAddSlotsToolbar()}
    `;

  host.innerHTML = `
    ${pageHeader(
      'BIÊN SOẠN ĐỀ THI CHIẾN DỊCH',
      isEditingLive ? `Chỉnh sửa: ${esc(b.title || 'Bộ đề')}` : 'Soạn nhiều câu hỏi cùng lúc',
      'Thêm 3, 5, 10 khung câu hỏi để nhập liên tục trên một màn hình hoặc dán/tải tệp hàng loạt câu hỏi.'
    )}
    <div class="idea-layout">
      <section class="studio-main card">
        <div class="field-grid">
          <div class="field">
            <label for="builder-campaign">Thuộc Chiến dịch huấn luyện</label>
            <select id="builder-campaign" ${b.isCore ? 'disabled title="Bộ đề gốc được cố định với chiến dịch này"' : ''}>
              ${DEFAULT_CAMPAIGNS.map((c) => `<option value="${c.code}" ${b.campaignCode === c.code ? 'selected' : ''}>${c.icon} ${esc(c.title)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label for="builder-title">Tên bộ đề thi</label>
            <input id="builder-title" maxlength="180" placeholder="Ví dụ: Nhận diện lừa đảo — Đề nâng cao số 2" value="${esc(b.title)}">
          </div>
        </div>
        <div class="field-grid">
          <div class="field">
            <label for="builder-category">Nhãn chuyên đề hiển thị</label>
            <input id="builder-category" maxlength="120" placeholder="Phishing, OTP, mạng xã hội…" value="${esc(b.category)}">
          </div>
          ${isSenior ? `<div class="field" style="justify-content:end">
            <label class="publish-toggle-wrap" for="builder-published">
              <input type="checkbox" id="builder-published" ${b.isPublished ? 'checked' : ''}>
              <span><strong>Mở cho người chơi làm bài</strong><small>Tắt tùy chọn này nếu muốn tạm ẩn bộ đề</small></span>
            </label>
          </div>` : ''}
        </div>
        <div class="field">
          <label for="builder-description">Mô tả mục tiêu bộ đề</label>
          <textarea id="builder-description" rows="2" placeholder="Tóm tắt ngắn gọn kỹ năng người chơi sẽ rèn luyện trong bộ đề này…">${esc(b.description)}</textarea>
        </div>

        <hr class="editor-divider">

        <div class="builder-mode-bar">
          <div class="studio-modes" role="tablist">
            <button type="button" class="mode-btn ${activeTab === 'cards' ? 'active' : ''}" data-action="switch-editor-tab" data-tab="cards">
              🗂️ Soạn nhiều câu trực tiếp (${b.questions.length} khung)
            </button>
            <button type="button" class="mode-btn ${activeTab === 'bulk' ? 'active' : ''}" data-action="switch-editor-tab" data-tab="bulk">
              ⚡ Nhập nhanh hàng loạt (Dán văn bản / JSON)
            </button>
          </div>
        </div>

        ${editorBody}

        <div class="editor-footer" style="margin-top:22px;padding-top:16px;border-top:1px solid var(--line)">
          ${footerActions}
        </div>
      </section>
      <aside class="studio-sidebar">${sidebar}</aside>
    </div>`;
}

function statusLabel(status) {
  return ({ draft: 'Bản nháp', pending_admin_review: 'Đang chờ duyệt', rejected: 'Cần chỉnh sửa', approved: 'Đã xuất bản' })[status] || status;
}

function isDraftEditable(status) {
  return ['draft', 'rejected'].includes(status);
}

async function saveDraft(sendForReview = false) {
  const viewer = state.user;
  const builder = state.builder;
  if (!hasAdminAccess() || (sendForReview && hasSeniorAdminAccess()) || builder.saving) return;
  syncBuilderMeta();
  if (!builder.title || builder.title.length < 3) {
    $('#builder-title')?.focus();
    throw new Error('Tên bộ đề cần ít nhất 3 ký tự.');
  }
  const payload = validateAndCollectBuilderPayload();
  if (sendForReview && payload.questions.length < 3) {
    throw new Error('Bộ đề cần ít nhất 3 câu hỏi hoàn chỉnh trước khi gửi duyệt.');
  }
  const draftBody = {
    title: payload.title,
    campaign_code: payload.campaign_code,
    category: payload.category,
    description: payload.description,
    questions: payload.questions,
  };
  builder.saving = true;
  const saveButtons = $$('[data-action="save-draft"], [data-action="save-and-submit-draft"]', $('#page-content'));
  saveButtons.forEach((button) => { button.disabled = true; });
  try {
    if (builder.draftId) {
      await api(`/api/drafts/${builder.draftId}`, { method: 'PUT', body: draftBody });
    } else {
      const created = await api('/api/drafts', { method: 'POST', body: draftBody });
      if (!sameViewer(state.user, viewer) || state.builder !== builder) return;
      builder.draftId = created.id;
    }
    if (!sameViewer(state.user, viewer) || state.builder !== builder) return;
    if (sendForReview) {
      await api(`/api/drafts/${builder.draftId}/submit`, { method: 'POST', body: {} });
    }
    if (!sameViewer(state.user, viewer) || state.builder !== builder || state.page !== 'quiz-editor') return;
    toast(sendForReview ? 'Đã gửi bộ đề cho quản trị viên cấp cao.' : `Đã lưu bản nháp gồm ${payload.questions.length} câu hỏi!`, 'success');
    state.adminCampaignFilter = 'drafts';
    await navigate('admin-quizzes');
  } finally {
    builder.saving = false;
    saveButtons.forEach((button) => { button.disabled = false; });
  }
}

async function saveLiveQuiz(publishNew = false) {
  if (!hasSeniorAdminAccess()) return;
  const viewer = state.user;
  const builder = state.builder;
  syncBuilderMeta();
  if (!builder.title || builder.title.length < 3) {
    $('#builder-title')?.focus();
    throw new Error('Tên bộ đề cần ít nhất 3 ký tự.');
  }
  const payload = validateAndCollectBuilderPayload();
  if (publishNew) payload.is_published = $('#builder-published') ? $('#builder-published').checked : true;
  if (payload.is_published && payload.questions.length < 3) {
    throw new Error(`Bộ đề mở cho người chơi cần tối thiểu 3 câu hỏi (hiện mới có ${payload.questions.length} câu hoàn chỉnh).`);
  }

  if (builder.mode === 'quiz' && builder.quizId) {
    await api(`/api/admin/quizzes/${builder.quizId}`, { method: 'PUT', body: payload });
    if (!sameViewer(state.user, viewer)) return;
    toast(`Đã lưu cập nhật ${payload.questions.length} câu hỏi cho bộ đề!`, 'success');
  } else if (builder.draftId && payload.is_published) {
    await api(`/api/drafts/${builder.draftId}`, {
      method: 'PUT',
      body: {
        title: payload.title,
        campaign_code: payload.campaign_code,
        category: payload.category,
        description: payload.description,
        questions: payload.questions,
      },
    });
    await api(`/api/admin/drafts/${builder.draftId}/publish`, { method: 'POST', body: {} });
    if (!sameViewer(state.user, viewer)) return;
    toast(`Đã xuất bản bộ đề (${payload.questions.length} câu) vào Chiến dịch!`, 'success');
  } else {
    await api('/api/admin/quizzes', { method: 'POST', body: payload });
    if (!sameViewer(state.user, viewer)) return;
    toast(`Đã tạo bộ đề thi mới (${payload.questions.length} câu) trong Chiến dịch!`, 'success');
  }
  state.adminCampaignFilter = payload.campaign_code;
  await navigate('admin-quizzes');
}

async function loadDraft(id) {
  const viewer = state.user;
  const page = state.page;
  try {
    const item = await api(`/api/drafts/${id}`);
    if (!sameViewer(state.user, viewer) || state.page !== page) return;
    if (!isDraftEditable(item.status)) {
      toast('Bộ đề này hiện không thể chỉnh sửa.', 'error');
      return;
    }
    const cCode = item.payload.campaign_code || 'canh-giac-lua-dao';
    state.builder = {
      mode: 'draft',
      editorTab: 'cards',
      bulkText: '',
      quizId: null,
      draftId: item.id,
      isCore: false,
      isPublished: true,
      campaignCode: cCode,
      title: item.payload.title || '',
      category: item.payload.category || campaignByCode(cCode).topic,
      description: item.payload.description || '',
      questions: item.payload.questions?.length ? item.payload.questions : [blankQuestion()],
    };
    await navigate('quiz-editor');
    toast('Đã mở bản nháp để chỉnh sửa nhiều câu cùng lúc.', 'success');
  } catch (error) { toast(error.message, 'error'); }
}

async function editLiveQuiz(id) {
  if (!hasSeniorAdminAccess()) return;
  const viewer = state.user;
  try {
    const quiz = await api(`/api/admin/quizzes/${id}`);
    if (!sameViewer(state.user, viewer)) return;
    state.builder = {
      mode: 'quiz',
      editorTab: 'cards',
      bulkText: '',
      quizId: quiz.id,
      draftId: null,
      isCore: Boolean(quiz.is_core),
      isPublished: Boolean(quiz.is_published),
      campaignCode: quiz.campaign_code || 'canh-giac-lua-dao',
      title: quiz.title,
      category: quiz.category,
      description: quiz.description || '',
      questions: quiz.questions?.length ? quiz.questions : [blankQuestion()],
    };
    await navigate('quiz-editor');
  } catch (error) { toast(error.message, 'error'); }
}

function newAdminDraft(campaignCode) {
  const fallback = (state.adminCampaignFilter && !['all', 'drafts'].includes(state.adminCampaignFilter))
    ? state.adminCampaignFilter
    : 'canh-giac-lua-dao';
  state.builder = emptyBuilder(campaignCode || fallback);
  navigate('quiz-editor');
}

async function publishAdminDraft(id) {
  if (!hasSeniorAdminAccess()) return;
  if (!confirm('Đăng bộ đề này ngay để người chơi có thể nhìn thấy trong Chiến dịch?')) return;
  try {
    const result = await api(`/api/admin/drafts/${id}/publish`, { method: 'POST', body: {} });
    toast(result.message || 'Đã đăng bộ đề.', 'success');
    await renderAdminQuizzes();
  } catch (error) { toast(error.message, 'error'); }
}

async function deleteAdminDraft(id) {
  if (!confirm('Xóa vĩnh viễn bản nháp này?')) return;
  try {
    await api(`/api/drafts/${id}`, { method: 'DELETE' });
    toast('Đã xóa bản nháp.', 'success');
    await renderAdminQuizzes();
  } catch (error) { toast(error.message, 'error'); }
}

async function toggleQuizStatus(id, nextPublished) {
  if (!hasSeniorAdminAccess()) return;
  try {
    const res = await api(`/api/admin/quizzes/${id}/status`, { method: 'PATCH', body: { is_published: nextPublished } });
    toast(res.message || 'Đã cập nhật trạng thái bộ đề.', 'success');
    await renderAdminQuizzes();
  } catch (error) { toast(error.message, 'error'); }
}

async function duplicateQuiz(id) {
  if (!hasSeniorAdminAccess()) return;
  try {
    const res = await api(`/api/admin/quizzes/${id}/duplicate`, { method: 'POST', body: {} });
    toast(res.message || 'Đã nhân bản bộ đề.', 'success');
    await renderAdminQuizzes();
  } catch (error) { toast(error.message, 'error'); }
}

async function deleteQuiz(id) {
  if (!hasSeniorAdminAccess()) return;
  if (!confirm('Xóa bộ đề thi này? Lịch sử làm bài gắn với bộ đề này cũng sẽ bị xóa.')) return;
  try {
    const res = await api(`/api/admin/quizzes/${id}`, { method: 'DELETE' });
    toast(res.message || 'Đã xóa bộ đề thi.', 'success');
    await renderAdminQuizzes();
  } catch (error) { toast(error.message, 'error'); }
}

async function submitDraftForReview(button) {
  if (state.user?.role !== 'admin' || button.disabled) return;
  const viewer = state.user;
  button.disabled = true;
  try {
    await api(`/api/drafts/${Number(button.dataset.id)}/submit`, { method: 'POST', body: {} });
    if (state.user !== viewer) return;
    toast('Đã gửi bộ đề cho quản trị viên cấp cao.', 'success');
    await renderAdminQuizzes();
  } catch (error) {
    if (state.user === viewer) toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

function renderDraftCards(drafts, isSenior) {
  if (!drafts.length) return '<div class="empty-state"><p>Bạn chưa soạn bộ đề nào.</p></div>';
  return `<div class="inbox-list">${drafts.map((item) => {
    const editable = isDraftEditable(item.status);
    const statusClass = item.status === 'pending_admin_review' ? 'pending' : esc(item.status);
    const action = isSenior
      ? `<button class="btn btn-primary btn-small" type="button" data-action="publish-admin-draft" data-id="${item.id}">Đăng bộ đề</button>`
      : `<button class="btn btn-primary btn-small" type="button" data-action="submit-draft" data-id="${item.id}" ${item.question_count < 3 ? 'disabled aria-describedby="draft-review-minimum-' + item.id + '"' : ''}>Gửi duyệt</button>`;
    return `<article class="inbox-card card">
      <div class="inbox-card-head">
        <div>
          <h3>${esc(item.title)}</h3>
          <div class="inbox-meta">${esc(item.campaign_title || 'Chiến dịch')} · ${item.question_count} câu · cập nhật ${formatDate(item.updated_at)}</div>
        </div>
        <span class="status-chip ${statusClass}">${esc(statusLabel(item.status))}</span>
      </div>
      ${item.status === 'rejected' && item.moderation_note ? `<p class="draft-review-note"><strong>Yêu cầu chỉnh sửa</strong> ${esc(item.moderation_note)}</p>` : ''}
      ${editable ? `<div class="inbox-actions draft-review-actions">
        ${!isSenior && item.question_count < 3 ? `<span id="draft-review-minimum-${item.id}" class="inbox-meta">Cần ít nhất 3 câu để gửi duyệt.</span>` : ''}
        <button class="btn btn-danger btn-small" type="button" data-action="delete-draft" data-id="${item.id}">Xóa nháp</button>
        <button class="btn btn-secondary btn-small" type="button" data-action="load-draft" data-id="${item.id}">Mở chỉnh sửa</button>
        ${action}
      </div>` : ''}
    </article>`;
  }).join('')}</div>`;
}

async function renderAdminQuizzes() {
  if (state.page !== 'admin-quizzes' || !hasAdminAccess()) return;
  const viewer = state.user;
  const host = $('#page-content');
  const isSenior = hasSeniorAdminAccess();
  const title = isSenior ? 'Quản lý bộ đề thi theo chiến dịch' : 'Bộ đề của tôi';
  host.innerHTML = `${pageHeader('', title, '')}<div class="empty-state"><h3>Đang tải bộ đề…</h3></div>`;
  try {
    const data = await api('/api/admin/quizzes');
    if (state.page !== 'admin-quizzes' || !sameViewer(state.user, viewer)) return;

    const campaigns = data.campaigns || DEFAULT_CAMPAIGNS;
    const allQuizzes = data.quizzes || data.published || [];
    const drafts = data.drafts || [];
    if (!isSenior) {
      host.innerHTML = `
        ${pageHeader(
          '',
          title,
          'Soạn bộ đề và gửi quản trị viên cấp cao duyệt. Theo dõi trạng thái và yêu cầu chỉnh sửa tại đây.',
          '<button class="btn btn-primary" type="button" data-action="new-admin-draft">＋ Tạo bộ đề mới</button>'
        )}
        ${renderDraftCards(drafts, false)}`;
      return;
    }
    const activeFilter = state.adminCampaignFilter || 'all';
    const totalQuestions = allQuizzes.reduce((s, q) => s + (q.question_count || 0), 0);
    const publishedCount = allQuizzes.filter((q) => q.is_published).length;

    const filterChips = `
      <div class="filter-bar admin-campaign-tabs" role="tablist" aria-label="Chọn chiến dịch quản lý">
        <button type="button" class="filter-chip ${activeFilter === 'all' ? 'active' : ''}" data-action="filter-admin-campaign" data-campaign="all">
          🗂️ Tất cả chiến dịch <span>${allQuizzes.length}</span>
        </button>
        ${campaigns.map((c) => `
          <button type="button" class="filter-chip ${activeFilter === c.code ? 'active' : ''}" data-action="filter-admin-campaign" data-campaign="${c.code}">
            ${c.icon} ${esc(c.title)} <span>${c.quiz_count ?? 0}</span>
          </button>
        `).join('')}
        <button type="button" class="filter-chip ${activeFilter === 'drafts' ? 'active' : ''}" data-action="filter-admin-campaign" data-campaign="drafts">
          📝 Bản nháp đang soạn <span>${drafts.length}</span>
        </button>
      </div>`;

    const visibleCampaigns = activeFilter === 'all'
      ? campaigns
      : campaigns.filter((c) => c.code === activeFilter);

    const campaignBlocks = activeFilter === 'drafts' ? '' : visibleCampaigns.map((camp) => {
      const cQuizzes = allQuizzes.filter((q) => q.campaign_code === camp.code);
      return `
        <section class="admin-campaign-group card">
          <div class="admin-campaign-head">
            <div class="admin-campaign-info">
              <span class="campaign-section-icon" style="background:${campaignTints[camp.code] || '#e3f1e6'}">${camp.icon}</span>
              <div>
                <h3>${esc(camp.title)}</h3>
                <p>${esc(camp.topic)} · <b>${cQuizzes.length} bộ đề</b> · ${camp.question_count || 0} câu hỏi · ${camp.attempt_count || 0} lượt người chơi đã thi</p>
              </div>
            </div>
            <button class="btn btn-secondary btn-small" type="button" data-action="new-admin-draft" data-campaign="${camp.code}">
              ＋ Thêm đề cho chiến dịch này
            </button>
          </div>
          <div class="admin-quiz-list">
            ${cQuizzes.length ? cQuizzes.map((quiz) => `
              <article class="admin-quiz-row ${quiz.is_published ? '' : 'is-hidden-quiz'}">
                <div class="admin-quiz-main">
                  <div class="admin-quiz-badges">
                    <span class="status-chip ${quiz.is_published ? 'approved' : 'pending'}">${quiz.is_published ? '● Đang mở thi' : '○ Đang tạm ẩn'}</span>
                    <span class="pill ${quiz.is_core ? 'pill-mint' : 'pill-lav'}">${quiz.is_core ? 'Đề gốc chiến dịch' : 'Đề bổ sung'}</span>
                    <span class="admin-quiz-stat">📋 ${quiz.question_count} câu</span>
                    <span class="admin-quiz-stat">🎮 ${quiz.attempt_count} lượt thi${quiz.attempt_count ? ` · ĐTB ${quiz.avg_score}/100` : ''}</span>
                  </div>
                  <h4>${esc(quiz.title)}</h4>
                  ${quiz.description ? `<p>${esc(quiz.description)}</p>` : ''}
                </div>
                <div class="admin-quiz-actions">
                  <button class="btn btn-primary btn-small" type="button" data-action="edit-live-quiz" data-id="${quiz.id}">✏️ Sửa đề & câu hỏi</button>
                  <button class="btn btn-secondary btn-small" type="button" data-action="toggle-quiz-status" data-id="${quiz.id}" data-published="${!quiz.is_published}">
                    ${quiz.is_published ? 'Tạm ẩn' : 'Mở đề'}
                  </button>
                  <button class="btn btn-ghost btn-small" type="button" data-action="duplicate-quiz" data-id="${quiz.id}" title="Tạo bản sao để làm đề mới">Nhân bản</button>
                  <button class="btn btn-danger btn-small" type="button" data-action="delete-quiz" data-id="${quiz.id}">Xóa</button>
                </div>
              </article>
            `).join('') : '<div class="empty-state" style="padding:20px"><p>Chưa có bộ đề nào trong chiến dịch này. Hãy nhấn “＋ Thêm đề cho chiến dịch này”.</p></div>'}
          </div>
        </section>`;
    }).join('');

    const draftsSection = (activeFilter === 'all' || activeFilter === 'drafts') ? `
      <section class="admin-library-section">
        <div class="editor-heading">
          <h3>📝 Bản nháp chưa xuất bản <span class="pill pill-mint">${drafts.length}</span></h3>
          <span>Lưu tạm trước khi đưa vào chiến dịch chính thức</span>
        </div>
        ${renderDraftCards(drafts, true)}
      </section>` : '';

    host.innerHTML = `
      ${pageHeader(
        'QUẢN TRỊ KHO ĐỀ THI',
        'Quản lý bộ đề thi theo từng chiến dịch',
        'Xem toàn bộ 5 chiến dịch, biên soạn thêm nhiều bộ đề cho từng chiến dịch hoặc chỉnh sửa câu hỏi trực tiếp.',
        '<button class="btn btn-primary" type="button" data-action="new-admin-draft">＋ Tạo bộ đề thi mới</button>'
      )}
      <div class="admin-summary admin-summary-4">
        <div class="admin-stat card"><span>CHIẾN DỊCH ĐÀO TẠO</span><b>${campaigns.length}</b></div>
        <div class="admin-stat card"><span>BỘ ĐỀ ĐANG MỞ / TỔNG</span><b>${publishedCount}/${allQuizzes.length}</b></div>
        <div class="admin-stat card"><span>TỔNG CÂU HỎI TÌNH HUỐNG</span><b>${totalQuestions}</b></div>
        <div class="admin-stat card"><span>BẢN NHÁP CỦA BẠN</span><b>${drafts.length}</b></div>
      </div>
      ${filterChips}
      <div class="admin-campaigns-stack">${campaignBlocks}</div>
      ${draftsSection}`;
  } catch (error) {
    if (state.page !== 'admin-quizzes' || !sameViewer(state.user, viewer)) return;
    host.innerHTML = `${pageHeader('KHU VỰC QUẢN TRỊ', 'Kho bộ đề', 'Không tải được danh sách bộ đề.')}<div class="empty-state"><p>${esc(error.message)}</p><button class="btn btn-secondary" data-action="retry-page">Thử lại</button></div>`;
  }
}

// ------------------------------- Admin Feedback & Inbox -------------------------------

function feedbackPaginationMarkup(total, currentPage, pageSize, itemCount) {
  if (total <= 0 || itemCount <= 0) return '';
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const startItem = (currentPage - 1) * pageSize + 1;
  const endItem = Math.min(total, startItem + itemCount - 1);
  const pages = [];
  for (let p = 1; p <= totalPages; p += 1) {
    if (p === 1 || p === totalPages || Math.abs(p - currentPage) <= 1) {
      pages.push(p);
    } else if (pages[pages.length - 1] !== '...') {
      pages.push('...');
    }
  }

  return `
    <nav class="campaign-pagination admin-feedback-pagination card" aria-label="Phân trang phản hồi">
      <div class="campaign-pagination-info">
        Hiển thị <b>${startItem}–${endItem}</b> trong tổng số <b>${total}</b> phản hồi ·
        <span>${pageSize} phản hồi / trang</span>
      </div>
      <div class="campaign-pagination-controls">
        <button type="button" class="page-nav-btn" data-action="feedback-page" data-page-num="${currentPage - 1}" ${currentPage <= 1 ? 'disabled' : ''}>
          ← Trước
        </button>
        <div class="page-num-list">
          ${pages.map((p) => (p === '...'
            ? '<span class="page-ellipsis" aria-hidden="true">…</span>'
            : `<button type="button" class="page-num-btn ${p === currentPage ? 'active' : ''}" data-action="feedback-page" data-page-num="${p}" aria-label="Trang ${p}" ${p === currentPage ? 'aria-current="page"' : ''}>${p}</button>`)).join('')}
        </div>
        <button type="button" class="page-nav-btn" data-action="feedback-page" data-page-num="${currentPage + 1}" ${currentPage >= totalPages ? 'disabled' : ''}>
          Tiếp →
        </button>
      </div>
    </nav>`;
}

async function renderAdminFeedback() {
  if (state.page !== 'admin-feedback' || !hasAdminAccess()) return;
  const viewer = state.user;
  const filter = state.feedbackInbox;
  const pageSize = FEEDBACK_PAGE_SIZES.includes(Number(filter.pageSize)) ? Number(filter.pageSize) : 20;
  filter.pageSize = pageSize;
  const currentPage = Math.max(1, Number(filter.page) || 1);
  filter.page = currentPage;
  const offset = (currentPage - 1) * pageSize;

  const request = ++filter.revision;
  const host = $('#page-content');
  let results = $('#admin-feedback-items', host);
  if (!results) {
    host.innerHTML = `${pageHeader('KHU VỰC QUẢN TRỊ', 'Phản hồi bộ đề', 'Xem độ khó và góp ý mà người chơi gửi sau khi hoàn thành từng lượt làm bài.')}
      <div id="admin-feedback-counts" class="admin-summary" aria-label="Số đánh giá theo độ khó"></div>
      <div id="admin-feedback-toolbar" class="admin-feedback-toolbar">
        <div class="field admin-feedback-filter">
          <label for="admin-feedback-difficulty">Lọc theo độ khó</label>
          <select id="admin-feedback-difficulty">
            <option value="">Tất cả mức độ</option>
            ${Object.entries(difficultyLabels).map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}
          </select>
        </div>
        <div class="field admin-feedback-pagesize" role="group" aria-label="Số phản hồi trên 1 trang">
          <span class="field-label">Số phản hồi / trang</span>
          <div class="feedback-pagesize-pills">
            ${FEEDBACK_PAGE_SIZES.map((size) => `
              <button type="button" class="page-num-btn feedback-size-btn ${size === pageSize ? 'active' : ''}" data-action="feedback-pagesize" data-size="${size}" aria-pressed="${size === pageSize}">
                ${size}
              </button>`).join('')}
          </div>
        </div>
      </div>
      <section id="admin-feedback-items" aria-label="Các phản hồi đã nhận"></section>`;
    results = $('#admin-feedback-items', host);
  }
  const diffSelect = $('#admin-feedback-difficulty', host);
  if (diffSelect) diffSelect.value = filter.difficulty;
  $$('[data-action="feedback-pagesize"]', host).forEach((btn) => {
    const active = Number(btn.dataset.size) === pageSize;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  results.setAttribute('aria-busy', 'true');
  results.innerHTML = '<p class="soft-text">Đang tải phản hồi…</p>';
  const isCurrent = () => sameViewer(state.user, viewer) && state.page === 'admin-feedback'
    && filter.revision === request && results.isConnected;
  const params = new URLSearchParams({ offset: String(offset), page_size: String(pageSize) });
  if (filter.difficulty) params.set('difficulty', filter.difficulty);
  try {
    const data = await api(`/api/admin/feedback?${params}`);
    if (!isCurrent()) return;
    $('#admin-feedback-counts', host).innerHTML = Object.entries(difficultyLabels).map(([value, label]) =>
      `<div class="admin-stat card"><span>MỨC ĐỘ: ${label.toUpperCase()}</span><b>${Number(data.counts[value] || 0)}</b></div>`
    ).join('');
    const total = Number(data.total ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    if (total > 0 && currentPage > totalPages) {
      filter.page = totalPages;
      syncUrlHash(true);
      await renderAdminFeedback();
      return;
    }
    const cards = data.items.map((item) => `<article class="inbox-card card">
      <div class="inbox-card-head">
        <div>
          <h3>${esc(item.quiz_title)}</h3>
          <p class="feedback-meta">${esc(item.display_name)} · ${formatDate(item.updated_at)}</p>
        </div>
        <span class="feedback-tag">${difficultyLabels[item.difficulty]}</span>
      </div>
      ${item.comment ? `<p class="feedback-comment">${esc(item.comment)}</p>` : ''}
    </article>`).join('');
    const pagination = feedbackPaginationMarkup(total, currentPage, pageSize, data.items.length);
    const content = cards ? `<div class="inbox-list">${cards}</div>`
      : '<div class="empty-state"><p>Chưa có phản hồi phù hợp.</p></div>';
    results.innerHTML = content + pagination;
  } catch (error) {
    if (isCurrent()) results.innerHTML = `<div class="empty-state"><p>${esc(error.message)}</p><button class="btn btn-secondary" data-action="retry-page">Thử lại</button></div>`;
  } finally {
    if (isCurrent()) results.removeAttribute('aria-busy');
  }
}

function renderReviewCard(item) {
  const { questions, description } = item.payload;
  const campaignTitle = item.campaign_title || campaignByCode(item.payload.campaign_code).title;
  return `<article class="inbox-card card">
    <div class="inbox-card-head">
      <div>
        <h3>${esc(item.title)}</h3>
        <p class="inbox-meta">${esc(campaignTitle)} · ${item.question_count} câu · ${esc(item.author)} · ${formatDate(item.submitted_at)}</p>
      </div>
      <span class="status-chip pending">Đang chờ duyệt</span>
    </div>
    <details class="submission-details">
      <summary>Xem bộ đề (${questions.length} câu)</summary>
      ${description ? `<p class="draft-review-note">${esc(description)}</p>` : ''}
      <div class="submission-questions">${questions.map((question, index) => `
        <div class="preview-q">
          <b>Câu ${index + 1} · ${esc(question.question)}</b>
          ${question.context ? `<p>${esc(question.context)}</p>` : ''}
          <div class="submission-options">${question.choices.map((choice, choiceIndex) => `
            <div class="submission-option ${choiceIndex === question.correct_index ? 'is-right' : ''}">
              ${String.fromCharCode(65 + choiceIndex)}. ${esc(choice)}
              ${choiceIndex === question.correct_index ? '✓ Đáp án đúng' : ''}
              ${choiceEffectMarkup(question.choice_effects?.[choiceIndex])}
            </div>`).join('')}</div>
          <p class="submission-explanation"><b>Giải thích</b> ${esc(question.explanation)}</p>
        </div>`).join('')}</div>
      <div class="inbox-actions draft-review-actions">
        <button class="btn btn-secondary btn-small" type="button" data-action="reject-submission" data-id="${item.id}">Trả về chỉnh sửa</button>
        <button class="btn btn-primary btn-small" type="button" data-action="approve-submission" data-id="${item.id}">Duyệt và mở đề</button>
      </div>
    </details>
  </article>`;
}

async function renderAdmin() {
  if (state.page !== 'admin' || !hasSeniorAdminAccess()) return;
  const viewer = state.user;
  const host = $('#page-content');
  const heading = pageHeader('', 'Duyệt bộ đề', 'Xem bộ đề do quản trị viên thường gửi. Đề được duyệt sẽ mở cho người chơi trong Chiến dịch.');
  host.innerHTML = `${heading}<div class="empty-state"><p>Đang tải danh sách chờ duyệt…</p></div>`;
  try {
    const [summary, inbox] = await Promise.all([api('/api/admin/summary'), api('/api/admin/inbox')]);
    if (state.page !== 'admin' || !sameViewer(state.user, viewer)) return;
    $('#admin-badge').textContent = inbox.length;
    $('#admin-badge').classList.toggle('hidden', inbox.length === 0);
    host.innerHTML = `${heading}
      <div class="admin-summary draft-review-summary">
        <div class="admin-stat card"><span>ĐANG CHỜ DUYỆT</span><b>${summary.pending}</b></div>
        <div class="admin-stat card"><span>BỘ ĐỀ ĐÃ XUẤT BẢN</span><b>${summary.published}</b></div>
      </div>
      ${inbox.length ? `<div class="inbox-list">${inbox.map(renderReviewCard).join('')}</div>` : '<div class="empty-state"><h3>Chưa có bộ đề chờ duyệt</h3></div>'}`;
  } catch (error) {
    if (state.page !== 'admin' || !sameViewer(state.user, viewer)) return;
    host.innerHTML = `${heading}<div class="empty-state"><p>${esc(error.message)}</p><button type="button" class="btn btn-secondary" data-action="retry-page">Thử lại</button></div>`;
  }
}

async function decideSubmission(button, decision, body) {
  if (!hasSeniorAdminAccess() || button.disabled) return;
  const viewer = state.user;
  const actions = $$('button', button.closest('.draft-review-actions'));
  actions.forEach((action) => { action.disabled = true; });
  try {
    await api(`/api/admin/inbox/${Number(button.dataset.id)}/${decision}`, { method: 'POST', body });
    if (state.user !== viewer) return;
    toast(decision === 'approve' ? 'Đã duyệt và mở bộ đề trong Chiến dịch.' : 'Đã trả bộ đề để chỉnh sửa.', 'success');
    await renderAdmin();
  } catch (error) {
    if (state.user === viewer) toast(error.message, 'error');
  } finally {
    actions.forEach((action) => { action.disabled = false; });
  }
}

async function approveSubmission(button) {
  if (!hasSeniorAdminAccess() || !confirm('Duyệt bộ đề này và cho phép mọi người chơi?')) return;
  await decideSubmission(button, 'approve', {});
}

async function rejectSubmission(button) {
  if (!hasSeniorAdminAccess()) return;
  const reason = prompt('Ghi lý do chỉnh sửa để gửi lại người soạn.');
  if (reason === null) return;
  if (reason.trim().length < 3) { toast('Hãy nhập lý do cụ thể ít nhất 3 ký tự.', 'error'); return; }
  await decideSubmission(button, 'reject', { reason: reason.trim() });
}

// ------------------------------- Admin Management (Quản lý Admin & Tài khoản) -------------------------------

function renderAccountRow(user, canManage) {
  const isSelf = user.id === state.user?.id;
  const isEditing = state.accountList.editingUserId === user.id;
  const roleBadgeClass = user.role === 'super_admin' ? 'role-super' : (user.role === 'admin' ? 'role-admin' : 'role-player');
  const roleIcon = user.role === 'super_admin' ? '👑' : (user.role === 'admin' ? '🛡️' : '🎮');
  const initial = (user.display_name || user.email || 'U').trim().charAt(0).toUpperCase();

  let controls = '';
  if (canManage) {
    if (user.role === 'player') {
      controls = `
        <button class="btn btn-primary btn-small" type="button" data-action="change-user-role"
          data-id="${Number(user.id)}" data-role="admin" data-email="${esc(user.email)}">
          ＋ Cấp quyền Admin
        </button>`;
    } else {
      controls = `
        <button class="btn btn-secondary btn-small" type="button" data-action="toggle-edit-admin" data-id="${Number(user.id)}">
          ${isEditing ? 'Đóng sửa' : '✏️ Sửa / Đổi mật khẩu'}
        </button>
        ${!isSelf && user.role === 'admin' ? `
          <button class="btn btn-ghost btn-small" type="button" data-action="change-user-role"
            data-id="${Number(user.id)}" data-role="player" data-email="${esc(user.email)}">
            Thu hồi quyền
          </button>
          <button class="btn btn-danger btn-small" type="button" data-action="delete-admin-user"
            data-id="${Number(user.id)}" data-email="${esc(user.email)}">
            Xóa
          </button>
        ` : ''}`;
    }
  }

  const editDrawer = (canManage && isEditing) ? `
    <form class="admin-inline-edit" data-form="update-admin-user" data-user-id="${Number(user.id)}">
      <div class="field-grid admin-edit-grid">
        <div class="field">
          <label>Tên hiển thị</label>
          <input type="text" name="display_name" minlength="2" maxlength="80" required value="${esc(user.display_name)}">
        </div>
        <div class="field">
          <label>Mật khẩu mới (để trống nếu giữ nguyên)</label>
          <input type="password" name="password" minlength="8" maxlength="128" placeholder="Tối thiểu 8 ký tự">
        </div>
        <div class="field">
          <label>Cấp độ quản trị</label>
          <select name="role" ${isSelf ? 'disabled title="Không thể tự hạ quyền của chính mình"' : ''}>
            <option value="admin" ${user.role === 'admin' ? 'selected' : ''}>Quản trị viên thường</option>
            <option value="super_admin" ${user.role === 'super_admin' ? 'selected' : ''}>Quản trị viên cấp cao</option>
            ${!isSelf ? `<option value="player" ${user.role === 'player' ? 'selected' : ''}>Chuyển về Người chơi</option>` : ''}
          </select>
        </div>
      </div>
      <div class="admin-edit-actions">
        <button class="btn btn-ghost btn-small" type="button" data-action="toggle-edit-admin" data-id="${Number(user.id)}">Hủy</button>
        <button class="btn btn-primary btn-small" type="submit">Lưu thay đổi ✓</button>
      </div>
    </form>` : '';

  return `
    <article class="admin-user-card card ${isEditing ? 'is-editing' : ''}">
      <div class="admin-user-main">
        <div class="admin-user-identity">
          <span class="avatar admin-avatar ${roleBadgeClass}">${esc(initial)}</span>
          <div>
            <div class="admin-user-name-row">
              <h3>${esc(user.display_name)}</h3>
              ${isSelf ? '<span class="pill pill-mint">Tài khoản của bạn</span>' : ''}
            </div>
            <p>${esc(user.email)} · Tham gia ${formatDate(user.created_at)}</p>
          </div>
        </div>
        <div class="result-row-actions">
          <span class="role-badge ${roleBadgeClass}">${roleIcon} ${esc(roleLabels[user.role] || user.role)}</span>
          ${controls}
        </div>
      </div>
      ${editDrawer}
    </article>`;
}

async function renderAdminUsers() {
  if (!hasAdminAccess() || state.page !== 'admin-users') return;
  const page = $('#page-content');
  const list = state.accountList;
  const revision = ++list.revision;
  const viewer = state.user;
  const isSuper = viewer?.role === 'super_admin';

  page.innerHTML = `
    ${pageHeader(
      'QUẢN TRỊ HỆ THỐNG',
      'Quản lý Admin & Phân quyền',
      isSuper
        ? 'Thêm mới quản trị viên, phân quyền cấp cao/thường, đặt lại mật khẩu hoặc cấp quyền Admin cho người chơi.'
        : 'Danh sách đội ngũ quản trị viên vận hành hệ thống. Chỉ Quản trị viên cấp cao được thêm/thu hồi quyền Admin.',
      isSuper
        ? `<button class="btn btn-primary" type="button" data-action="toggle-create-admin">${list.showCreateForm ? '✕ Đóng biểu mẫu tạo Admin' : '＋ Thêm tài khoản Admin mới'}</button>`
        : ''
    )}
    <div id="admin-role-summary" class="admin-summary"></div>
    ${isSuper && list.showCreateForm ? `
      <section class="admin-create-panel card">
        <div class="editor-heading">
          <h3>＋ Tạo tài khoản Quản trị viên mới</h3>
          <span>Tài khoản được cấp quyền ngay sau khi tạo</span>
        </div>
        <form id="admin-create-user-form" class="admin-create-form">
          <div class="field-grid admin-create-grid">
            <div class="field">
              <label for="new-admin-name">Tên hiển thị</label>
              <input id="new-admin-name" name="display_name" type="text" minlength="2" maxlength="80" required placeholder="Ví dụ: Nguyễn Văn An">
            </div>
            <div class="field">
              <label for="new-admin-email">Email đăng nhập</label>
              <input id="new-admin-email" name="email" type="email" maxlength="255" required placeholder="admin.moi@donvi.vn">
            </div>
            <div class="field">
              <label for="new-admin-password">Mật khẩu khởi tạo</label>
              <input id="new-admin-password" name="password" type="password" minlength="8" maxlength="128" required placeholder="Tối thiểu 8 ký tự">
            </div>
            <div class="field">
              <label for="new-admin-role">Phân quyền</label>
              <select id="new-admin-role" name="role">
                <option value="admin">🛡️ Quản trị viên thường (Quản lý bộ đề, duyệt thư, xem phản hồi)</option>
                <option value="super_admin">👑 Quản trị viên cấp cao (Toàn quyền + Quản lý Admin)</option>
              </select>
            </div>
          </div>
          <div class="editor-footer" style="margin-top:8px">
            <span class="soft-text" style="font-size:11px">Mật khẩu được mã hóa an toàn bằng Argon2.</span>
            <button class="btn btn-primary btn-small" type="submit">Tạo tài khoản Admin ✓</button>
          </div>
        </form>
      </section>
    ` : ''}

    <div class="admin-users-toolbar">
      <div id="admin-role-tabs" class="filter-bar"></div>
      <form id="admin-account-search" class="admin-account-search" role="search">
        <input id="admin-account-query" name="q" type="search" maxlength="255" placeholder="Tìm theo tên hoặc email…" value="${esc(list.query)}">
        <button class="btn btn-secondary btn-small" type="submit">Tìm kiếm</button>
        ${list.query ? '<button class="btn btn-ghost btn-small" type="button" data-action="clear-account-search">Xóa lọc</button>' : ''}
      </form>
    </div>
    <section id="admin-account-results" aria-label="Danh sách tài khoản" aria-busy="true">
      <p class="soft-text">Đang tải danh sách tài khoản…</p>
    </section>`;

  const results = $('#admin-account-results', page);
  const params = new URLSearchParams({
    offset: list.offset,
    q: list.query,
    role_filter: list.roleFilter || '',
  });
  const isCurrent = () => sameViewer(state.user, viewer) && state.page === 'admin-users'
    && list.revision === revision && results.isConnected;

  try {
    const data = await api(`/api/admin/users?${params}`);
    if (!isCurrent()) return;
    const counts = data.counts || { super_admin: 0, admin: 0, player: 0 };
    const totalAdmins = (counts.super_admin || 0) + (counts.admin || 0);
    const totalAll = totalAdmins + (counts.player || 0);

    $('#admin-role-summary', page).innerHTML = `
      <div class="admin-stat card"><span>👑 QUẢN TRỊ VIÊN CẤP CAO</span><b>${counts.super_admin || 0}</b></div>
      <div class="admin-stat card"><span>🛡️ QUẢN TRỊ VIÊN THƯỜNG</span><b>${counts.admin || 0}</b></div>
      <div class="admin-stat card"><span>🎮 TÀI KHOẢN NGƯỜI CHƠI</span><b>${counts.player || 0}</b></div>`;

    $('#admin-role-tabs', page).innerHTML = `
      <button type="button" class="filter-chip ${list.roleFilter === 'admins' ? 'active' : ''}" data-action="filter-account-role" data-role="admins">
        🛡️ Đội ngũ Admin <span>${totalAdmins}</span>
      </button>
      <button type="button" class="filter-chip ${list.roleFilter === 'player' ? 'active' : ''}" data-action="filter-account-role" data-role="player">
        🎮 Người chơi <span>${counts.player || 0}</span>
      </button>
      <button type="button" class="filter-chip ${!list.roleFilter ? 'active' : ''}" data-action="filter-account-role" data-role="">
        👥 Tất cả <span>${totalAll}</span>
      </button>`;

    const rows = data.items.map((u) => renderAccountRow(u, Boolean(data.can_manage))).join('');
    const pageNumber = Math.floor(list.offset / ACCOUNT_PAGE_SIZE) + 1;
    const pagination = list.offset > 0 || data.has_more
      ? `<nav class="admin-account-pagination" aria-label="Phân trang">
          <button class="btn btn-secondary btn-small" data-action="accounts-previous" ${list.offset === 0 ? 'disabled' : ''}>Trang trước</button>
          <span>Trang ${pageNumber}</span>
          <button class="btn btn-secondary btn-small" data-action="accounts-next" ${data.has_more ? '' : 'disabled'}>Trang sau</button>
        </nav>`
      : '';
    results.innerHTML = rows
      ? `<div class="result-list">${rows}</div>${pagination}`
      : '<div class="empty-state"><p>Không tìm thấy tài khoản phù hợp với bộ lọc hiện tại.</p></div>';
  } catch (error) {
    if (isCurrent()) {
      results.innerHTML = `<div class="empty-state"><p>${esc(error.message)}</p><button class="btn btn-secondary" data-action="retry-page">Thử lại</button></div>`;
    }
  } finally {
    if (isCurrent()) results.removeAttribute('aria-busy');
  }
}

async function changeUserRole(button) {
  const { id, email, role } = button.dataset;
  const viewer = state.user;
  if (viewer?.role !== 'super_admin' || button.disabled) return;
  const message = role === 'admin'
    ? `Cấp quyền Quản trị viên thường cho ${email}?`
    : `Thu hồi quyền quản trị của ${email} và chuyển về Người chơi?`;
  if (!confirm(message)) return;
  button.disabled = true;
  try {
    await api(`/api/admin/users/${Number(id)}/role`, { method: 'PATCH', body: { role } });
    if (!sameViewer(state.user, viewer)) return;
    toast('Đã cập nhật vai trò tài khoản.', 'success');
    await renderAdminUsers();
  } catch (error) {
    if (sameViewer(state.user, viewer)) toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

async function deleteAdminUser(button) {
  const { id, email } = button.dataset;
  const viewer = state.user;
  if (viewer?.role !== 'super_admin' || button.disabled) return;
  if (!confirm(`Xóa tài khoản quản trị viên ${email}? Hành động này không thể hoàn tác.`)) return;
  button.disabled = true;
  try {
    await api(`/api/admin/users/${Number(id)}`, { method: 'DELETE' });
    if (!sameViewer(state.user, viewer)) return;
    toast('Đã xóa tài khoản quản trị viên.', 'success');
    await renderAdminUsers();
  } catch (error) {
    if (sameViewer(state.user, viewer)) toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('vi-VN', { dateStyle: 'medium', timeStyle: 'short' });
}

function formatDuration(seconds = 0) {
  const value = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(value / 60);
  const remainder = value % 60;
  return minutes ? `${minutes} phút ${remainder} giây` : `${remainder} giây`;
}

// ------------------------------- Delegated Event Listeners -------------------------------

document.addEventListener('click', async (event) => {
  const campaign = event.target.closest('[data-campaign-code]');
  if (campaign) {
    event.preventDefault();
    navigate('campaigns', campaign.dataset.campaignCode);
    return;
  }
  const nav = event.target.closest('[data-page]');
  if (nav) {
    if (!state.user && nav.matches('.main-nav a[href="#campaign-showcase"]')) return;
    event.preventDefault();
    navigate(nav.dataset.page);
    return;
  }
  const control = event.target.closest('[data-action]');
  if (!control) return;
  const { action, id, index, answerId } = control.dataset;

  if (action === 'toggle-password') {
    const field = document.getElementById(control.getAttribute('aria-controls'));
    if (field) setPasswordVisibility(control, field.type === 'password');
    return;
  }
  if (action === 'open-login') {
    event.preventDefault();
    showLogin();
    return;
  }
  if (action === 'back-home') {
    event.preventDefault();
    state.afterLogin = { page: 'home' };
    $('#login-form').reset();
    $('#register-form').reset();
    showApp();
    $('#guest-login-btn').focus();
    return;
  }
  if (action === 'retry-page') navigate(state.page);
  if (action === 'filter-player-campaign') {
    state.playerCampaignFilter = control.dataset.campaign || 'all';
    syncUrlHash(true);
    if (state.quizzesCache) renderPlayerCampaignBoard(state.quizzesCache);
    else renderCampaigns();
  }
  if (action === 'campaign-page') {
    const cCode = control.dataset.campaign;
    const nextPage = Number(control.dataset.pageNum || 1);
    if (cCode && nextPage >= 1 && nextPage !== (state.playerCampaignPages?.[cCode] || 1)) {
      if (!state.playerCampaignPages) state.playerCampaignPages = {};
      state.playerCampaignPages[cCode] = nextPage;
      syncUrlHash(true);
      if (state.quizzesCache) renderPlayerCampaignBoard(state.quizzesCache);
    }
  }
  if (action === 'filter-leaderboard-scope') {
    state.leaderboard.scope = control.dataset.scope || 'all';
    syncUrlHash(true);
    renderCampaignLeaderboard();
  }
  if (action === 'filter-leaderboard-metric') {
    state.leaderboard.metric = control.dataset.metric || 'avg';
    syncUrlHash(true);
    renderCampaignLeaderboard();
  }
  if (action === 'set-play-mode') {
    const nextMode = control.dataset.mode === 'full' ? 'full' : 'branching';
    if (nextMode !== state.playMode) {
      state.playMode = nextMode;
      if (state.quizzesCache) renderPlayerCampaignBoard(state.quizzesCache);
    }
  }
  if (action === 'toggle-active-game-mode') {
    if (state.game && state.game.pathOrder.length === 0 && !state.game.feedback) {
      state.game.branching = !state.game.branching;
      state.playMode = state.game.branching ? 'branching' : 'full';
      renderGame();
    }
  }
  if (action === 'start-quiz') startQuiz(Number(id));
  if (action === 'answer') chooseAnswer(Number(answerId || control.dataset.answerId));
  if (action === 'next-question') nextQuestion();
  if (action === 'leave-game') {
    if (confirm('Rời chiến dịch này? Tiến trình chưa hoàn thành sẽ không được lưu.')) navigate('campaigns');
  }
  if (action === 'view-result') viewResult(Number(id));
  if (action === 'view-feedback') viewResult(Number(id), true);
  if (action === 'toggle-mistake-review') toggleMistakeReview(control);
  if (action === 'scroll-mistakes') {
    document.getElementById('mistakes-notebook-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (action === 'filter-mistakes-status') {
    state.mistakesFilter = control.dataset.filter || 'all';
    updateMistakeSummaryUI();
    renderMistakesCollection();
  }

  if (action === 'filter-review') {
    if (!state.activeReview) return;
    state.activeReview.filter = control.dataset.filter || 'all';
    $$('[data-action="filter-review"]').forEach((btn) => btn.classList.toggle('active', btn.dataset.filter === state.activeReview.filter));
    renderReviewQuestionsList();
  }
  if (action === 'jump-review-q') {
    if (!state.activeReview) return;
    const qNum = Number(index);
    let target = document.getElementById(`review-q-${qNum}`);
    if (!target) {
      state.activeReview.filter = 'all';
      $$('[data-action="filter-review"]').forEach((btn) => btn.classList.toggle('active', btn.dataset.filter === 'all'));
      renderReviewQuestionsList();
      target = document.getElementById(`review-q-${qNum}`);
    }
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  if (action === 'filter-results') {
    state.resultsFilter = control.dataset.filter || 'all';
    $$('[data-action="filter-results"]').forEach((btn) => btn.classList.toggle('active', btn.dataset.filter === state.resultsFilter));
    renderResultsHistoryList();
  }

  // Quiz & Campaign Editor actions
  if (action === 'filter-admin-campaign') {
    state.adminCampaignFilter = control.dataset.campaign || 'all';
    syncUrlHash(true);
    renderAdminQuizzes();
  }
  if (action === 'new-admin-draft') newAdminDraft(control.dataset.campaign);
  if (action === 'edit-live-quiz') editLiveQuiz(Number(id));
  if (action === 'toggle-quiz-status') toggleQuizStatus(Number(id), control.dataset.published === 'true');
  if (action === 'duplicate-quiz') duplicateQuiz(Number(id));
  if (action === 'delete-quiz') deleteQuiz(Number(id));
  if (action === 'delete-draft') deleteAdminDraft(Number(id));

  if (action === 'switch-editor-tab') {
    syncBuilderMeta();
    state.builder.editorTab = control.dataset.tab || 'cards';
    renderQuizEditor();
  }
  if (action === 'add-question-slots') {
    syncBuilderMeta();
    const addCount = Math.max(1, Number(control.dataset.count || 1));
    const remaining = Math.max(0, 50 - state.builder.questions.length);
    if (!remaining) {
      toast('Mỗi bộ đề hỗ trợ tối đa 50 câu hỏi.', 'error');
      return;
    }
    const actual = Math.min(addCount, remaining);
    const firstNewIdx = state.builder.questions.length;
    for (let k = 0; k < actual; k += 1) {
      state.builder.questions.push(blankQuestion());
    }
    state.builder.editorTab = 'cards';
    renderQuizEditor();
    document.getElementById(`builder-q-card-${firstNewIdx}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast(`Đã mở thêm ${actual} khung câu hỏi mới.`, 'success');
  }
  if (action === 'clone-question') {
    syncBuilderMeta();
    if (state.builder.questions.length >= 50) {
      toast('Mỗi bộ đề hỗ trợ tối đa 50 câu hỏi.', 'error');
      return;
    }
    const srcIdx = Number(index);
    const src = state.builder.questions[srcIdx];
    if (src) {
      const cloned = {
        question: src.question,
        context: src.context,
        choices: [...(src.choices || ['', '', '', ''])],
        correct_index: Number(src.correct_index ?? 0),
        explanation: src.explanation,
        difficulty: src.difficulty || 'Cơ bản',
      };
      state.builder.questions.splice(srcIdx + 1, 0, cloned);
      renderQuizEditor();
      document.getElementById(`builder-q-card-${srcIdx + 1}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast(`Đã nhân bản Câu ${srcIdx + 1}.`, 'success');
    }
  }
  if (action === 'prune-empty-questions') {
    syncBuilderMeta();
    const before = state.builder.questions.length;
    const kept = state.builder.questions.filter((q) => !isQuestionBlank(q));
    state.builder.questions = kept.length ? kept : [blankQuestion()];
    renderQuizEditor();
    const removed = before - kept.length;
    toast(removed > 0 ? `Đã dọn ${removed} khung câu trống.` : 'Không có khung câu trống nào cần xóa.', 'success');
  }
  if (action === 'jump-builder-q') {
    const targetIdx = Number(index);
    if (state.builder.editorTab !== 'cards') {
      syncBuilderMeta();
      state.builder.editorTab = 'cards';
      renderQuizEditor();
    }
    document.getElementById(`builder-q-card-${targetIdx}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  if (action === 'fill-bulk-sample') {
    syncBuilderMeta();
    state.builder.bulkText = SAMPLE_BULK_TEXT;
    renderQuizEditor();
    toast('Đã chèn mẫu 2 câu hỏi chuẩn. Bạn có thể sửa hoặc bấm Nối thêm ngay!', 'success');
  }
  if (action === 'apply-bulk-import') {
    syncBuilderMeta();
    const { valid, errors } = parseBulkQuestions(state.builder.bulkText);
    if (!valid.length) {
      toast(errors[0] || 'Chưa nhận diện được câu hỏi hợp lệ nào.', 'error');
      return;
    }
    const mode = control.dataset.mode || 'append';
    const existingFilled = mode === 'replace' ? [] : state.builder.questions.filter((q) => !isQuestionBlank(q));
    const merged = [...existingFilled, ...valid].slice(0, 50);
    state.builder.questions = merged;
    state.builder.bulkText = '';
    state.builder.editorTab = 'cards';
    renderQuizEditor();
    toast(`Đã nạp thành công ${valid.length} câu hỏi vào bộ đề (tổng ${merged.length} câu)!`, 'success');
  }
  if (action === 'move-question') {
    syncBuilderMeta();
    const from = Number(index);
    const to = from + Number(control.dataset.dir || 0);
    if (to >= 0 && to < state.builder.questions.length) {
      const [moved] = state.builder.questions.splice(from, 1);
      state.builder.questions.splice(to, 0, moved);
      renderQuizEditor();
      document.getElementById(`builder-q-card-${to}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
  if (action === 'remove-question') {
    syncBuilderMeta();
    if (state.builder.questions.length <= 1) {
      state.builder.questions = [blankQuestion()];
    } else {
      state.builder.questions.splice(Number(index), 1);
    }
    renderQuizEditor();
  }
  if (action === 'save-draft' || action === 'save-and-submit-draft') {
    try { await saveDraft(action === 'save-and-submit-draft'); } catch (error) { toast(error.message, 'error'); }
  }
  if (action === 'save-live-quiz') { try { await saveLiveQuiz(false); } catch (error) { toast(error.message, 'error'); } }
  if (action === 'save-and-publish-quiz') { try { await saveLiveQuiz(true); } catch (error) { toast(error.message, 'error'); } }
  if (action === 'load-draft') loadDraft(Number(id));
  if (action === 'submit-draft') await submitDraftForReview(control);
  if (action === 'publish-admin-draft') publishAdminDraft(Number(id));
  if (action === 'approve-submission') await approveSubmission(control);
  if (action === 'reject-submission') await rejectSubmission(control);

  // Admin Management actions
  if (action === 'toggle-create-admin') {
    state.accountList.showCreateForm = !state.accountList.showCreateForm;
    renderAdminUsers();
  }
  if (action === 'filter-account-role') {
    state.accountList.roleFilter = control.dataset.role ?? '';
    state.accountList.offset = 0;
    state.accountList.editingUserId = null;
    renderAdminUsers();
  }
  if (action === 'clear-account-search') {
    state.accountList.query = '';
    state.accountList.offset = 0;
    renderAdminUsers();
  }
  if (action === 'toggle-edit-admin') {
    const uid = Number(id);
    state.accountList.editingUserId = state.accountList.editingUserId === uid ? null : uid;
    renderAdminUsers();
  }
  if (action === 'change-user-role') changeUserRole(control);
  if (action === 'delete-admin-user') deleteAdminUser(control);
  if (action === 'accounts-previous' || action === 'accounts-next') {
    const step = action === 'accounts-next' ? ACCOUNT_PAGE_SIZE : -ACCOUNT_PAGE_SIZE;
    state.accountList.offset = Math.max(0, state.accountList.offset + step);
    renderAdminUsers();
  }
  if (action === 'feedback-page') {
    const nextPage = Math.max(1, Number(control.dataset.pageNum) || 1);
    if (nextPage !== state.feedbackInbox.page) {
      state.feedbackInbox.page = nextPage;
      syncUrlHash(true);
      renderAdminFeedback();
      $('#admin-feedback-toolbar')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
  if (action === 'feedback-pagesize') {
    const size = Number(control.dataset.size);
    if (FEEDBACK_PAGE_SIZES.includes(size) && size !== state.feedbackInbox.pageSize) {
      state.feedbackInbox.pageSize = size;
      state.feedbackInbox.page = 1;
      syncUrlHash(true);
      renderAdminFeedback();
    }
  }
});

function syncQuestionFieldEvent(target) {
  if (target.dataset.qIndex === undefined) return false;
  const qIdx = Number(target.dataset.qIndex);
  const q = state.builder.questions[qIdx];
  if (!q) return false;
  const field = target.dataset.qField;
  if (field === 'question') q.question = target.value;
  else if (field === 'context') q.context = target.value;
  else if (field === 'explanation') q.explanation = target.value;
  else if (field === 'difficulty') q.difficulty = target.value;
  else if (field === 'correct_index') q.correct_index = Number(target.value);
  else if (field === 'choice') {
    const cIdx = Number(target.dataset.choiceIndex);
    if (!Array.isArray(q.choices)) q.choices = ['', '', '', ''];
    q.choices[cIdx] = target.value;
  } else if (field === 'consequence' || field === 'risk_points') {
    const cIdx = Number(target.dataset.choiceIndex);
    q.choice_effects ??= Array.from({ length: 4 }, () => ({}));
    q.choice_effects[cIdx][field] = field === 'risk_points' && target.value === '' ? null : target.value;
  }
  refreshQuestionCardIndicators(qIdx);
  return true;
}

document.addEventListener('input', (event) => {
  const target = event.target;
  if (syncQuestionFieldEvent(target)) return;
  if (target.id === 'bulk-import-textarea') {
    state.builder.bulkText = target.value;
    const summaryBox = $('#bulk-preview-summary');
    if (summaryBox) {
      if (!target.value.trim()) {
        summaryBox.innerHTML = '<span class="soft-text">Dán nội dung vào ô trên để hệ thống tự động đếm và kiểm tra số câu hỏi hợp lệ.</span>';
      } else {
        const preview = parseBulkQuestions(target.value);
        summaryBox.innerHTML = `
          <div class="bulk-preview-counts">
            <span class="good-text">✓ Nhận diện hợp lệ: <b>${preview.valid.length} câu hỏi</b></span>
            ${preview.errors.length ? `<span class="bad-text">⚠️ Cần kiểm tra: <b>${preview.errors.length} mục</b></span>` : ''}
          </div>
          ${preview.errors.length ? `<ul class="bulk-error-list">${preview.errors.slice(0, 5).map((err) => `<li>${esc(err)}</li>`).join('')}</ul>` : ''}`;
      }
    }
  }
});

document.addEventListener('change', async (event) => {
  const target = event.target;
  if (syncQuestionFieldEvent(target)) return;
  if (target.id === 'bulk-file-input' && target.files?.[0]) {
    try {
      const fileText = await target.files[0].text();
      state.builder.bulkText = fileText;
      renderQuizEditor();
      const check = parseBulkQuestions(fileText);
      toast(`Đã đọc tệp: phát hiện ${check.valid.length} câu hỏi hợp lệ.`, check.valid.length ? 'success' : 'error');
    } catch {
      toast('Không đọc được tệp đã chọn.', 'error');
    }
    return;
  }
  if (target.id === 'mistakes-campaign-select') {
    state.mistakesCampaignFilter = target.value || 'all';
    renderMistakesCollection();
  }
  if (target.id === 'admin-feedback-difficulty') {
    state.feedbackInbox.difficulty = target.value;
    state.feedbackInbox.page = 1;
    syncUrlHash(true);
    renderAdminFeedback();
  }
  if (target.id === 'builder-campaign') {
    const prevTopic = campaignByCode(state.builder.campaignCode).topic;
    state.builder.campaignCode = target.value;
    const catInput = $('#builder-category');
    if (catInput && (!catInput.value.trim() || catInput.value.trim() === prevTopic)) {
      catInput.value = campaignByCode(target.value).topic;
      state.builder.category = catInput.value;
    }
  }
});

document.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  if (form.id === 'quiz-feedback-form') {
    await submitQuizFeedback(form);
    return;
  }
  if (form.id === 'login-form' || form.id === 'register-form') {
    const formData = new FormData(form);
    const register = form.id === 'register-form';
    const body = Object.fromEntries(formData.entries());
    const attempt = ++state.authAttempt;
    try {
      const response = await api(register ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body, auth: false });
      if (attempt !== state.authAttempt) return;
      if (register) {
        const registeredEmail = String(body.email || '').trim().toLowerCase();
        form.reset();
        setAuthMode('login');
        const loginEmail = $('#login-form input[name="email"]');
        const loginPassword = $('#login-form input[name="password"]');
        if (loginEmail) loginEmail.value = registeredEmail;
        if (loginPassword) {
          loginPassword.value = '';
          loginPassword.focus();
        }
        toast('Đăng ký tài khoản thành công! Vui lòng đăng nhập để tiếp tục.', 'success');
        return;
      }
      state.token = response.access_token;
      saveSessionCache(state.token, response.user);
      form.reset();
      enterAuthenticatedApp(response.user);
      toast('Đăng nhập thành công. Chào mừng quay lại!', 'success');
    } catch (error) {
      if (attempt === state.authAttempt) toast(error.message, 'error');
    }
    return;
  }
  if (form.id === 'admin-account-search') {
    state.accountList.query = $('#admin-account-query', form).value.trim();
    state.accountList.offset = 0;
    renderAdminUsers();
    return;
  }
  if (form.id === 'admin-create-user-form') {
    const body = Object.fromEntries(new FormData(form).entries());
    try {
      await api('/api/admin/users', { method: 'POST', body });
      toast('Đã tạo tài khoản Quản trị viên mới!', 'success');
      state.accountList.showCreateForm = false;
      state.accountList.roleFilter = 'admins';
      state.accountList.offset = 0;
      await renderAdminUsers();
    } catch (error) {
      toast(error.message, 'error');
    }
    return;
  }
  if (form.dataset.form === 'update-admin-user') {
    const userId = Number(form.dataset.userId);
    const raw = Object.fromEntries(new FormData(form).entries());
    const body = { display_name: raw.display_name };
    if (raw.password && raw.password.trim()) body.password = raw.password;
    if (raw.role) body.role = raw.role;
    try {
      const updated = await api(`/api/admin/users/${userId}`, { method: 'PATCH', body });
      if (userId === state.user?.id) {
        state.user = { ...state.user, display_name: updated.display_name, role: updated.role };
        saveSessionCache(state.token, state.user);
        syncTopbarAuthUI();
      }
      state.accountList.editingUserId = null;
      toast('Đã cập nhật tài khoản quản trị viên.', 'success');
      await renderAdminUsers();
    } catch (error) {
      toast(error.message, 'error');
    }
    return;
  }
});

$$('.auth-tab').forEach((tab) => tab.addEventListener('click', () => setAuthMode(tab.dataset.authMode)));
$('#logout-btn').addEventListener('click', () => { if (confirm('Bạn muốn đăng xuất?')) clearSession(); });

window.addEventListener('popstate', () => {
  if (!$('#auth-view').classList.contains('hidden')) return;
  restoreRouteFromUrl(true);
});

(async function boot() {
  $$('#auth-view [disabled]').forEach((control) => { control.disabled = false; });
  $('#auth-script-required')?.classList.add('hidden');

  const previousToken = state.token;
  const hadHydratedUser = Boolean(state.user);
  const initialRoute = parseLocationRoute();

  if (initialRoute.openAuth) {
    window.history.replaceState(window.history.state, '', '#home');
    if (!previousToken) {
      showLogin();
      return;
    }
  }

  state.authAttempt += 1;
  maskAuthPasswords();
  $('#auth-view').classList.add('hidden');
  $('#app-view').classList.remove('hidden');
  syncTopbarAuthUI();
  await restoreRouteFromUrl(true);

  if (!previousToken) return;
  try {
    const freshUser = await api('/api/auth/me');
    if (state.token !== previousToken) return;
    const prevName = state.user?.display_name;
    if (state.user && state.user.id === freshUser.id) {
      Object.assign(state.user, freshUser);
    } else {
      state.user = freshUser;
    }
    state.authVerifying = false;
    if (!hadHydratedUser || state.afterLogin.page !== 'home') {
      enterAuthenticatedApp(freshUser);
    } else {
      saveSessionCache(state.token, freshUser);
      syncTopbarAuthUI();
      if (hasSeniorAdminAccess()) refreshAdminBadge();
      if (state.page === 'home' && (prevName !== freshUser.display_name || hasAdminAccess())) renderHome();
    }
  } catch (error) {
    if (state.token !== previousToken) return;
    state.authVerifying = false;
    if (error?.status === 401 || !hadHydratedUser) {
      clearSession();
    } else {
      syncTopbarAuthUI();
    }
  }
})();
