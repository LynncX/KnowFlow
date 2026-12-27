// Client mount helper for validated experiment HTML. Never executes code in host DOM.
// Contract returned by POST /api/experiment:
//   {title,task,assumptions,prediction?,block:{type:'html',title,code,height}}
//   or {insufficient: reason}; invalid requests/responses use HTTP {error: message}.
// mountExperiment(container, experiment) -> cleanup(): mounts sandbox + reset only
// (prediction UI belongs to the caller). Errors throw synchronously before DOM changes.

const HEIGHT_MIN = 200, HEIGHT_MAX = 1200;

export function mountExperiment(container, experiment) {
  const block = experiment?.block;
  if (!container || typeof container.replaceChildren !== 'function') throw new TypeError('container 必须是 DOM 元素');
  if (!block || block.type !== 'html' || typeof block.code !== 'string' || !block.code.trim() || block.code.length > 16_384) {
    throw new Error('实验缺少有效的 HTML block');
  }
  const height = Number.isFinite(block.height) ? Math.min(HEIGHT_MAX, Math.max(HEIGHT_MIN, Math.round(block.height))) : 480;
  const doc = container.ownerDocument || document;
  const root = doc.createElement('div');
  root.className = 'exp-mount';
  const bar = doc.createElement('div');
  bar.className = 'exp-mount-bar';
  const title = doc.createElement('span');
  title.textContent = block.title || experiment.title || '交互实验';
  title.style.cssText = 'font-size:12px;color:#69728c;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
  const reset = doc.createElement('button');
  reset.type = 'button';
  reset.className = 'exp-reset';
  reset.textContent = '↺ 重置实验';
  reset.style.cssText = 'flex:none;padding:6px 11px;border:1px solid #dcdff0;border-radius:8px;background:#fff;color:#5443d6;font-size:12px;cursor:pointer';
  bar.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px';
  bar.append(title, reset);
  const iframe = doc.createElement('iframe');
  iframe.className = 'exp-frame';
  iframe.title = block.title || '交互实验沙箱';
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  // 每次重置使用不同查询串强制文档重载（相同 hash URL 只会做同文档跳转，不会重跑脚本）。
  let sequence = 0;
  const nextSrc = () => '/sandbox?exp=' + (++sequence) + '#' + encodeURIComponent(block.code);
  iframe.setAttribute('src', nextSrc());
  iframe.style.cssText = 'display:block;width:100%;border:1px solid #e3e6f0;border-radius:12px;background:#fff;height:' + height + 'px';
  root.append(bar, iframe);
  const onReset = () => { iframe.src = nextSrc(); };
  reset.addEventListener('click', onReset);
  container.replaceChildren(root);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    reset.removeEventListener('click', onReset);
    iframe.src = 'about:blank';
    if (root.parentNode === container) container.replaceChildren();
  };
}
