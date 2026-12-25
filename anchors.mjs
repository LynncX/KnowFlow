// 只建议候选页。页面上的图示、伪代码及实际讲解仍需学习者核对。
export function findSortPages(pages) {
  const result = { definition: null, exchange: null };
  let hasExample = false;
  for (const [index, page] of pages.entries()) {
    const text = page.normalize('NFKC').replace(/[\s\u200b]/gu, '');
    if (!text || /目录|主要内容|知识点汇总|排序算法的?比较|算法评价/.test(text.slice(0, 40))) continue;

    // “某算法不稳定”的结论不能代替定义，要求等值、次序和保持关系同时出现。
    if (!result.definition && /排序/.test(text) && /稳定性|稳定排序/.test(text)
        && /相等|相同|等值/.test(text) && /先后|相对(?:次序|顺序|位置)/.test(text)
        && /保持|不变|不改变|维持|保留/.test(text)) {
      result.definition = index + 1;
    }

    // 优先带具体轮次的讲解，其次接受描述最小项与区首互换的原理页或代码页。
    if (hasExample || !/(?:简单|直接)选择排序/.test(text) || !text.includes('最小')) continue;
    // “第二轮不交换”并不排除第一轮发生交换。单独去除否定表述和次数统计。
    const actions = text.replace(/(?:不|不做|无需|避免)(?:直接|进行)?(?:交换|互换|对换)|交换次数/g, '');
    if (!/交换|互换|对换|swap\(/i.test(actions)) continue;
    const example = /首轮|首趟|第[一1][轮趟]/.test(text);
    if (!example && !/区首|首项|首元素|第[一1i](?:项|个)|未排序|待排|交换到位|位置/.test(text)) continue;
    if (example || !result.exchange) result.exchange = index + 1;
    hasExample = example;
  }
  return result;
}
