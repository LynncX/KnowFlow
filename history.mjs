import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Local, single-user store. Commit each mutation atomically, including simultaneous quiz submissions.
export async function openHistory(directory) {
  const path = join(directory, 'learning.json');
  let data;
  try { data = JSON.parse(await readFile(path, 'utf8')); }
  catch (e) {
    if (e.code !== 'ENOENT') throw e;
    data = { plans: [], questions: [], quizzes: [], attempts: [] };
  }
  let queue = Promise.resolve();
  function update(change) {
    const task = queue.then(async () => {
      const next = change(data);
      await writeFile(path + '.tmp', JSON.stringify(next), { mode: 0o600 });
      await rename(path + '.tmp', path);
      data = next;
    });
    queue = task.catch(() => {});
    return task;
  }

  async function add(group, fields) {
    const record = { ...fields, uuid: randomUUID(), createdAt: Date.now() };
    await update(previous => ({ ...previous, [group]: [record, ...previous[group]] }));
    return record;
  }
  async function attempt({ quizId, answers }) {
    const quiz = data.quizzes.find(item => item.uuid === quizId);
    if (!quiz?.questions) throw Object.assign(new Error('找不到指定测验。'), { status: 404 });
    if (!Array.isArray(answers) || answers.length !== quiz.questions.length ||
        answers.some(answer => !Number.isInteger(answer) || answer < 0 || answer >= 4)) {
      throw Object.assign(new Error('请为每道题选择一个有效选项。'), { status: 400 });
    }
    const score = answers.filter((answer, i) => answer === quiz.questions[i].answer).length;
    return add('attempts', { quizId, id: quiz.id, answers, score, total: answers.length });
  }

  function memory(ids) {
    const scope = new Set(ids);
    const related = entry => scope.has(entry.id);
    const questions = data.questions.filter(related).slice(0, 3).map(({ name, page, time, question, answer }) =>
      ({ name, page, time, question: question.slice(0, 150), answer: answer.slice(0, 350) }));
    const attempts = data.attempts.filter(related).slice(0, 3).map(({ quizId, answers, score, total }) => {
      const quiz = data.quizzes.find(item => item.uuid === quizId);
      return { name: quiz.name, page: quiz.page, time: quiz.time, score, total,
        missed: quiz.questions.flatMap((q, i) => answers[i] === q.answer ? [] : [{
          prompt: q.prompt.slice(0, 150), selected: q.options[answers[i]], correct: q.options[q.answer]
        }]) };
    });
    return { questions, attempts };
  }
  return { all: () => data, add, attempt, memory };
}
