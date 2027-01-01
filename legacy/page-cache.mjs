import { stat } from 'node:fs/promises';

function gone() {
  return Object.assign(new Error('原课件已删除或变化，请重新打开资料。'), { status: 410 });
}

// One cache per library. The renderer always outputs JPEG with fixed flags.
export function createPageCache({ pathOf, isCurrent, render, maxBytes = 32 * 1024 * 1024 }) {
  const images = new Map(), pending = new Map();
  let used = 0;

  async function version(item) {
    const file = await stat(pathOf(item), { bigint: true }).catch(() => null);
    if (!file?.isFile() || !isCurrent(item)) throw gone();
    return [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join('.');
  }
  function remove(key) {
    used -= images.get(key).bytes.length;
    images.delete(key);
  }
  function invalidate(id) {
    for (const [key, entry] of images) if (entry.id === id) remove(key);
    for (const [key, job] of pending) if (job.id === id) pending.delete(key);
  }
  async function get(item, page, size = 1400) {
    if (item.kind !== 'pdf' || !Number.isInteger(page) || page < 1 || page > item.pages.length) {
      throw Object.assign(new Error('页码无效。'), { status: 404 });
    }
    const source = await version(item);
    const key = [item.id, source, page, size].join(':');
    const hit = images.get(key);
    if (hit) {
      images.delete(key);
      images.set(key, hit);
      return hit.bytes;
    }
    const existing = pending.get(key);
    if (existing) return existing.result;

    const job = { id: item.id };
    pending.set(key, job);
    job.result = (async () => {
      try {
        const bytes = await render(pathOf(item), page, size);
        if (await version(item) !== source || pending.get(key) !== job) throw gone();
        if (bytes.length && bytes.length <= maxBytes) {
          while (used + bytes.length > maxBytes) remove(images.keys().next().value);
          images.set(key, { id: item.id, bytes });
          used += bytes.length;
        }
        return bytes;
      } catch (error) {
        if (pending.get(key) !== job || !isCurrent(item)) throw gone();
        throw error;
      } finally {
        if (pending.get(key) === job) pending.delete(key);
      }
    })();
    return job.result;
  }
  function clear() {
    pending.clear();
    images.clear();
    used = 0;
  }
  return { get, invalidate, clear };
}
