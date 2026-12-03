const scenarioUI = (() => {
  const tabs = {
    play: 'Chơi mô phỏng',
    progress: 'Tiến bộ',
    mistakes: 'Sổ lỗi đã học',
    leaderboard: 'Bảng xếp hạng',
  };
  const dimensionLabels = {
    confidentiality: 'Bảo mật',
    integrity: 'Toàn vẹn',
    availability: 'Sẵn sàng',
    hygiene: 'Thói quen an toàn',
  };
  const endpoints = {
    progress: '/api/scenarios/progress',
    mistakes: '/api/scenarios/mistakes',
    leaderboard: '/api/scenarios/leaderboard',
  };
  let tab = 'play';
  let revision = 0;
  let pendingRuns = [];
  let lastSaved = null;

  function reset() {
    revision += 1;
    tab = 'play';
    pendingRuns = [];
    lastSaved = null;
  }

  function render() {
    revision += 1;
    tab = 'play';
    const page = $('#page-content');
    page.innerHTML = `<div class="scenario-page">
      <header class="scenario-banner">
        <h1>Mô phỏng an toàn thông tin</h1>
        <p>Chọn cách xử lý, xem hậu quả và tiếp tục theo nhánh do quyết định của bạn tạo ra.</p>
      </header>
      <nav class="scenario-tabs" aria-label="Điều hướng mô phỏng">
        ${Object.entries(tabs).map(([key, label]) => `<button type="button" data-scenario-tab="${key}" aria-current="${key === tab ? 'page' : 'false'}">${label}</button>`).join('')}
      </nav>
      <section id="scenario-play-panel" aria-label="Chơi mô phỏng">
        <div id="scenario-catalog" aria-live="polite"><p class="soft-text">Đang tải danh sách mô phỏng…</p></div>
        <div id="scenario-stage" hidden></div>
      </section>
      <section id="scenario-data-panel" aria-live="polite" hidden></section>
    </div>`;
    loadCatalog();
  }

  async function loadCatalog() {
    const catalog = $('#scenario-catalog');
    if (!catalog) return;
    try {
      const scenarios = await api('/api/scenarios');
      if (!catalog.isConnected) return;
      catalog.innerHTML = `<div class="scenario-catalog-grid">${scenarios.map((scenario) => `
        <article class="scenario-catalog-card card">
          <span class="scenario-topic">${esc(scenario.theme)}</span>
          <h2>${esc(scenario.title)}</h2>
          <p>${esc(scenario.intro)}</p>
          <button type="button" class="btn btn-secondary btn-small" data-scenario-start="${esc(scenario.code)}">Bắt đầu mô phỏng →</button>
        </article>`).join('')}</div>`;
    } catch (error) {
      if (catalog.isConnected) showError(catalog, error, 'catalog');
    }
  }

  function openPlayer(code, title) {
    const stage = $('#scenario-stage');
    stage.hidden = false;
    stage.innerHTML = `<div class="scenario-stage-head">
        <h2>${esc(title)}</h2>
        <button type="button" class="btn btn-secondary btn-small" data-scenario-close>Về danh sách</button>
      </div>
      <iframe id="scenario-frame" src="/static/scenario-wasm/index.html?scenario=${encodeURIComponent(code)}" title="Trò chơi Pygame"></iframe>
      <div id="scenario-save-status" class="scenario-save-status" aria-live="polite"></div>`;
    $('#scenario-catalog').hidden = true;
    renderSaveStatus();
    stage.scrollIntoView({ block: 'start' });
  }

  function renderSaveStatus(message = '') {
    const status = $('#scenario-save-status');
    if (!status) return;
    status.replaceChildren();
    if (message) {
      const text = document.createElement('p');
      text.textContent = message;
      status.append(text);
    } else if (lastSaved) {
      status.innerHTML = `<p>Đã lưu ${esc(lastSaved.scenario_title)} · <strong>${Number(lastSaved.score)}/100 điểm</strong> · ${Number(lastSaved.risk)} điểm rủi ro.</p>
        <button type="button" class="btn btn-secondary btn-small" data-scenario-tab="progress">Xem tiến bộ</button>`;
    } else {
      status.innerHTML = '<p>Kết quả được lưu vào tài khoản khi bạn hoàn thành một nhánh.</p>';
    }
    if (pendingRuns.length && !pendingRuns[0].saving) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn btn-secondary btn-small';
      retry.dataset.scenarioSaveAgain = '';
      retry.textContent = 'Gửi lại kết quả';
      status.append(retry);
    }
  }

  async function saveRun() {
    const run = pendingRuns[0];
    if (!run || run.saving || state.user?.id !== run.ownerId) return;
    run.saving = true;
    renderSaveStatus('Đang lưu kết quả…');
    try {
      const result = await api('/api/scenarios/runs', { method: 'POST', body: run.payload });
      if (pendingRuns[0] !== run || state.user?.id !== run.ownerId) return;
      pendingRuns.shift();
      lastSaved = result;
      renderSaveStatus();
      if (state.page === 'scenarios' && tab !== 'play') loadTab();
      if (pendingRuns.length) saveRun();
    } catch (error) {
      if (pendingRuns[0] === run && state.user?.id === run.ownerId) {
        run.saving = false;
        renderSaveStatus(error.message);
      }
    }
  }

  function showError(panel, error, section) {
    panel.innerHTML = `<div class="empty-state"><p>${esc(error.message)}</p><button type="button" class="btn btn-secondary btn-small" data-scenario-retry="${section}">Thử lại</button></div>`;
  }

  function selectTab(next) {
    if (!Object.hasOwn(tabs, next)) return;
    tab = next;
    $$('[data-scenario-tab]', $('.scenario-tabs')).forEach((button) => {
      button.setAttribute('aria-current', button.dataset.scenarioTab === tab ? 'page' : 'false');
    });
    $('#scenario-play-panel').hidden = tab !== 'play';
    $('#scenario-data-panel').hidden = tab === 'play';
    if (tab !== 'play') loadTab();
    else revision += 1;
  }

  async function loadTab() {
    const selected = tab;
    const request = ++revision;
    const panel = $('#scenario-data-panel');
    const current = () => panel.isConnected && revision === request && tab === selected;
    panel.innerHTML = '<p class="soft-text">Đang tải dữ liệu…</p>';
    try {
      const data = await api(endpoints[selected]);
      if (!current()) return;
      if (selected === 'progress') panel.innerHTML = progressMarkup(data);
      if (selected === 'mistakes') panel.innerHTML = mistakeMarkup(data);
      if (selected === 'leaderboard') panel.innerHTML = leaderboardMarkup(data);
    } catch (error) {
      if (current()) showError(panel, error, selected);
    }
  }

  function progressMarkup(data) {
    if (!data.played) return `<div class="empty-state"><h2>Chưa có lượt mô phỏng</h2><p>Hoàn thành một nhánh để theo dõi tiến bộ.</p><button type="button" class="btn btn-primary btn-small" data-scenario-tab="play">Chọn chiến dịch</button></div>`;
    const latest = data.recent[0];
    return `<div class="scenario-summary">
        ${[['Lượt đã chơi', data.played], ['Điểm trung bình', data.avg_score], ['Điểm tốt nhất', data.best_score], ['Tình huống cần ôn', data.mistake_count]].map(([label, value]) =>
          `<div class="card scenario-stat"><span>${label}</span><strong>${Number(value)}</strong></div>`).join('')}
      </div>
      <div class="scenario-progress-grid">
        <section class="card scenario-block">
          <h2>CIA và thói quen an toàn</h2>
          <p class="soft-text">Lượt gần nhất · ${esc(latest.scenario_title)}</p>
          ${Object.entries(dimensionLabels).map(([key, label]) => {
            const value = Number(latest.dimensions[key]);
            return `<div class="scenario-meter-row"><label for="scenario-meter-${key}">${label}</label><meter id="scenario-meter-${key}" min="0" max="100" value="${value}"></meter><strong>${value}/100</strong></div>`;
          }).join('')}
        </section>
        <section class="card scenario-block">
          <h2>Từng chiến dịch</h2>
          ${data.scenarios.map((item) => `<div class="scenario-line"><span>${esc(item.title)}</span><strong>${item.played ? `${Number(item.played)} lượt · ${Number(item.best_score)}/100` : 'Chưa chơi'}</strong></div>`).join('')}
        </section>
      </div>
      <section class="card scenario-block">
        <h2>Lịch sử gần đây</h2>
        ${data.recent.map((run) => `<div class="scenario-line"><div><strong>${esc(run.scenario_title)}</strong><small>${formatDate(run.created_at)}</small></div><span>${Number(run.score)}/100 · ${Number(run.risk)} rủi ro</span></div>`).join('')}
      </section>`;
  }

  function mistakeMarkup(items) {
    if (!items.length) return '<div class="empty-state"><h2>Chưa có mục cần ôn</h2><p>Những lựa chọn có rủi ro sẽ xuất hiện ở đây sau khi bạn hoàn thành mô phỏng.</p></div>';
    return `<div class="scenario-notebook">${items.map((item) => `
      <article class="card scenario-block">
        <div class="scenario-mistake-head">
          <div><span class="scenario-topic">${esc(item.scenario_title)}</span><h2>${esc(item.node_title)}</h2></div>
          <span class="scenario-risk">${Number(item.risk)} điểm rủi ro · ${Number(item.count)} lần</span>
        </div>
        <p><strong>Đã chọn</strong> ${esc(item.choice_label)}</p>
        <p>${esc(item.outcome)}</p>
        <p class="scenario-lesson"><strong>Cách xử lý an toàn</strong> ${esc(item.lesson)}</p>
        <button type="button" class="btn btn-secondary btn-small" data-scenario-review="${esc(item.node_id)}" data-code="${esc(item.scenario_code)}" data-reviewed="${item.reviewed}">${item.reviewed ? 'Đã ôn · Đánh dấu cần ôn' : 'Đánh dấu đã ôn'}</button>
      </article>`).join('')}</div>`;
  }

  function leaderboardMarkup(items) {
    if (!items.length) return '<div class="empty-state"><h2>Chưa có kết quả xếp hạng</h2><p>Kết quả đầu tiên sẽ xuất hiện sau khi có lượt mô phỏng hoàn thành.</p></div>';
    return `<section class="card scenario-block">
      <h2>Bảng xếp hạng mô phỏng</h2>
      <p class="soft-text">Cộng điểm cao nhất của từng chiến dịch, tối đa 500 điểm.</p>
      <ol class="scenario-ranking">${items.map((item) => `<li>
        <span class="scenario-rank" aria-label="Hạng ${Number(item.rank)}">${Number(item.rank)}</span>
        <div><strong>${esc(item.display_name)}</strong><small>${Number(item.played)} chiến dịch</small></div>
        <strong>${Number(item.score)} điểm</strong>
      </li>`).join('')}</ol>
    </section>`;
  }

  async function reviewMistake(button) {
    const { code, scenarioReview: node, reviewed } = button.dataset;
    button.disabled = true;
    try {
      await api(`/api/scenarios/mistakes/${encodeURIComponent(code)}/${encodeURIComponent(node)}`, {
        method: 'PUT', body: { reviewed: reviewed !== 'true' },
      });
      if (button.isConnected && tab === 'mistakes') loadTab();
    } catch (error) {
      if (button.isConnected) toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  document.addEventListener('click', (event) => {
    const button = event.target.closest('.scenario-page button');
    if (!button || state.page !== 'scenarios') return;
    const { scenarioTab, scenarioStart, scenarioClose, scenarioReview, scenarioRetry, scenarioSaveAgain } = button.dataset;
    if (scenarioTab) selectTab(scenarioTab);
    if (scenarioStart) openPlayer(scenarioStart, $('h2', button.closest('article')).textContent);
    if (scenarioClose !== undefined) {
      $('#scenario-stage').hidden = true;
      $('#scenario-stage').replaceChildren();
      $('#scenario-catalog').hidden = false;
    }
    if (scenarioReview) reviewMistake(button);
    if (scenarioRetry === 'catalog') loadCatalog();
    else if (scenarioRetry) loadTab();
    if (scenarioSaveAgain !== undefined) saveRun();
  });

  window.addEventListener('message', (event) => {
    const frame = $('#scenario-frame');
    if (!state.user || event.origin !== window.location.origin || !frame || event.source !== frame.contentWindow) return;
    let message = event.data;
    if (typeof message === 'string') {
      try { message = JSON.parse(message); } catch { return; }
    }
    if (message?.type !== 'cybersafe-scenario-completed') return;
    const { scenario_code, choices, client_key } = message;
    if (typeof scenario_code !== 'string' || typeof client_key !== 'string'
      || !Array.isArray(choices) || !choices.every((choice) => typeof choice === 'string')) return;
    if (pendingRuns.some((run) => run.payload.client_key === client_key)) return;
    pendingRuns.push({ ownerId: state.user.id, payload: { scenario_code, choices, client_key } });
    saveRun();
  });

  return { render, reset };
})();
