// Intent-driven PDF annotation layer (Issue #5).
// Highlights != Knowledge points: highlights/important/confused stay lightweight,
// while 'remember' promotes the annotation into the FSRS review queue.

export const INTENT_META = {
  highlight: { label: '高亮', icon: '🖍', hint: '轻量阅读标记（不进入复习队列）' },
  important: { label: '重点', icon: '⭐', hint: '标记为核心重点（不增加复习债务）' },
  confused:  { label: '没懂', icon: '❓', hint: '待深入理解，可随时追问或出题' },
  remember:  { label: '想记住', icon: '🧠', hint: '已加入 FSRS 智能复习队列' }
};

const INTENT_ORDER = ['highlight', 'important', 'confused', 'remember'];

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function createAnnotationLayer({
  request,
  post,
  getLearnerId,
  getViewer,
  onExplain,
  onQuiz,
  onStatus,
  onReviewPromoted
}) {
  let annotations = [];
  let activeHost = null;
  let activeAnnId = null;

  function ensurePopover() {
    const viewer = getViewer?.();
    if (!viewer) return null;
    let pop = viewer.querySelector('#ann-popover');
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'ann-popover';
      pop.className = 'ann-popover';
      pop.hidden = true;
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', '批注意图与便签');
      viewer.append(pop);
    }
    return pop;
  }

  function closePopover() {
    activeAnnId = null;
    const pop = getViewer?.()?.querySelector('#ann-popover');
    if (pop) pop.hidden = true;
  }

  function isPopoverOpen() {
    const pop = getViewer?.()?.querySelector('#ann-popover');
    return Boolean(pop && !pop.hidden);
  }

  function positionPopover(pop, anchorEl) {
    const anchorRect = anchorEl?.getBoundingClientRect?.();
    const popRect = pop.getBoundingClientRect();
    let x = anchorRect ? anchorRect.left + anchorRect.width / 2 - popRect.width / 2 : 24;
    let y = anchorRect ? anchorRect.bottom + 8 : 64;
    x = Math.max(8, Math.min(x, window.innerWidth - popRect.width - 8));
    if (y + popRect.height > window.innerHeight - 8) {
      y = anchorRect ? anchorRect.top - popRect.height - 8 : 16;
    }
    y = Math.max(8, Math.min(y, window.innerHeight - popRect.height - 8));
    pop.style.left = Math.round(x) + 'px';
    pop.style.top = Math.round(y) + 'px';
  }

  async function patchAnnotation(annId, patch) {
    const updated = await request('/api/annotations/' + encodeURIComponent(annId), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ learnerId: getLearnerId(), ...patch })
    });
    const idx = annotations.findIndex(a => a.id === annId);
    if (idx >= 0) annotations[idx] = updated;
    if (activeHost) render(activeHost);
    return updated;
  }

  async function deleteAnnotation(annId) {
    const qs = new URLSearchParams({ learnerId: getLearnerId() });
    await request('/api/annotations/' + encodeURIComponent(annId) + '?' + qs, { method: 'DELETE' });
    annotations = annotations.filter(a => a.id !== annId);
    closePopover();
    if (activeHost) render(activeHost);
    onStatus?.('已删除该条批注。');
  }

  function openPopover(ann, anchorEl, focusNote = false) {
    const pop = ensurePopover();
    if (!pop || !ann) return;
    activeAnnId = ann.id;
    const meta = INTENT_META[ann.intent] || INTENT_META.highlight;
    const short = ann.exact.length > 90 ? ann.exact.slice(0, 90) + '…' : ann.exact;
    pop.innerHTML =
      '<div class="ann-pop-head">' +
        '<span class="ann-pop-badge intent-' + esc(ann.intent) + '">' + meta.icon + ' ' + esc(meta.label) + '</span>' +
        '<button type="button" class="ann-pop-close" data-ann-act="close" aria-label="关闭">×</button>' +
      '</div>' +
      '<p class="ann-pop-quote">「' + esc(short) + '」</p>' +
      '<div class="ann-intents" role="group" aria-label="批注意图">' +
        INTENT_ORDER.map(key => {
          const item = INTENT_META[key];
          return '<button type="button" class="ann-intent-btn intent-' + key + (ann.intent === key ? ' on' : '') +
            '" data-ann-act="intent" data-intent="' + key + '">' + item.icon + ' ' + item.label + '</button>';
        }).join('') +
      '</div>' +
      '<small class="ann-pop-hint">' + esc(meta.hint) + '</small>' +
      '<label class="ann-note-wrap"><span>便签（可选）</span>' +
        '<textarea class="ann-note-input" rows="2" maxlength="2000" placeholder="写下你的理解、疑问或关键词…">' + esc(ann.note || '') + '</textarea>' +
      '</label>' +
      '<div class="ann-pop-actions">' +
        '<button type="button" class="primary" data-ann-act="save-note">保存便签</button>' +
        '<button type="button" class="outline" data-ann-act="explain">✨ 解释</button>' +
        '<button type="button" class="outline" data-ann-act="quiz">🎯 考考我</button>' +
        '<button type="button" class="ann-del-btn" data-ann-act="delete">🗑 删除</button>' +
      '</div>';
    pop.hidden = false;
    positionPopover(pop, anchorEl);

    const noteInput = pop.querySelector('.ann-note-input');
    if (focusNote && noteInput) {
      noteInput.focus();
      noteInput.setSelectionRange(noteInput.value.length, noteInput.value.length);
    }

    pop.onclick = async e => {
      const btn = e.target.closest('[data-ann-act]');
      if (!btn) return;
      const act = btn.dataset.annAct;
      const currentAnn = annotations.find(a => a.id === activeAnnId);
      if (!currentAnn) { closePopover(); return; }

      if (act === 'close') {
        closePopover();
        return;
      }
      if (act === 'intent') {
        const nextIntent = btn.dataset.intent;
        try {
          const updated = await patchAnnotation(currentAnn.id, {
            intent: nextIntent,
            note: noteInput ? noteInput.value : currentAnn.note
          });
          const nextMeta = INTENT_META[updated.intent] || INTENT_META.highlight;
          onStatus?.(updated.intent === 'remember'
            ? '已标记为「🧠 想记住」，并自动加入 FSRS 智能复习队列。'
            : `已切换为「${nextMeta.icon} ${nextMeta.label}」· ${nextMeta.hint}`);
          if (updated.intent === 'remember') await onReviewPromoted?.(updated);
          const refreshedAnchor = activeHost?.querySelector(`[data-ann-id="${updated.id}"]`) || anchorEl;
          openPopover(updated, refreshedAnchor, false);
        } catch (err) {
          onStatus?.(err.message, true);
        }
        return;
      }
      if (act === 'save-note') {
        try {
          const updated = await patchAnnotation(currentAnn.id, { note: noteInput?.value || '' });
          onStatus?.(updated.note ? '便签已保存。' : '便签已清空。');
          closePopover();
        } catch (err) {
          onStatus?.(err.message, true);
        }
        return;
      }
      if (act === 'explain') {
        closePopover();
        onExplain?.(currentAnn);
        return;
      }
      if (act === 'quiz') {
        closePopover();
        onQuiz?.(currentAnn);
        return;
      }
      if (act === 'delete') {
        try { await deleteAnnotation(currentAnn.id); }
        catch (err) { onStatus?.(err.message, true); }
      }
    };
  }

  function render(host) {
    if (!host) return;
    activeHost = host;
    host.replaceChildren();
    host.removeAttribute('aria-hidden');

    let dock = null;
    for (const ann of annotations) {
      const meta = INTENT_META[ann.intent] || INTENT_META.highlight;
      const rects = Array.isArray(ann.rects) && ann.rects.length ? ann.rects : [];
      if (rects.length) {
        rects.forEach(([x, y, w, h], idx) => {
          const mark = document.createElement('button');
          mark.type = 'button';
          mark.className = 'ann-rect ann-intent-' + ann.intent + (ann.note ? ' has-note' : '');
          mark.dataset.annId = ann.id;
          mark.style.left = (x * 100).toFixed(3) + '%';
          mark.style.top = (y * 100).toFixed(3) + '%';
          mark.style.width = (w * 100).toFixed(3) + '%';
          mark.style.height = (h * 100).toFixed(3) + '%';
          mark.title = `${meta.icon} ${meta.label}${ann.note ? ' · ' + ann.note : ''}（点击编辑批注）`;
          mark.setAttribute('aria-label', `${meta.label}：${ann.exact.slice(0, 40)}`);
          if (idx === 0 && (ann.note || ann.intent !== 'highlight')) {
            const tag = document.createElement('span');
            tag.className = 'ann-tag';
            tag.textContent = (ann.intent !== 'highlight' ? meta.icon : '') + (ann.note ? '📝' : '');
            mark.append(tag);
          }
          mark.addEventListener('click', ev => {
            if (window.getSelection && !window.getSelection().isCollapsed) return;
            ev.stopPropagation();
            openPopover(ann, mark, false);
          });
          host.append(mark);
        });
      } else {
        if (!dock) {
          dock = document.createElement('div');
          dock.className = 'ann-floating-dock';
          host.append(dock);
        }
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'ann-chip ann-intent-' + ann.intent;
        chip.dataset.annId = ann.id;
        chip.textContent = `${meta.icon} ${ann.exact.slice(0, 18)}${ann.exact.length > 18 ? '…' : ''}`;
        chip.title = `${meta.label}${ann.note ? ' · ' + ann.note : ''}`;
        chip.addEventListener('click', ev => {
          ev.stopPropagation();
          openPopover(ann, chip, false);
        });
        dock.append(chip);
      }
    }
  }

  async function load(host, item, page, stillCurrent) {
    closePopover();
    annotations = [];
    activeHost = host;
    if (host) host.replaceChildren();
    if (!host || !item?.id || !page) return [];
    const qs = new URLSearchParams({
      materialId: item.id,
      page: String(page),
      learnerId: getLearnerId()
    });
    if (item.sha256) qs.set('sha256', item.sha256);
    const data = await request('/api/annotations?' + qs);
    if (!stillCurrent?.()) return [];
    annotations = Array.isArray(data.annotations) ? data.annotations : [];
    render(host);
    return annotations;
  }

  async function create({ host, item, page, text, rects = [], prefix = '', suffix = '', intent = 'highlight', note = '', openNoteEditor = false }) {
    if (!item?.id || !page || !text) return null;
    const created = await post('annotations', {
      learnerId: getLearnerId(),
      materialId: item.id,
      sha256: item.sha256 || '',
      page,
      exact: text,
      prefix,
      suffix,
      rects,
      intent,
      note
    });
    annotations.push(created);
    render(host || activeHost);
    if (created.intent === 'remember') await onReviewPromoted?.(created);
    if (openNoteEditor) {
      const anchorEl = (host || activeHost)?.querySelector(`[data-ann-id="${created.id}"]`);
      openPopover(created, anchorEl, true);
    }
    return created;
  }

  return {
    load,
    create,
    render,
    closePopover,
    isPopoverOpen,
    getAll: () => [...annotations]
  };
}
