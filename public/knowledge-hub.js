// Frontend integration module for KnowFlow:
// - Cross-material FTS5 + concept-alias global search (Ctrl+K) with chapter disambiguation
// - Learner State mastery dashboard, memory override, and concept alias management
// - FSRS spaced-repetition review queue with inline answer / rating submission
// - Deterministic time-budgeted adaptive study recommender (10 / 20 / 30 min)
// - Multi-profile switcher synchronized with `knowflow-learner` (档案 A / 档案 B)

const LEARNER_KEY = 'knowflow-learner';

const esc = s => String(s ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

const STATUS_META = {
  mastered: { label: '已掌握', cls: 'st-mastered' },
  learning: { label: '巩固中', cls: 'st-learning' },
  needs_review: { label: '需复习', cls: 'st-review' },
  skipped: { label: '已跳过', cls: 'st-skipped' },
  unknown: { label: '未评估', cls: 'st-unknown' }
};

const CATEGORY_META = {
  prerequisite_remediation: { label: '补前置', cls: 'cat-prereq' },
  misconception_remediation: { label: '错因回看', cls: 'cat-mis' },
  spaced_review: { label: '到期复习', cls: 'cat-review' },
  advancement: { label: '进阶迁移', cls: 'cat-adv' },
  verify_skipped: { label: '跳过核验', cls: 'cat-skip' },
  consolidate: { label: '巩固加深', cls: 'cat-cons' },
  new_learning: { label: '首次学习', cls: 'cat-new' },
  direct_match: { label: '原文匹配', cls: 'cat-match' }
};

export function getActiveLearnerId() {
  try {
    return localStorage.getItem(LEARNER_KEY) || 'me';
  } catch {
    return 'me';
  }
}

export function setActiveLearnerId(id) {
  const next = id === 'peer' ? 'peer' : 'me';
  try {
    localStorage.setItem(LEARNER_KEY, next);
    window.dispatchEvent(new StorageEvent('storage', { key: LEARNER_KEY, newValue: next }));
  } catch {}
  return next;
}

export function learnerLabel(id = getActiveLearnerId()) {
  return id === 'peer' ? '档案 B' : '档案 A';
}

function fmtLocator(loc = {}) {
  if (loc.label) return loc.label;
  if (loc.page) return `第 ${loc.page} 页`;
  if (Number.isFinite(loc.start) && Number.isFinite(loc.end)) {
    const c = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    return `${c(loc.start)}–${c(loc.end)}`;
  }
  if (Number.isFinite(loc.time)) {
    const c = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    return c(loc.time);
  }
  if (loc.section) return loc.section;
  return '原出处';
}

function fmtNextReview(ts) {
  if (!ts) return '尚未安排';
  const diffHours = (ts - Date.now()) / 3_600_000;
  if (diffHours <= 0) return '已到期';
  if (diffHours < 1) return `${Math.max(1, Math.round(diffHours * 60))} 分钟后`;
  if (diffHours < 24) return `${Math.round(diffHours)} 小时后`;
  const days = Math.round(diffHours / 24 * 10) / 10;
  return `${days} 天后 (${new Date(ts).toLocaleDateString('zh-CN')})`;
}

export function createKnowledgeHub({ request, post, openAnchor, status, onRefresh }) {
  let stateData = null;
  let queueData = null;
  let conceptsData = null;
  let adaptivePlan = null;
  let adaptiveBudget = 20;
  let lastSearch = { query: '', series: '', data: null };
  let activeSubTab = 'queue'; // 'queue' | 'mastery' | 'concepts'

  async function refreshLearnerData() {
    const learnerId = getActiveLearnerId();
    const [st, q, c] = await Promise.all([
      request(`/api/learner/state?learnerId=${encodeURIComponent(learnerId)}`).catch(() => null),
      request(`/api/learner/review-queue?learnerId=${encodeURIComponent(learnerId)}&includeUpcoming=1&limit=30`).catch(() => null),
      request('/api/concepts?limit=60').catch(() => null)
    ]);
    stateData = st;
    queueData = q;
    conceptsData = c;
    return { stateData, queueData, conceptsData };
  }

  function getDueCount() {
    return queueData?.totalDue ?? 0;
  }

  function getAdaptivePlan() {
    return adaptivePlan;
  }

  function renderProfileSwitch() {
    const cur = getActiveLearnerId();
    return `<div class="kf-profile" role="group" aria-label="学习档案切换">
      <button type="button" data-kf="profile:me" class="kf-pill ${cur === 'me' ? 'on' : ''}">档案 A</button>
      <button type="button" data-kf="profile:peer" class="kf-pill ${cur === 'peer' ? 'on' : ''}">档案 B</button>
    </div>`;
  }

  function renderHomeSummaryCard() {
    const summary = stateData?.summary ?? { totalTracked: 0, mastered: 0, needsReview: 0, dueCount: 0, averageMastery: 0 };
    const due = queueData?.totalDue ?? 0;
    return `<section class="panel kf-summary-card">
      <div class="flex spread wrap">
        <h3>智能记忆 · ${esc(learnerLabel())}</h3>
        ${renderProfileSwitch()}
      </div>
      <div class="kf-kpis">
        <div><b>${due}</b><span>待复习卡</span></div>
        <div><b>${summary.mastered}</b><span>已掌握概念</span></div>
        <div><b>${summary.needsReview}</b><span>待巩固薄弱</span></div>
        <div><b>${summary.averageMastery}%</b><span>平均掌握度</span></div>
      </div>
      <div class="flex wrap kf-actions">
        <button type="button" data-a="go:memory" class="primary">${due ? `开始 FSRS 复习 (${due})` : '查看掌握图谱'}</button>
        <button type="button" data-kf="open-search" class="outline">全局检索 Ctrl K</button>
      </div>
    </section>`;
  }

  function renderAdaptiveWidget(goal, selectedIds) {
    const budgets = [10, 20, 30];
    const planHtml = adaptivePlan ? renderAdaptiveResult(adaptivePlan) : '';
    return `<div class="kf-adaptive-bar">
      <div class="flex spread wrap">
        <span class="kf-muted">⚡ 离线智能速排（${esc(learnerLabel())} · 按掌握度与遗忘曲线）</span>
        <div class="kf-budgets">
          ${budgets.map(m => `<button type="button" data-kf="budget:${m}" class="kf-chip ${adaptiveBudget === m ? 'on' : ''}">${m} 分钟</button>`).join('')}
        </div>
      </div>
      <div class="flex wrap" style="margin-top:8px">
        <button type="button" data-kf="quick-plan" class="outline" ${!selectedIds?.size && !goal?.trim() ? '' : ''}>立即生成 ${adaptiveBudget} 分钟碎片路径（无需模型）</button>
      </div>
      ${planHtml}
    </div>`;
  }

  function renderAdaptiveResult(plan) {
    const warnings = (plan.warnings ?? []).map(w => `<p class="kf-warn">💡 ${esc(w)}</p>`).join('');
    const skipped = (plan.skippedMastered ?? []).length
      ? `<p class="kf-good">✅ 已自动跳过已掌握概念：${plan.skippedMastered.map(s => `${esc(s.conceptName)} (${s.masteryScore}%)`).join('、')}</p>`
      : '';
    const disamb = plan.disambiguation
      ? `<div class="kf-disamb"><strong>检测到跨教材章号歧义</strong><p>${esc(plan.disambiguation.reason)}</p></div>`
      : '';
    const steps = (plan.steps ?? []).length
      ? plan.steps.map(s => {
          const cat = CATEGORY_META[s.category] ?? { label: s.category, cls: 'cat-new' };
          return `<div class="kf-step">
            <div class="flex spread wrap">
              <div class="flex wrap">
                <span class="kf-badge ${cat.cls}">${esc(cat.label)}</span>
                <strong>${esc(s.conceptName || s.headingPath || s.materialName)}</strong>
              </div>
              <small class="kf-muted">约 ${s.estimatedMinutes} 分钟</small>
            </div>
            <p class="kf-reason">${esc(s.reason)}</p>
            <div class="flex spread wrap">
              <small class="kf-muted">${esc(s.materialName)} · ${esc(fmtLocator(s.locator))}</small>
              <button type="button" class="cite" data-kf="jump-adaptive:${s.step - 1}">直达原出处 →</button>
            </div>
          </div>`;
        }).join('')
      : '<p class="blank">当前资料库中暂未匹配到可排程的片段，请先导入资料或换个目标关键词。</p>';
    return `<div class="kf-adaptive-result">
      <div class="flex spread wrap"><strong>推荐路径 · 共 ${plan.steps.length} 步（约 ${plan.estimatedMinutes} / ${plan.budgetMinutes} 分钟）</strong>
      <button type="button" class="quiet" data-kf="clear-adaptive">收起</button></div>
      ${disamb}${skipped}${warnings}${steps}
    </div>`;
  }

  function renderMemoryPage() {
    const summary = stateData?.summary ?? { totalTracked: 0, mastered: 0, learning: 0, needsReview: 0, skipped: 0, dueCount: 0, averageMastery: 0 };
    const dueCount = queueData?.totalDue ?? 0;
    const totalCards = queueData?.items?.length ?? 0;
    const conceptTotal = conceptsData?.concepts?.length ?? 0;

    return `<section class="panel kf-mem-header">
      <div class="flex spread wrap">
        <div>
          <h3>学习者知识状态 & FSRS 遗忘曲线闭环</h3>
          <p class="kf-muted">当前查看：<strong>${esc(learnerLabel())}</strong> · 看过≠掌握，仅作答证据更新掌握度并触发间隔复习</p>
        </div>
        ${renderProfileSwitch()}
      </div>
      <div class="kf-kpis kf-kpis-wide">
        <div><b>${dueCount}</b><span>当前到期复习</span></div>
        <div><b>${summary.mastered}</b><span>已掌握</span></div>
        <div><b>${summary.learning}</b><span>巩固中</span></div>
        <div><b>${summary.needsReview}</b><span>暴露误解/需复习</span></div>
        <div><b>${summary.skipped}</b><span>跳过未验证</span></div>
        <div><b>${summary.averageMastery}%</b><span>平均掌握度</span></div>
      </div>
      <div class="tabs kf-subtabs">
        <button type="button" data-kf="subtab:queue" class="${activeSubTab === 'queue' ? 'on' : ''}">FSRS 复习队列 (${dueCount}/${totalCards})</button>
        <button type="button" data-kf="subtab:mastery" class="${activeSubTab === 'mastery' ? 'on' : ''}">概念掌握与记忆纠偏 (${summary.totalTracked})</button>
        <button type="button" data-kf="subtab:concepts" class="${activeSubTab === 'concepts' ? 'on' : ''}">跨资料概念去重 (${conceptTotal})</button>
      </div>
    </section>
    ${activeSubTab === 'queue' ? renderReviewQueuePanel()
      : activeSubTab === 'mastery' ? renderMasteryPanel()
        : renderConceptsPanel()}`;
  }

  function renderReviewQueuePanel() {
    const items = queueData?.items ?? [];
    if (!items.length) {
      return `<section class="panel"><p class="blank">当前档案暂无复习卡片。在阅读资料时点击「出题」并提交答案后，错题和重点题会自动进入 FSRS 遗忘曲线复习队列。</p></section>`;
    }
    return `<section class="panel kf-list">
      ${items.map((card, idx) => {
        const retPct = Math.round((card.fsrs?.retrievability ?? 0) * 100);
        const dueTag = card.isDue ? '<span class="kf-badge cat-mis">已到期</span>' : `<span class="kf-badge st-mastered">${esc(fmtNextReview(card.fsrs?.nextReviewAt))}</span>`;
        const opts = Array.isArray(card.options) && card.options.length
          ? `<div class="kf-card-opts">${card.options.map((o, oi) =>
              `<button type="button" class="outline kf-opt-btn" data-kf="review-opt:${idx}:${oi}">${String.fromCharCode(65 + oi)}. ${esc(o)}</button>`
            ).join('')}</div>`
          : '';
        return `<article class="kf-card ${card.isDue ? 'is-due' : ''}">
          <div class="flex spread wrap">
            <div class="flex wrap">${dueTag} ${card.conceptName ? `<span class="kf-badge st-learning">${esc(card.conceptName)}</span>` : ''}</div>
            <small class="kf-muted">保留率 ${retPct}% · 稳定度 ${Number(card.fsrs?.stability ?? 0).toFixed(1)} 天 · 复习 ${card.fsrs?.reps ?? 0} 次</small>
          </div>
          <h4>${esc(card.prompt)}</h4>
          ${card.misconception ? `<p class="kf-warn">上次错因：${esc(card.misconception)}</p>` : ''}
          ${opts}
          <div class="flex spread wrap kf-card-foot">
            <div class="flex wrap">
              <span class="kf-muted">直接自评 FSRS：</span>
              <button type="button" class="quiet" data-kf="review-rate:${idx}:1">1 重练</button>
              <button type="button" class="quiet" data-kf="review-rate:${idx}:2">2 借助提示</button>
              <button type="button" class="quiet" data-kf="review-rate:${idx}:3">3 独立答对</button>
              <button type="button" class="quiet" data-kf="review-rate:${idx}:4">4 轻松迁移</button>
            </div>
            ${card.materialId ? `<button type="button" class="cite" data-kf="jump-card:${idx}">${esc(card.materialName || '原资料')} · ${esc(fmtLocator(card.locator))} →</button>` : ''}
          </div>
        </article>`;
      }).join('')}
    </section>`;
  }

  function renderMasteryPanel() {
    const concepts = stateData?.concepts ?? [];
    if (!concepts.length) {
      return `<section class="panel"><p class="blank">当前档案尚未积累概念掌握度记录。阅读、跳过或作答后，系统会在此透明展示每条记忆依据并允许你纠偏。</p></section>`;
    }
    return `<section class="panel kf-list">
      ${concepts.map((c, idx) => {
        const meta = STATUS_META[c.status] ?? STATUS_META.unknown;
        const retPct = Math.round((c.fsrs?.retrievability ?? 0) * 100);
        return `<article class="kf-card">
          <div class="flex spread wrap">
            <div class="flex wrap">
              <strong>${esc(c.conceptName)}</strong>
              <span class="kf-badge ${meta.cls}">${meta.label}</span>
              ${c.excludeFromRecommendation ? '<span class="kf-badge st-skipped">已排除推荐</span>' : ''}
            </div>
            <div class="flex">
              <progress max="100" value="${c.masteryScore}" class="kf-bar"></progress>
              <strong>${c.masteryScore}%</strong>
            </div>
          </div>
          <p class="kf-muted">
            独立答对 ${c.counts.independentCorrect} · 借提示 ${c.counts.assistedCorrect} · 答错 ${c.counts.wrong} · 跳过 ${c.counts.skips}
            · 稳定度 ${Number(c.fsrs?.stability ?? 0).toFixed(1)} 天 · 保留率 ${retPct}% · 下次复习：${esc(fmtNextReview(c.fsrs?.nextReviewAt))}
          </p>
          ${c.lastEvidence ? `<p class="kf-ev">最新依据：${esc(c.lastEvidence)}</p>` : ''}
          ${c.lastMisconception ? `<p class="kf-warn">记录误解：${esc(c.lastMisconception)}</p>` : ''}
          ${c.userNote ? `<p class="kf-good">我的补充：${esc(c.userNote)}</p>` : ''}
          <details class="kf-override">
            <summary>纠正这条记忆 / 补充说明</summary>
            <form class="kf-override-form" data-concept-idx="${idx}">
              <label>补充说明（会用于下次针对性追问）
                <input name="userNote" value="${esc(c.userNote)}" placeholder="例如：我只是看反了边界条件，其实理解推导过程">
              </label>
              <div class="flex wrap">
                <label class="kf-inline"><input type="checkbox" name="exclude" ${c.excludeFromRecommendation ? 'checked' : ''}> 只保留本次记录，不影响推荐</label>
                <select name="status" aria-label="手动校准状态">
                  <option value="">保持系统判断 (${meta.label})</option>
                  <option value="mastered">校准为：已掌握</option>
                  <option value="learning">校准为：巩固中</option>
                  <option value="needs_review">校准为：需复习</option>
                </select>
                <button class="primary">保存记忆纠偏</button>
              </div>
            </form>
          </details>
        </article>`;
      }).join('')}
    </section>`;
  }

  function renderConceptsPanel() {
    const concepts = conceptsData?.concepts ?? [];
    return `<section class="panel">
      <div class="flex spread wrap">
        <div>
          <h3>跨资料归一化概念表</h3>
          <p class="kf-muted">同名中英文概念（如 DP / Dynamic Programming / 动态规划）自动合并为同一规范节点，支撑跨资料检索与前置规划。</p>
        </div>
      </div>
      <form id="kf-alias-form" class="kf-alias-form">
        <input name="canonicalName" required placeholder="规范概念名（如：动态规划）" maxlength="50">
        <input name="alias" required placeholder="新增别名或待合并概念（如：DP）" maxlength="50">
        <button class="primary">绑定 / 合并别名</button>
      </form>
      <div class="kf-concept-grid">
        ${concepts.length ? concepts.map(c => `<div class="kf-concept-chip">
          <div class="flex spread">
            <strong>${esc(c.canonicalName)}</strong>
            <small class="kf-muted">${c.materialCount} 份资料 · ${c.chunkCount} 片段</small>
          </div>
          <p class="kf-muted">别名：${c.aliases.map(esc).join(' / ')}</p>
          <button type="button" class="cite" data-kf="search-concept:${esc(c.canonicalName)}">跨资料检索此概念 →</button>
        </div>`).join('') : '<p class="blank">导入 PDF、视频字幕或 Markdown 笔记后，系统将自动提取并去重核心概念。</p>'}
      </div>
    </section>`;
  }

  function ensureSearchDialog() {
    let dlg = document.querySelector('#kf-search-dialog');
    if (dlg) return dlg;
    dlg = document.createElement('dialog');
    dlg.id = 'kf-search-dialog';
    dlg.innerHTML = `<div class="flex spread"><h3>全局跨资料检索（FTS5 + 中文概念别名）</h3><button type="button" data-a="close">关闭</button></div>
      <form id="kf-global-search-form" class="flex" style="margin:12px 0">
        <input id="kf-global-q" type="search" placeholder="搜概念、中英简称（如 DP / Heapsort）、章号（如 第二章）或口语问题…" required>
        <button class="primary">检索</button>
      </form>
      <div id="kf-global-results"><p class="blank">输入关键词后按回车，跨 PDF、视频字幕与 Markdown 笔记毫秒级检索并直达原出处。</p></div>`;
    document.body.append(dlg);
    dlg.querySelector('#kf-global-search-form').onsubmit = e => {
      e.preventDefault();
      runGlobalSearch(dlg.querySelector('#kf-global-q').value.trim(), '');
    };
    return dlg;
  }

  async function runGlobalSearch(q, materialId = '') {
    const dlg = ensureSearchDialog();
    const input = dlg.querySelector('#kf-global-q');
    const box = dlg.querySelector('#kf-global-results');
    if (!dlg.open) dlg.showModal();
    input.value = q;
    if (!q) { input.focus(); return; }
    box.innerHTML = '<p class="blank">正在检索 SQLite FTS5 与概念索引…</p>';
    try {
      const params = new URLSearchParams({ q, limit: '20' });
      if (materialId) params.set('ids', materialId);
      const data = await request('/api/search?' + params);
      lastSearch = { query: q, materialId, data };
      const conceptsBar = data.matchedConcepts?.length
        ? `<p class="kf-good">命中归一化概念：${data.matchedConcepts.map(c => `<span class="kf-badge st-learning">${esc(c)}</span>`).join(' ')}</p>`
        : '';
      const disamb = data.disambiguation
        ? `<div class="kf-disamb"><strong>检测到多份资料包含第 ${data.disambiguation.chapter} 章，请选择目标资料：</strong>
            <div class="flex wrap" style="margin-top:8px">${data.disambiguation.materials.map(m =>
              `<button type="button" class="outline" data-kf="search-scope:${esc(m.materialId)}">${esc(m.materialName)}</button>`
            ).join('')}</div></div>`
        : '';
      const list = data.results?.length
        ? data.results.map((r, idx) => `<div class="kf-hit">
            <div class="flex spread wrap">
              <strong>${esc(r.materialName)} · ${esc(fmtLocator(r.locator))}</strong>
              <small class="kf-muted">${r.reasons.join(' · ')} · 分数 ${r.score}</small>
            </div>
            ${r.headingPath ? `<small class="kf-muted">${esc(r.headingPath)}</small>` : ''}
            <p class="snippet">${esc(r.snippet)}</p>
            <div class="flex spread wrap">
              <div class="flex wrap">${(r.concepts ?? []).slice(0, 4).map(c => `<span class="kf-badge st-unknown">${esc(c)}</span>`).join('')}</div>
              <button type="button" class="cite" data-kf="jump-search:${idx}">打开原出处 →</button>
            </div>
          </div>`).join('')
        : '<p class="blank">未检索到相关内容，请尝试更换关键词或导入对应资料。</p>';
      box.innerHTML = conceptsBar + disamb + list;
    } catch (err) {
      box.innerHTML = `<p class="error">${esc(err.message)}</p>`;
    }
  }

  function renderNextActionBanner(nextAction) {
    if (!nextAction) return '';
    const ev = nextAction.evidence;
    const jumpBtn = ev
      ? `<button type="button" class="primary" data-kf="jump-next-action" data-mid="${esc(ev.materialId)}" data-page="${ev.page ?? ''}" data-start="${ev.start ?? ''}" data-end="${ev.end ?? ''}" data-section="${esc(ev.section ?? '')}">立即跳转原出处（${esc(ev.materialName)} · ${esc(fmtLocator(ev.locator))}）</button>`
      : '';
    return `<div class="kf-next-action">
      <strong>🧭 学习状态已更新</strong>
      <p>${esc(nextAction.reason)}</p>
      ${jumpBtn}
    </div>`;
  }

  function ensureSyncDialog() {
    let dlg = document.querySelector('#kf-sync-dialog');
    if (dlg) return dlg;
    dlg = document.createElement('dialog');
    dlg.id = 'kf-sync-dialog';
    dlg.innerHTML = `<div class="flex spread"><h3>Android 移动端与多设备协同</h3><button type="button" data-a="close">关闭</button></div>
      <div id="kf-sync-body"><p class="blank">正在加载设备列表…</p></div>`;
    document.body.append(dlg);
    return dlg;
  }

  async function openSyncDialog(pairing = null) {
    const dlg = ensureSyncDialog();
    const box = dlg.querySelector('#kf-sync-body');
    if (!dlg.open) dlg.showModal();
    box.innerHTML = '<p class="blank">正在读取协同状态…</p>';
    try {
      const info = await request('/api/sync/devices');
      const port = location.port || '8787';
      const urls = (info.addresses ?? []).map(a => `http://${a.address}:${port}/mobile`);
      const lanBanner = info.allowLan
        ? `<p class="kf-good">✅ 局域网协同已开启。手机浏览器或 Android App 连接同一 Wi-Fi 后访问：${urls.length ? urls.map(u => `<code>${esc(u)}</code>`).join(' / ') : `<code>${esc(location.origin)}/mobile</code>`}</p>`
        : `<p class="kf-warn">当前为本机单机安全模式。启动服务端时加环境变量 <code>KNOWFLOW_LAN=1</code> 即可允许局域网 Android 真机配对接入。</p>`;
      const codeHtml = pairing
        ? `<div class="kf-disamb" style="text-align:center"><strong>6 位一次性配对码（5 分钟内有效）</strong>
            <div style="font-size:32px;letter-spacing:8px;font-weight:700;margin:8px 0">${esc(pairing.code)}</div>
            <small>在 Android 端「协同 → 设备配对」输入本机地址与上方 6 位码即可绑定。</small></div>`
        : '';
      const devs = info.devices?.length
        ? info.devices.map(d => `<div class="kf-hit flex spread wrap">
            <div><strong>${esc(d.deviceName)}</strong> <span class="kf-badge st-learning">${esc(d.platform)}</span>
            <p class="kf-muted">上次同步：${d.lastSyncAt ? new Date(d.lastSyncAt).toLocaleString('zh-CN') : '尚未同步'}</p></div>
            <button type="button" class="quiet" data-kf="revoke-device:${esc(d.deviceId)}">撤销授权</button>
          </div>`).join('')
        : '<p class="kf-muted">暂无已配对移动设备。</p>';
      box.innerHTML = `${lanBanner}${codeHtml}
        <div class="flex wrap" style="margin:12px 0;gap:8px">
          <button type="button" class="primary" data-kf="start-pair">生成 6 位配对码</button>
          <a href="/mobile" target="_blank" rel="noopener" class="cite">打开移动端视图 /mobile ↗</a>
        </div>
        <h4 style="margin:12px 0 6px">已配对设备 (${info.devices?.length ?? 0})</h4>
        <div class="kf-list">${devs}</div>`;
    } catch (err) {
      box.innerHTML = `<p class="error">${esc(err.message)}</p>`;
    }
  }

  async function handleAction(raw, el, helpers) {
    const parts = raw.split(':');
    const cmd = parts[0];
    if (cmd === 'open-sync') {
      await openSyncDialog();
      return true;
    }
    if (cmd === 'start-pair') {
      const pairing = await post('sync/pair/start', {});
      await openSyncDialog(pairing);
      status(`已生成配对码 ${pairing.code}（5 分钟内有效）。`);
      return true;
    }
    if (cmd === 'revoke-device') {
      await request('/api/sync/devices/' + encodeURIComponent(parts[1]), { method: 'DELETE' });
      await openSyncDialog();
      status('已撤销该移动设备的访问令牌。');
      return true;
    }
    if (cmd === 'profile') {
      setActiveLearnerId(parts[1]);
      adaptivePlan = null;
      await refreshLearnerData();
      onRefresh();
      status(`已切换至 ${learnerLabel()}，知识状态与复习队列已同步。`);
      return true;
    }
    if (cmd === 'subtab') {
      activeSubTab = parts[1];
      onRefresh();
      return true;
    }
    if (cmd === 'open-search') {
      ensureSearchDialog().showModal();
      setTimeout(() => document.querySelector('#kf-global-q')?.focus(), 20);
      return true;
    }
    if (cmd === 'search-concept') {
      await runGlobalSearch(raw.slice('search-concept:'.length));
      return true;
    }
    if (cmd === 'search-scope') {
      await runGlobalSearch(lastSearch.query, parts[1]);
      return true;
    }
    if (cmd === 'jump-search') {
      const hit = lastSearch.data?.results?.[Number(parts[1])];
      if (hit) {
        document.querySelector('#kf-search-dialog')?.close();
        openAnchor(hit.materialId, { page: hit.page, start: hit.start, end: hit.end, section: hit.section, title: hit.headingPath || hit.materialName, text: hit.snippet });
      }
      return true;
    }
    if (cmd === 'budget') {
      adaptiveBudget = Number(parts[1]) || 20;
      onRefresh();
      return true;
    }
    if (cmd === 'clear-adaptive') {
      adaptivePlan = null;
      onRefresh();
      return true;
    }
    if (cmd === 'quick-plan') {
      const goal = helpers.getGoal() || '';
      const ids = helpers.getSelectedIds();
      const params = new URLSearchParams({
        learnerId: getActiveLearnerId(),
        goal,
        budgetMinutes: String(adaptiveBudget)
      });
      if (ids.length) params.set('ids', ids.join(','));
      adaptivePlan = await request('/api/learner/recommend?' + params);
      onRefresh();
      status(`已为 ${learnerLabel()} 生成 ${adaptivePlan.steps.length} 步离线碎片学习路径。`);
      return true;
    }
    if (cmd === 'jump-adaptive') {
      const step = adaptivePlan?.steps?.[Number(parts[1])];
      if (step) {
        openAnchor(step.materialId, {
          page: step.page, start: step.start, end: step.end, section: step.section,
          title: step.conceptName || step.headingPath, reason: step.reason
        });
      }
      return true;
    }
    if (cmd === 'jump-card') {
      const card = queueData?.items?.[Number(parts[1])];
      if (card?.materialId) {
        openAnchor(card.materialId, { ...card.locator, title: card.conceptName || '复习原出处', text: card.prompt });
      }
      return true;
    }
    if (cmd === 'jump-next-action') {
      const d = el.dataset;
      openAnchor(d.mid, {
        page: d.page ? Number(d.page) : undefined,
        start: d.start ? Number(d.start) : undefined,
        end: d.end ? Number(d.end) : undefined,
        section: d.section || undefined
      });
      return true;
    }
    if (cmd === 'review-opt' || cmd === 'review-rate') {
      const card = queueData?.items?.[Number(parts[1])];
      if (!card) return true;
      const body = { learnerId: getActiveLearnerId(), cardId: card.cardId };
      if (cmd === 'review-opt') body.selectedOption = Number(parts[2]);
      else body.rating = Number(parts[2]);
      const res = await post('learner/review-queue/submit', body);
      await refreshLearnerData();
      onRefresh();
      const msg = res.rating === 1
        ? `答错已留在重练队列。${res.nextAction?.reason || ''}`
        : `FSRS 已更新！下次复习：${fmtNextReview(res.schedule?.nextReviewAt)}（间隔 ${res.schedule?.intervalDays} 天）`;
      status(msg, res.rating === 1);
      return true;
    }
    return false;
  }

  async function handleFormSubmit(form) {
    if (form.id === 'kf-alias-form') {
      const fd = new FormData(form);
      await post('concepts/alias', {
        canonicalName: String(fd.get('canonicalName') || '').trim(),
        alias: String(fd.get('alias') || '').trim()
      });
      await refreshLearnerData();
      onRefresh();
      status('概念别名已绑定并实时更新跨资料检索索引。');
      return true;
    }
    if (form.classList.contains('kf-override-form')) {
      const idx = Number(form.dataset.conceptIdx);
      const concept = stateData?.concepts?.[idx];
      if (!concept) return true;
      const fd = new FormData(form);
      const nextStatus = String(fd.get('status') || '').trim();
      await post(`learner/memory/${encodeURIComponent(concept.conceptId)}`, {
        learnerId: getActiveLearnerId(),
        userNote: String(fd.get('userNote') || ''),
        excludeFromRecommendation: fd.get('exclude') === 'on',
        ...(nextStatus ? { status: nextStatus } : {})
      });
      await refreshLearnerData();
      onRefresh();
      status(`已保存对「${concept.conceptName}」的记忆纠偏。`);
      return true;
    }
    return false;
  }

  window.addEventListener('storage', e => {
    if (e.key === LEARNER_KEY) {
      adaptivePlan = null;
      refreshLearnerData().then(() => onRefresh()).catch(() => {});
    }
  });

  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      ensureSearchDialog().showModal();
      setTimeout(() => document.querySelector('#kf-global-q')?.focus(), 20);
    }
  });

  return {
    refreshLearnerData,
    getDueCount,
    getAdaptivePlan,
    renderHomeSummaryCard,
    renderAdaptiveWidget,
    renderMemoryPage,
    renderNextActionBanner,
    runGlobalSearch,
    handleAction,
    handleFormSubmit
  };
}
