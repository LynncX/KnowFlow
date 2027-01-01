import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { RATING, evaluateMemory, retrievability, scheduleReview } from '../legacy/fsrs.mjs';
import { makeServer } from '../server.mjs';

const DAY = 86_400_000;

test('FSRS-4.5 scheduler: stability growth, forgetting decay, lapse handling and due detection', () => {
  const t0 = Date.UTC(2026, 11, 25, 8, 0, 0);

  // First review: Again -> short re-practice (10 min), lapses = 1
  const sAgain = scheduleReview(null, RATING.AGAIN, t0);
  assert.equal(sAgain.intervalDays, 0);
  assert.equal(sAgain.lapses, 1);
  assert.equal(sAgain.nextReviewAt, t0 + 10 * 60_000);

  // First review: Hard -> 1 day independent re-check
  const sHard = scheduleReview(null, RATING.HARD, t0);
  assert.equal(sHard.intervalDays, 1);

  // Consecutive Good reviews grow stability & intervals monotonically
  const s1 = scheduleReview(null, RATING.GOOD, t0);
  assert.ok(s1.stability > 2 && s1.intervalDays >= 2);
  const t1 = t0 + Math.round(s1.intervalDays * DAY);
  const s2 = scheduleReview(s1, RATING.GOOD, t1);
  assert.ok(s2.stability > s1.stability, 'Stability must grow on successful spaced recall');
  assert.ok(s2.intervalDays > s1.intervalDays, 'Interval must grow after second Good recall');

  // Forgetting curve R(t, S) decays monotonically with elapsed days
  const r1 = retrievability(1, s2.stability);
  const r7 = retrievability(7, s2.stability);
  const r30 = retrievability(30, s2.stability);
  assert.ok(r1 > r7 && r7 > r30);

  // Overdue detection triggers after nextReviewAt
  const beforeDue = evaluateMemory(s2, t1 + DAY);
  assert.equal(beforeDue.isDue, false);
  const afterDue = evaluateMemory(s2, s2.nextReviewAt + 3 * DAY);
  assert.equal(afterDue.isDue, true);
  assert.ok(afterDue.overdueDays >= 3);

  // Lapse after mastery shrinks stability and resets to immediate re-practice
  const lapsed = scheduleReview(s2, RATING.AGAIN, s2.nextReviewAt + 2 * DAY);
  assert.ok(lapsed.stability < s2.stability);
  assert.equal(lapsed.lapses, 1);
  assert.equal(lapsed.intervalDays, 0);
});

test('Learner State machine, FSRS review loop, memory override, restart persistence & dual-profile falsification', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'knowflow-learner-'));
  const directory = join(temp, 'library');

  const capturedPayloads = [];
  const mockComplete = async (instruction, content, validate) => {
    const text = typeof content === 'string'
      ? content
      : content.filter(x => x.type === 'text').map(x => x.text).join('\n');
    capturedPayloads.push({ instruction, text });
    if (instruction.includes('单选题')) {
      return validate({
        questions: [
          { prompt: '堆排序建堆时，完全二叉树父节点与子节点下标满足什么关系？', options: ['2i 与 2i+1', 'i+1 与 i+2', 'i/3', '随机分配'], answer: 0, explanation: '顺序存储完全二叉树满足 2i 和 2i+1。' },
          { prompt: '小顶堆的堆顶元素具有什么性质？', options: ['最大', '最小', '中位数', '任意'], answer: 1, explanation: '小顶堆堆顶为最小值。' },
          { prompt: '堆排序的最坏时间复杂度是多少？', options: ['O(n)', 'O(n log n)', 'O(n^2)', 'O(log n)'], answer: 1, explanation: '堆排序最坏和平均均为 O(n log n)。' }
        ]
      });
    }
    return validate({
      steps: [{ anchor: 'a1', title: '按学习者状态定制的首选片段', reason: '依据当前档案的掌握状态与前置缺口推荐' }]
    });
  };

  let server;
  const boot = async () => {
    server = await makeServer({ directory, aiEnabled: true, complete: mockComplete });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return `http://127.0.0.1:${server.address().port}`;
  };

  try {
    let base = await boot();
    const request = (url, opts) => fetch(base + url, opts);
    const asJson = async (res, status = 200) => {
      const payload = await res.json();
      assert.equal(res.status, status, JSON.stringify(payload));
      return payload;
    };
    const post = (url, value) => request(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value)
    });

    // Upload structured course materials covering prerequisites & target concepts.
    const dsNotes = `# 第1章 二叉树
完全二叉树采用顺序存储时，节点 i 的左右孩子分别位于 2i 和 2i+1。理解二叉树是学习堆的基础。

# 第2章 堆排序
堆排序（Heapsort）利用大顶堆或小顶堆性质，先建堆再反复输出堆顶并向下调整，时间复杂度 O(n log n)。

# 第3章 复杂度分析
时间复杂度刻画输入规模增长时基本操作次数的上界。
`;
    const md = await asJson(await request('/api/media?name=' + encodeURIComponent('数据结构核心笔记.md') + '&series=' + encodeURIComponent('数据结构'), {
      method: 'POST', body: dsNotes
    }), 201);
    const chunksRes = await asJson(await request(`/api/media/${md.id}/chunks`));
    const treeChunk = chunksRes.chunks[0];
    const heapChunk = chunksRes.chunks[1];

    const t0 = Date.UTC(2026, 11, 25, 10, 0, 0);

    // 1. Semantic boundaries: view != mastered, skip != mastered, single answer != mastered.
    const viewRes = await asJson(await post('/api/learner/events', {
      learnerId: 'alice',
      eventType: 'view',
      materialId: md.id,
      chunkId: treeChunk.id,
      conceptName: '二叉树',
      now: t0
    }));
    assert.equal(viewRes.updatedStates[0].status, 'unknown');
    assert.ok(viewRes.updatedStates[0].masteryScore <= 15);

    const skipRes = await asJson(await post('/api/learner/events', {
      learnerId: 'alice',
      eventType: 'skip',
      materialId: md.id,
      chunkId: treeChunk.id,
      conceptName: '二叉树',
      now: t0 + 1000
    }));
    assert.equal(skipRes.updatedStates[0].status, 'skipped');
    assert.match(skipRes.updatedStates[0].lastEvidence, /自行跳过/);

    // Assisted correct (with hint) -> learning, NOT mastered.
    const hintCorrect = await asJson(await post('/api/learner/events', {
      learnerId: 'alice',
      eventType: 'attempt',
      materialId: md.id,
      chunkId: treeChunk.id,
      conceptName: '二叉树',
      correct: true,
      usedHint: true,
      now: t0 + 2000
    }));
    assert.equal(hintCorrect.updatedStates[0].status, 'learning');

    // First independent correct -> still learning (preliminary evidence only).
    const firstInd = await asJson(await post('/api/learner/events', {
      learnerId: 'alice',
      eventType: 'attempt',
      materialId: md.id,
      chunkId: treeChunk.id,
      conceptName: '二叉树',
      correct: true,
      usedHint: false,
      now: t0 + DAY
    }));
    assert.equal(firstInd.updatedStates[0].status, 'learning');
    assert.equal(firstInd.nextAction.action, 'advance_concept');
    assert.equal(firstInd.nextAction.targetConcept.name, '堆排序');

    // Second independent spaced recall 4 days later -> stability >= 5 & independentCorrect >= 2 -> mastered!
    const secondInd = await asJson(await post('/api/learner/events', {
      learnerId: 'alice',
      eventType: 'review',
      materialId: md.id,
      chunkId: treeChunk.id,
      conceptName: '二叉树',
      rating: RATING.GOOD,
      now: t0 + 5 * DAY
    }));
    assert.equal(secondInd.updatedStates[0].status, 'mastered');
    assert.ok(secondInd.updatedStates[0].fsrs.stability >= 5);

    // 2. End-to-end /api/quiz -> /api/attempt -> review queue -> FSRS submission loop.
    const quiz = await asJson(await post('/api/quiz', {
      id: md.id,
      section: heapChunk.section,
      learnerId: 'bob'
    }));
    assert.equal(quiz.questions.length, 3);

    // Bob misses Q1 & Q2 on Heapsort while having unknown prerequisite "二叉树" -> triggers prerequisite remediation!
    const attempt = await asJson(await post('/api/attempt', {
      quizId: quiz.uuid,
      answers: [2, 0, 1], // Q1 wrong, Q2 wrong, Q3 right
      learnerId: 'bob',
      now: t0
    }));
    assert.equal(attempt.score, 1);
    assert.ok(attempt.learningUpdate.updatedStates.length >= 1);
    assert.equal(attempt.learningUpdate.nextAction.action, 'review_prerequisite');
    assert.equal(attempt.learningUpdate.nextAction.targetConcept.name, '二叉树');
    assert.equal(attempt.learningUpdate.nextAction.evidence.chunkId, treeChunk.id);

    // Review queue immediately surfaces Bob's missed Heapsort cards with source locators.
    const queueNow = await asJson(await request(`/api/learner/review-queue?learnerId=bob&now=${t0 + 15 * 60_000}`));
    assert.ok(queueNow.totalDue >= 1);
    const dueCard = queueNow.items[0];
    assert.equal(dueCard.materialId, md.id);
    assert.ok(dueCard.misconception.length > 0);

    // Bob reviews the card and answers correctly (Good) -> scheduled into future.
    const reviewSubmit = await asJson(await post('/api/learner/review-queue/submit', {
      learnerId: 'bob',
      cardId: dueCard.cardId,
      rating: RATING.GOOD,
      now: t0 + 20 * 60_000
    }));
    assert.ok(reviewSubmit.schedule.intervalDays >= 1);
    assert.ok(reviewSubmit.schedule.nextReviewAt > t0 + 20 * 60_000);

    // Advance clock past nextReviewAt -> card automatically reappears as due with lower retrievability.
    const futureNow = reviewSubmit.schedule.nextReviewAt + 2 * DAY;
    const queueFuture = await asJson(await request(`/api/learner/review-queue?learnerId=bob&now=${futureNow}`));
    assert.ok(queueFuture.items.some(c => c.cardId === dueCard.cardId && c.isDue));

    // 3. Dual/Tri-profile falsification test (same materials, same goal -> substantively different source-anchored paths).
    // Seed Charlie: exposed a specific misconception on 堆排序 while prerequisite 二叉树 is still unknown.
    await asJson(await post('/api/learner/events', {
      learnerId: 'charlie',
      eventType: 'attempt',
      materialId: md.id,
      chunkId: heapChunk.id,
      conceptName: '堆排序',
      correct: false,
      misconception: '混淆大顶堆与小顶堆的向下调整方向',
      now: t0
    }));

    const freshPlan = await asJson(await request(
      `/api/learner/recommend?learnerId=fresh_user&goal=${encodeURIComponent('学习堆排序和建堆过程')}&now=${t0}`
    ));
    const charliePlan = await asJson(await request(
      `/api/learner/recommend?learnerId=charlie&goal=${encodeURIComponent('学习堆排序和建堆过程')}&now=${t0}`
    ));

    // Fresh user starts directly with new_learning on 堆排序 (with gentle warning about 二叉树).
    assert.equal(freshPlan.steps[0].category, 'new_learning');
    assert.equal(freshPlan.steps[0].conceptName, '堆排序');
    assert.ok(freshPlan.warnings.some(w => w.includes('二叉树')));

    // Charlie (who exposed a misconception on 堆排序 & lacks 二叉树) is routed to prerequisite_remediation on 二叉树 first!
    assert.equal(charliePlan.steps[0].category, 'prerequisite_remediation');
    assert.equal(charliePlan.steps[0].conceptName, '二叉树');
    assert.equal(charliePlan.steps[0].section, treeChunk.section);
    assert.ok(charliePlan.steps.some(s => s.category === 'misconception_remediation' && s.conceptName === '堆排序'));

    // Mastered user (Alice, who mastered 二叉树; let's also master 堆排序 for Alice) skips 堆排序 instead of repeating basics.
    await asJson(await post('/api/learner/events', {
      learnerId: 'alice', eventType: 'attempt', materialId: md.id, chunkId: heapChunk.id,
      conceptName: '堆排序', rating: RATING.GOOD, now: t0
    }));
    await asJson(await post('/api/learner/events', {
      learnerId: 'alice', eventType: 'review', materialId: md.id, chunkId: heapChunk.id,
      conceptName: '堆排序', rating: RATING.GOOD, now: t0 + 4 * DAY
    }));
    const alicePlan = await asJson(await request(
      `/api/learner/recommend?learnerId=alice&goal=${encodeURIComponent('学习堆排序')}&now=${t0 + 5 * DAY}`
    ));
    assert.ok(alicePlan.skippedMastered.some(s => s.conceptName === '堆排序'));

    // 4. Verify /api/plan injects structured learnerState into LLM prompt (distinct per learnerId).
    capturedPayloads.length = 0;
    const llmCharlie = await asJson(await post('/api/plan', {
      ids: [md.id],
      goal: '学习堆排序和建堆过程',
      learnerId: 'charlie'
    }));
    assert.ok(llmCharlie.adaptiveGuidance.misconceptions.length >= 1);
    assert.match(capturedPayloads[0].text, /learnerState/);
    assert.match(capturedPayloads[0].text, /prerequisite_remediation/);

    // 5. User memory override: add userNote & exclude from recommendation.
    const charlieState = await asJson(await request(`/api/learner/state?learnerId=charlie&now=${t0}`));
    const heapConcept = charlieState.concepts.find(c => c.conceptName === '堆排序');
    assert.ok(heapConcept);
    const overridden = await asJson(await post(`/api/learner/memory/${encodeURIComponent(heapConcept.conceptId)}`, {
      learnerId: 'charlie',
      userNote: '当时只是看反了大小顶堆定义，其实会建堆。',
      excludeFromRecommendation: true,
      now: t0 + 5000
    }));
    assert.equal(overridden.excludeFromRecommendation, true);
    assert.match(overridden.userNote, /大小顶堆/);

    const charliePlanAfterExclude = await asJson(await request(
      `/api/learner/recommend?learnerId=charlie&goal=${encodeURIComponent('学习堆排序')}&now=${t0 + 6000}`
    ));
    assert.ok(!charliePlanAfterExclude.steps.some(s => s.category === 'misconception_remediation' && s.conceptName === '堆排序'));

    // 6. Restart server and verify all learner states, events & review cards persist in SQLite.
    await new Promise(resolve => server.close(resolve));
    base = await boot();
    const aliceAfterRestart = await asJson(await request(`/api/learner/state?learnerId=alice&now=${t0 + 5 * DAY}`));
    assert.equal(aliceAfterRestart.summary.mastered, 2);
    const charlieEvents = await asJson(await request('/api/learner/events?learnerId=charlie&limit=20'));
    assert.ok(charlieEvents.events.some(e => e.event_type === 'override'));
    assert.ok(charlieEvents.events.some(e => e.event_type === 'attempt'));
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(temp, { recursive: true, force: true });
  }
});
