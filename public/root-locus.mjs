/**
 * Living Textbook A1: deterministic root-locus teaching experiment.
 * G(s) = K / [s(s+2)], unity negative feedback -> s² + 2s + K = 0.
 * DOM is touched only inside mountRootLocus; safe to import from Node tests.
 */

export function poles(K) {
  if (typeof K !== 'number' || !Number.isFinite(K) || K < 0 || K > 10) {
    throw new RangeError('K 必须是 [0, 10] 内的有限数字');
  }
  const disc = 1 - K;
  if (disc >= 0) {
    const d = Math.sqrt(disc);
    const clean = n => Math.abs(n) < 1e-12 ? 0 : Number(n.toFixed(12));
    return [{ re: clean(-1 + d), im: 0 }, { re: clean(-1 - d), im: 0 }];
  }
  const im = Number(Math.sqrt(-disc).toFixed(12));
  return [{ re: -1, im }, { re: -1, im: -im }];
}

const CSS = `
.rlab{--rl-ink:#20263d;--rl-muted:#667089;--rl-brand:#5b4bdb;--rl-teal:#0f9d8a;--rl-orange:#e46f2e;container-type:inline-size;color:var(--rl-ink);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;min-width:0}
.rlab *{box-sizing:border-box}
.rlab-card{border:1px solid #e1e4f0;border-radius:18px;background:linear-gradient(160deg,#fcfcff,#f5f7fd);padding:18px;box-shadow:0 10px 30px rgba(38,42,80,.06)}
.rlab-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.rlab-kicker{font-size:11px;font-weight:750;letter-spacing:.12em;text-transform:uppercase;color:var(--rl-brand)}
.rlab h3{margin:3px 0 0;font-size:18px;line-height:1.3}
.rlab-model{font:600 13px ui-monospace,SFMono-Regular,Consolas,monospace;background:#fff;border:1px solid #e4e6f2;border-radius:10px;padding:8px 11px;color:#424a68}
.rlab-phases{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:14px 0 10px}
.rlab-phase{border-radius:10px;padding:8px 6px;text-align:center;font-size:12px;color:var(--rl-muted);background:#eceff8;border:1px solid transparent}
.rlab-phase.on{background:#efecff;color:#4938c7;border-color:#cfc7ff;font-weight:700}
.rlab-grid{display:grid;grid-template-columns:minmax(220px,1.25fr) minmax(175px,.75fr);gap:18px;align-items:center}
.rlab-plot-wrap{min-width:0;background:#fff;border:1px solid #e6e8f2;border-radius:14px;overflow:hidden}
.rlab-svg{display:block;width:100%;height:auto;aspect-ratio:600/620;touch-action:pan-y}
.rlab-side{min-width:0;display:flex;flex-direction:column;gap:11px}
.rlab-kbox{background:#fff;border:1px solid #e4e6f2;border-radius:12px;padding:12px}
.rlab-krow{display:flex;align-items:baseline;justify-content:space-between}
.rlab-kval{font:800 28px/1.1 ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--rl-brand);font-variant-numeric:tabular-nums}
.rlab-state{font-size:12px;font-weight:700;padding:3px 8px;border-radius:999px;background:#e6f7f3;color:#087c6c}
.rlab-state.critical{background:#fff1e8;color:#bd531c}
.rlab-slider{width:100%;margin:12px 0 4px;accent-color:var(--rl-brand);cursor:pointer}
.rlab-scale{display:flex;justify-content:space-between;font-size:11px;color:var(--rl-muted)}
.rlab-presets{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}
.rlab-preset{border:1px solid #dfe2ef;background:#fff;color:#4c5470;border-radius:9px;padding:7px 4px;font:inherit;font-size:12px;cursor:pointer}
.rlab-preset:hover,.rlab-preset:focus-visible{border-color:var(--rl-brand);color:var(--rl-brand)}
.rlab-roots{display:grid;gap:7px}
.rlab-root{background:#fff;border:1px solid #e6e8f2;border-radius:10px;padding:9px 11px;font:600 13px ui-monospace,SFMono-Regular,Consolas,monospace;display:flex;justify-content:space-between;gap:8px;align-items:center}
.rlab-dot{width:9px;height:9px;border-radius:50%;background:var(--rl-teal);display:inline-block;margin-right:7px}
.rlab-disc{font-size:12px;color:var(--rl-muted);padding:0 2px}
.rlab-disc b{color:var(--rl-ink)}
.rlab-actions{display:flex;justify-content:space-between;align-items:center;gap:8px}
.rlab-reset{border:0;background:transparent;color:var(--rl-brand);font:inherit;font-size:12px;font-weight:650;cursor:pointer;padding:5px 2px}
.rlab-legend{font-size:11px;color:var(--rl-muted);display:flex;flex-wrap:wrap;gap:10px;padding:8px 12px;border-top:1px dashed #e5e7f1}
.rlab-mark{font-weight:800}
@container(max-width:470px){.rlab-card{padding:12px;border-radius:14px}.rlab-grid{grid-template-columns:minmax(0,1fr);gap:10px}.rlab-plot-wrap{max-width:360px;width:100%;margin:0 auto}.rlab-model{font-size:12px}}
`;

function svgEl(doc, tag, attrs = {}, text) {
  const node = doc.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

let instanceSeq = 0;

export function mountRootLocus(container, options = {}) {
  if (!container || typeof container.replaceChildren !== 'function') {
    throw new TypeError('mountRootLocus 需要一个 DOM 容器');
  }
  const initialK = options.initialK ?? 0.5;
  poles(initialK); // validate before touching the container
  const doc = container.ownerDocument || document;
  let K = initialK, disposed = false;
  const root = doc.createElement('div');
  root.className = 'rlab';
  root.innerHTML = `
    <style>${CSS}</style>
    <div class="rlab-card">
      <div class="rlab-head">
        <div><div class="rlab-kicker">Interactive Root Locus</div><h3>两个实根，如何汇合又分离？</h3></div>
        <div class="rlab-model">s² + 2s + K = 0</div>
      </div>
      <div class="rlab-phases" aria-label="根的形态阶段">
        <div class="rlab-phase" data-phase="real">0 ≤ K &lt; 1 · 两个实根</div>
        <div class="rlab-phase" data-phase="critical">K = 1 · 重根</div>
        <div class="rlab-phase" data-phase="complex">K &gt; 1 · 共轭复根</div>
      </div>
      <div class="rlab-grid">
        <div class="rlab-plot-wrap">
          <svg class="rlab-svg" viewBox="0 0 600 620" role="img" aria-label="闭环根轨迹图：横轴实部，纵轴虚部"></svg>
          <div class="rlab-legend"><span><b class="rlab-mark" style="color:#d65b29">×</b> 开环极点 (0, −2)</span><span><b class="rlab-mark" style="color:#0f9d8a">●</b> 当前闭环根</span></div>
        </div>
        <div class="rlab-side">
          <div class="rlab-kbox">
            <div class="rlab-krow"><label for="rl-k">增益 K</label><output class="rlab-kval" for="rl-k"></output></div>
            <input class="rlab-slider" id="rl-k" type="range" min="0" max="10" step="0.01" aria-label="增益 K">
            <div class="rlab-scale"><span>0</span><span>1（临界点）</span><span>10</span></div>
          </div>
          <div class="rlab-presets">
            <button type="button" class="rlab-preset" data-k="0.5">汇合前 · 0.5</button>
            <button type="button" class="rlab-preset" data-k="1">临界点 · 1</button>
            <button type="button" class="rlab-preset" data-k="5">分离后 · 5</button>
          </div>
          <div class="rlab-roots" aria-live="polite">
            <div class="rlab-root"><span><i class="rlab-dot"></i>根 1</span><b class="rlab-r1"></b></div>
            <div class="rlab-root"><span><i class="rlab-dot"></i>根 2</span><b class="rlab-r2"></b></div>
          </div>
          <div class="rlab-disc">判别式 <b>Δ = 4 − 4K</b> · <span class="rlab-dval"></span></div>
          <div class="rlab-actions"><span class="rlab-state"></span><button type="button" class="rlab-reset">重置 K=0.5</button></div>
        </div>
      </div>
    </div>`;
  container.replaceChildren(root);
  const q = sel => root.querySelector(sel);
  const svg = q('.rlab-svg');
  const NS_SCALE = 78, OX = 338, OY = 310;
  const px = re => OX + re * NS_SCALE, py = im => OY - im * NS_SCALE;
  // Static grid, axes and full reference locus.
  const defs = svgEl(doc, 'defs');
  const marker = svgEl(doc, 'marker', { id: 'rl-arrow', viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' });
  marker.append(svgEl(doc, 'path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: '#8b92aa' }));
  defs.append(marker);
  svg.append(defs);
  const grid = svgEl(doc, 'g');
  for (let x = -4; x <= 3; x++) grid.append(svgEl(doc, 'line', { x1: px(x), y1: py(-3.6), x2: px(x), y2: py(3.6), stroke: '#eef0f7', 'stroke-width': 1 }));
  for (let y = -3; y <= 3; y++) grid.append(svgEl(doc, 'line', { x1: px(-4), y1: py(y), x2: px(3), y2: py(y), stroke: '#eef0f7', 'stroke-width': 1 }));
  svg.append(grid);
  svg.append(svgEl(doc, 'line', { x1: px(-4.2), y1: OY, x2: px(3.4), y2: OY, stroke: '#8b92aa', 'stroke-width': 1.6, 'marker-end': 'url(#rl-arrow)' }));
  svg.append(svgEl(doc, 'line', { x1: OX, y1: py(-3.7), x2: OX, y2: py(3.75), stroke: '#8b92aa', 'stroke-width': 1.6, 'marker-end': 'url(#rl-arrow)' }));
  svg.append(svgEl(doc, 'text', { x: px(3.3), y: OY - 10, fill: '#737b96', 'font-size': 14 }, 'Re'));
  svg.append(svgEl(doc, 'text', { x: OX + 10, y: py(3.55), fill: '#737b96', 'font-size': 14 }, 'Im'));
  for (const [x, y, value] of [[px(-2), OY + 22, '−2'], [px(0), OY + 22, '0'], [OX - 14, py(1) + 4, '1'], [OX - 14, py(-1) + 4, '−1']]) {
    svg.append(svgEl(doc, 'text', { x, y, fill: '#9299b0', 'font-size': 11, 'text-anchor': 'middle' }, value));
  }
  // Reference trajectory for the whole K range (up to Im = 3).
  svg.append(svgEl(doc, 'line', { x1: px(0), y1: OY, x2: px(-2), y2: OY, stroke: '#cfc9ff', 'stroke-width': 5, 'stroke-linecap': 'round' }));
  svg.append(svgEl(doc, 'line', { x1: px(-1), y1: py(-3.1), x2: px(-1), y2: py(3.1), stroke: '#d9d4ff', 'stroke-width': 4, 'stroke-dasharray': '6 6' }));
  const activeUpper = svgEl(doc, 'path', { fill: 'none', stroke: '#0f9d8a', 'stroke-width': 4, 'stroke-linecap': 'round' });
  const activeLower = svgEl(doc, 'path', { fill: 'none', stroke: '#0f9d8a', 'stroke-width': 4, 'stroke-linecap': 'round' });
  const activeReal = svgEl(doc, 'line', { y1: OY, y2: OY, stroke: '#0f9d8a', 'stroke-width': 5, 'stroke-linecap': 'round' });
  svg.append(activeReal, activeUpper, activeLower);
  // Open-loop poles at 0 and -2.
  for (const re of [0, -2]) {
    const x = px(re);
    svg.append(svgEl(doc, 'path', { d: `M ${x - 9} ${OY - 9} L ${x + 9} ${OY + 9} M ${x + 9} ${OY - 9} L ${x - 9} ${OY + 9}`, stroke: '#d65b29', 'stroke-width': 4, 'stroke-linecap': 'round' }));
  }
  const doubleRing = svgEl(doc, 'circle', { cx: px(-1), cy: OY, r: 15, fill: 'none', stroke: '#0f9d8a', 'stroke-width': 2, opacity: 0 });
  svg.append(doubleRing);
  const doubleTag = svgEl(doc, 'text', { x: px(-1) + 18, y: OY - 14, fill: '#087c6c', 'font-weight': 800, 'font-size': 15, opacity: 0 }, '×2 重根');
  svg.append(doubleTag);
  const c1 = svgEl(doc, 'circle', { r: 8, fill: '#0f9d8a', stroke: '#fff', 'stroke-width': 3 });
  const c2 = svgEl(doc, 'circle', { r: 8, fill: '#0f9d8a', stroke: '#fff', 'stroke-width': 3 });
  svg.append(c1, c2);

  const fmt = n => Math.abs(n) < 1e-9 ? '0' : String(Number(n.toFixed(3))).replace('-', '−');
  function render() {
    const [r1, r2] = poles(K);
    const critical = K === 1, complex = K > 1;
    q('.rlab-kval').textContent = K.toFixed(2);
    q('.rlab-slider').value = String(K);
    const state = critical ? '重根（临界阻尼）' : complex ? '共轭复根（欠阻尼）' : '两个实根（过阻尼）';
    const badge = q('.rlab-state');
    badge.textContent = state;
    badge.classList.toggle('critical', critical);
    root.querySelectorAll('.rlab-phase').forEach(el => el.classList.toggle('on', el.dataset.phase === (critical ? 'critical' : complex ? 'complex' : 'real')));
    const imagCoeff = Math.abs(r1.im) === 1 ? '' : fmt(Math.abs(r1.im));
    q('.rlab-r1').textContent = complex ? `${fmt(r1.re)} + ${imagCoeff}i` : fmt(r1.re);
    q('.rlab-r2').textContent = critical ? '与根 1 重合' : complex ? `${fmt(r2.re)} − ${imagCoeff}i` : fmt(r2.re);
    q('.rlab-dval').textContent = `${fmt(4 - 4 * K)}（${K < 1 ? 'Δ > 0' : K === 1 ? 'Δ = 0' : 'Δ < 0'}）`;
    c1.setAttribute('cx', px(r1.re)); c1.setAttribute('cy', py(r1.im));
    c2.setAttribute('cx', px(r2.re)); c2.setAttribute('cy', py(r2.im));
    c2.setAttribute('opacity', critical ? '0' : '1');
    doubleRing.setAttribute('opacity', critical ? '1' : '0');
    doubleTag.setAttribute('opacity', critical ? '1' : '0');
    // Active segment runs from s=0 to the leading real root (or s=-1 once complex).
    activeReal.setAttribute('x1', px(0)); activeReal.setAttribute('x2', px(r1.re));
    if (complex) {
      const im = r1.im;
      activeUpper.setAttribute('d', `M ${px(-1)} ${OY} L ${px(-1)} ${py(im)}`);
      activeLower.setAttribute('d', `M ${px(-1)} ${OY} L ${px(-1)} ${py(-im)}`);
    } else { activeUpper.setAttribute('d', ''); activeLower.setAttribute('d', ''); }
    options.onKChange?.(K);
  }
  const slider = q('.rlab-slider');
  const inputId = 'rl-k-' + (++instanceSeq);
  slider.id = inputId;
  q('.rlab-kbox label').htmlFor = inputId;
  q('.rlab-kval').htmlFor = inputId;
  const onInput = () => { K = Number(slider.value); render(); };
  slider.addEventListener('input', onInput);
  const presets = [...root.querySelectorAll('.rlab-preset')];
  const presetHandlers = presets.map(button => {
    const handler = () => { K = Number(button.dataset.k); render(); };
    button.addEventListener('click', handler);
    return [button, handler];
  });
  const reset = q('.rlab-reset');
  const onReset = () => { K = 0.5; render(); slider.focus(); };
  reset.addEventListener('click', onReset);
  render();
  return () => {
    if (disposed) return;
    disposed = true;
    slider.removeEventListener('input', onInput);
    for (const [node, handler] of presetHandlers) node.removeEventListener('click', handler);
    reset.removeEventListener('click', onReset);
    if (root.parentNode === container) container.replaceChildren();
  };
}
