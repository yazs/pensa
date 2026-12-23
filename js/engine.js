// The lesson engine: decides what plays next. It has no idea what the screen
// looks like; it just reports its state through onChange(snapshot).
//
// A session is a queue of items. Most items are lesson steps, in order.
// The engine also adds:
//   - "again" items: a prompt you missed, a few steps later
//   - "review" items with why: 'warmup': prompts missed in an earlier session
//   - a "sys" item: the teacher's warm-up announcement
//
// Each item is played as a list of segments: speak a line, think (your turn),
// or judge (Got it / Missed it). Pausing stops the current segment; resuming
// plays it again from its start.

import * as speech from './speech.js';
import { getSettings, getProgress, saveProgress } from './storage.js';
import { lessonIdOf } from './content.js';
import { SESSION_GAP_MS, RETRY_AFTER_STEPS, MAX_RETRIES, MAX_WARMUP } from './config.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// Segments whose lines show in the running transcript while they play.
const RUNNING_TAGS = new Set(['explain', 'intro', 'target']);

function gapAfter(seg, next) {
  if (!next) return 700;                 // end of a step: a short breath
  if (next.kind === 'think') return 150;
  if (next.kind === 'judge') return 250;
  if (seg.tag === 'student') return 500;
  return 400;
}

export class Engine {
  constructor({ course, lesson, lessons, onChange }) {
    this.course = course;
    this.lesson = lesson;
    this.lessons = lessons;
    this.onChange = onChange || (() => {});
    this.runId = 0;
    this.started = false;
    this.paused = false;
    this.blocked = false;
    this.done = false;
    this.segments = [];
    this.segIndex = 0;
    this.thinkLeft = null;
    this.timer = null;
    this.hintShown = false;
    this.hintPlaying = false;
    this.progress = getProgress(course.id);
    this.setupSession();
    this.loadItem();
  }

  // ---------- Session and queue ----------

  setupSession() {
    const p = this.progress;
    const now = Date.now();
    const prev = p.session;
    const sameSession = Boolean(prev) && now - (prev.lastActiveAt || 0) <= SESSION_GAP_MS;
    const canRestore = sameSession
      && prev.lessonId === this.lesson.id
      && !prev.done
      && Array.isArray(prev.queue) && prev.queue.length > 0
      && prev.pos < prev.queue.length
      && prev.queue.every((it) => this.stepOf(it));

    if (canRestore) {
      this.session = prev;
    } else {
      const id = sameSession ? prev.id : newId();
      const lp = p.lessons[this.lesson.id] || {};
      const startAt = lp.cursor ? (this.lesson.stepIndex.get(lp.cursor) ?? 0) : 0;
      const queue = [];
      if (!sameSession) {
        const warm = p.pool.filter((e) => e.session !== id && this.findPrompt(e.id)).slice(-MAX_WARMUP);
        if (warm.length && this.course.system?.warmup) queue.push({ type: 'sys', key: 'warmup' });
        for (const e of warm) queue.push({ type: 'review', ref: e.id, why: 'warmup' });
      }
      for (const st of this.lesson.steps.slice(startAt)) queue.push({ type: 'step', id: st.id });
      this.session = {
        id, lessonId: this.lesson.id, queue, pos: 0,
        got: 0, missed: 0, retries: {}, lastActiveAt: now, done: false,
      };
    }
    p.session = this.session;
    p.lastLessonId = this.lesson.id;
    saveProgress(this.course.id, p);
  }

  get item() {
    return this.session.queue[this.session.pos] || null;
  }

  lessonProgress() {
    const all = this.progress.lessons;
    return all[this.lesson.id] || (all[this.lesson.id] = { cursor: null, done: false });
  }

  findPrompt(id) {
    const lesson = this.lessons.get(lessonIdOf(id)) || this.lesson;
    const step = lesson?.stepById.get(id);
    return step && step.type === 'prompt' ? step : null;
  }

  stepOf(item) {
    if (!item) return null;
    if (item.type === 'step') return this.lesson.stepById.get(item.id) || null;
    if (item.type === 'review' || item.type === 'again') return this.findPrompt(item.ref);
    if (item.type === 'sys') {
      const line = this.course.system?.[item.key];
      return line ? { type: 'sys', line } : null;
    }
    return null;
  }

  kindOf(item) {
    if (!item) return null;
    if (item.type === 'review') return item.why === 'warmup' ? 'warmup' : 'review';
    if (item.type === 'again' || item.type === 'sys') return item.type;
    return this.stepOf(item)?.type || null;
  }

  // The prompt being asked right now (prompt, review and retry items).
  currentPrompt() {
    const item = this.item;
    if (!item) return null;
    if (item.type === 'review' || item.type === 'again') return this.findPrompt(item.ref);
    const step = this.stepOf(item);
    if (step?.type === 'prompt') return step;
    if (step?.type === 'review') return this.findPrompt(step.ref);
    return null;
  }

  buildSegments(item) {
    const speak = (line, tag) => ({ kind: 'speak', line, tag });
    const step = this.stepOf(item);
    if (!step) return [];
    if (item.type === 'sys') return [speak(step.line, 'intro')];
    if (item.type === 'again') return [speak(this.course.system.again, 'intro'), ...this.promptSegments(step, false)];
    if (item.type === 'review') return this.promptSegments(step, false);
    switch (step.type) {
      case 'explain':
        return step.lines.map((l) => speak(l, 'explain'));
      case 'repeat':
        return [
          ...(step.lines || []).map((l) => speak(l, 'explain')),
          speak(step.target, 'target'),
          { kind: 'think', tag: 'repeat' },
          speak(step.target, 'target2'),
        ];
      case 'prompt':
        return this.promptSegments(step, true);
      case 'review': {
        const ref = this.findPrompt(step.ref);
        return ref ? this.promptSegments(ref, false) : [];
      }
      default:
        return [];
    }
  }

  promptSegments(prompt, withStudent) {
    const segs = [
      { kind: 'speak', line: prompt.ask, tag: 'ask' },
      { kind: 'think', tag: 'think' },
    ];
    if (withStudent && prompt.student) {
      segs.push({ kind: 'speak', line: prompt.student.line, tag: 'student' });
      for (const l of prompt.student.feedback || []) segs.push({ kind: 'speak', line: l, tag: 'feedback' });
    }
    segs.push({ kind: 'speak', line: prompt.answer, tag: 'answer' });
    for (const l of prompt.after || []) segs.push({ kind: 'speak', line: l, tag: 'after' });
    segs.push({ kind: 'judge' });
    return segs;
  }

  loadItem() {
    const item = this.item;
    this.segments = item ? this.buildSegments(item) : [];
    this.segIndex = 0;
    this.thinkLeft = null;
    this.hintShown = false;
    this.hintPlaying = false;
    if (item?.type === 'step') {
      const lp = this.lessonProgress();
      lp.cursor = item.id;
      lp.at = this.lesson.stepIndex.get(item.id) ?? 0;
      lp.total = this.lesson.steps.length;
    }
  }

  touch() {
    this.session.lastActiveAt = Date.now();
    saveProgress(this.course.id, this.progress);
  }

  // ---------- Playing ----------

  emit() {
    this.onChange(this.snapshot());
  }

  thinkTotal(seg, settings = getSettings()) {
    const secs = seg.tag === 'repeat' ? Math.max(3, Math.round(settings.thinkSeconds * 0.6)) : settings.thinkSeconds;
    return secs * 1000;
  }

  runSegment() {
    clearTimeout(this.timer);
    this.hintPlaying = false;
    const run = ++this.runId;
    if (!this.started || this.paused || this.done) { this.emit(); return; }
    const seg = this.segments[this.segIndex];
    if (!seg) { this.nextItem(); return; }
    if (seg.kind === 'speak') this.runSpeak(seg, run);
    else if (seg.kind === 'think') this.runThink(seg, run);
    else this.emit(); // judge: wait for Got it / Missed it
  }

  async runSpeak(seg, run) {
    this.emit();
    await speech.settle();
    if (run !== this.runId) return;
    const result = await speech.say(seg.line, { course: this.course, settings: getSettings() });
    if (run !== this.runId) return;
    if (result === 'failed') { this.block(); return; }
    if (result === 'cancelled') return;
    await wait(gapAfter(seg, this.segments[this.segIndex + 1]));
    if (run !== this.runId) return;
    this.nextSeg();
  }

  runThink(seg, run) {
    const settings = getSettings();
    if (settings.thinkMode === 'tap') { this.emit(); return; } // waits for your tap
    const total = this.thinkTotal(seg, settings);
    if (this.thinkLeft == null || this.thinkLeft > total) this.thinkLeft = total;
    let last = performance.now();
    const tick = () => {
      if (run !== this.runId) return;
      const now = performance.now();
      this.thinkLeft -= now - last;
      last = now;
      if (this.thinkLeft <= 0) { this.nextSeg(); return; }
      this.emit();
      this.timer = setTimeout(tick, 100);
    };
    this.emit();
    this.timer = setTimeout(tick, 100);
  }

  nextSeg() {
    this.thinkLeft = null;
    this.segIndex += 1;
    this.runSegment();
  }

  goTo(pos) {
    speech.stop();
    clearTimeout(this.timer);
    this.session.pos = pos;
    this.started = true;
    this.paused = false;
    this.blocked = false;
    this.loadItem();
    this.touch();
    this.runSegment();
  }

  nextItem() {
    if (this.session.pos + 1 >= this.session.queue.length) { this.finish(); return; }
    this.goTo(this.session.pos + 1);
  }

  jump(index) {
    speech.stop();
    this.started = true;
    this.paused = false;
    this.blocked = false;
    this.segIndex = Math.max(0, Math.min(index, this.segments.length - 1));
    this.thinkLeft = null;
    this.runSegment();
  }

  block() {
    // Speech didn't start: usually the browser wants a fresh tap first.
    this.blocked = true;
    this.paused = true;
    this.runId += 1;
    clearTimeout(this.timer);
    this.emit();
  }

  finish() {
    speech.stop();
    clearTimeout(this.timer);
    this.runId += 1;
    this.done = true;
    this.paused = true;
    const lp = this.lessonProgress();
    lp.done = true;
    lp.cursor = null;
    lp.doneAt = Date.now();
    this.session.done = true;
    this.touch();
    this.emit();
  }

  // ---------- Controls (call these from taps and key presses) ----------

  start() {
    speech.unlock();
    this.started = true;
    this.paused = false;
    this.blocked = false;
    this.touch();
    this.runSegment();
  }

  pause() {
    if (!this.started || this.paused || this.done) return;
    this.paused = true;
    this.hintPlaying = false;
    this.runId += 1;
    clearTimeout(this.timer);
    speech.stop();
    this.touch();
    this.emit();
  }

  resume() {
    if (this.done) return;
    this.start();
  }

  togglePause() {
    if (!this.started || this.paused) this.resume();
    else this.pause();
  }

  // Tap on the stage, or the space bar.
  primary() {
    if (this.done) return;
    if (!this.started || this.paused) { this.resume(); return; }
    const seg = this.segments[this.segIndex];
    if (seg?.kind === 'think' && getSettings().thinkMode === 'tap' && !this.hintPlaying) {
      speech.unlock();
      this.nextSeg();
      return;
    }
    if (seg?.kind === 'judge') return; // choose Got it or Missed it
    this.pause();
  }

  answerNow() {
    if (this.done) return;
    speech.unlock();
    const at = this.segments.findIndex((s) => s.tag === 'answer' || s.tag === 'target2');
    if (at === -1) { // an explanation: skip ahead
      this.started = true;
      this.paused = false;
      this.nextItem();
      return;
    }
    if (this.segIndex < at) this.jump(at);
  }

  replay() {
    if (this.done) return;
    speech.unlock();
    const find = (tag) => this.segments.findIndex((s) => s.tag === tag);
    const ask = find('ask');
    const answer = find('answer');
    const target = find('target');
    if (ask >= 0) this.jump(this.segIndex >= answer ? answer : ask);
    else if (target >= 0) this.jump(target);
    else this.jump(0);
  }

  back() {
    if (this.done) return;
    speech.unlock();
    const s = this.session;
    if (s.pos > 0) { this.goTo(s.pos - 1); return; }
    const item = this.item;
    if (item?.type === 'step') {
      const i = this.lesson.stepIndex.get(item.id);
      if (i > 0) {
        s.queue.unshift({ type: 'step', id: this.lesson.steps[i - 1].id });
        this.goTo(0);
        return;
      }
    }
    this.jump(0);
  }

  async playHint() {
    const prompt = this.currentPrompt();
    const seg = this.segments[this.segIndex];
    if (!prompt?.hint || seg?.kind !== 'think' || this.done) return;
    speech.unlock();
    this.started = true;
    this.paused = false;
    this.blocked = false;
    const run = ++this.runId;   // freezes the countdown while the hint plays
    clearTimeout(this.timer);
    this.hintShown = true;
    this.hintPlaying = true;
    this.emit();
    await speech.settle();
    const result = await speech.say(prompt.hint, { course: this.course, settings: getSettings() });
    if (run !== this.runId) return;
    this.hintPlaying = false;
    if (result === 'failed') { this.block(); return; }
    this.runSegment(); // back to thinking; the countdown carries on where it was
  }

  judge(result) {
    if (this.done || this.segments[this.segIndex]?.kind !== 'judge') return;
    speech.unlock();
    const prompt = this.currentPrompt();
    if (!prompt) { this.nextItem(); return; }
    const p = this.progress;
    const s = this.session;
    const id = prompt.id;
    const stat = p.stats[id] || (p.stats[id] = { got: 0, missed: 0 });
    stat[result] += 1;
    stat.last = Date.now();
    s[result] += 1;

    if (result === 'missed') {
      s.retries[id] = (s.retries[id] || 0) + 1;
      if (s.retries[id] <= MAX_RETRIES) {
        const at = Math.min(s.pos + 1 + RETRY_AFTER_STEPS, s.queue.length);
        s.queue.splice(at, 0, { type: 'again', ref: id });
      }
      p.pool = p.pool.filter((e) => e.id !== id);
      p.pool.push({ id, lesson: lessonIdOf(id), session: s.id, at: Date.now() });
    } else {
      // Got it in a later session than the miss: it doesn't need reviewing any more.
      p.pool = p.pool.filter((e) => !(e.id === id && e.session !== s.id));
    }
    this.nextItem();
  }

  restart() {
    speech.unlock();
    speech.stop();
    clearTimeout(this.timer);
    this.lessonProgress().cursor = null;
    this.session.done = true;
    this.done = false;
    this.setupSession();
    this.loadItem();
    this.start();
  }

  // Carry on from any step of this lesson (the "Jump to" list). Retries still
  // waiting in the queue are dropped; missed prompts stay in the review pool.
  jumpToStep(stepId) {
    const i = this.lesson.stepIndex.get(stepId);
    if (i === undefined) return;
    speech.unlock();
    this.session.queue = this.lesson.steps.slice(i).map((st) => ({ type: 'step', id: st.id }));
    this.session.done = false;
    this.done = false;
    this.goTo(0);
  }

  // The lesson's sections, for the "Jump to" list: each explanation starts
  // one. Labelled with the words it introduces, else its first line in the
  // language being learned, else the teacher's first sentence.
  sections() {
    const tl = this.course.targetLang;
    const firstSentence = (text) => (text.match(/^.*?[.!?:](?=\s|$)/)?.[0] || text).replace(/:$/, '');
    const out = [];
    this.lesson.steps.forEach((step, index) => {
      if (step.type !== 'explain') return;
      const words = step.introduces || [];
      const native = step.lines.find((l) => l.role === 'native');
      let label;
      let lang = tl;
      if (words.some((w) => !w.startsWith('-'))) label = words.join(' · ');
      else if (native) label = native.text;
      else { label = firstSentence(step.lines[0]?.text || ''); lang = this.course.explainLang; }
      out.push({ id: step.id, index, label, lang });
    });
    return out;
  }

  destroy() {
    this.pause();
    this.runId += 1;
    clearTimeout(this.timer);
    speech.stop();
    this.touch();
  }

  // ---------- What the screen needs to know ----------

  snapshot() {
    const settings = getSettings();
    const item = this.item;
    const kind = this.kindOf(item);
    const seg = this.segments[this.segIndex];
    const prompt = this.currentPrompt();
    const answerAt = this.segments.findIndex((s) => s.tag === 'answer');
    const revealed = Boolean(prompt) && answerAt >= 0 && this.segIndex >= answerAt;

    let phase = 'listen';
    let speaker = null;
    if (this.hintPlaying) speaker = 'teacher';
    else if (seg?.kind === 'speak') speaker = seg.line.role;
    else if (seg?.kind === 'think') { phase = seg.tag === 'repeat' ? 'repeat' : 'think'; speaker = 'you'; }
    else if (seg?.kind === 'judge') phase = 'judge';

    const lines = [];
    for (let i = 0; i <= this.segIndex && i < this.segments.length; i++) {
      const s = this.segments[i];
      if (s.kind === 'speak' && RUNNING_TAGS.has(s.tag) && !lines.includes(s.line)) lines.push(s.line);
    }

    const studentSeg = this.segments.find((s) => s.tag === 'student');
    const step = item?.type === 'step' ? this.stepOf(item) : null;
    const status = this.done ? 'done'
      : !this.started ? 'ready'
      : this.blocked ? 'blocked'
      : this.paused ? 'paused'
      : 'playing';

    const lp = this.progress.lessons[this.lesson.id];
    const total = this.lesson.steps.length;
    const at = lp?.cursor ? (this.lesson.stepIndex.get(lp.cursor) ?? 0) : 0;
    const answerOrTarget = this.segments.findIndex((s) => s.tag === 'answer' || s.tag === 'target2');

    return {
      status,
      phase,
      speaker,
      kind,
      tapMode: settings.thinkMode === 'tap',
      countdown: seg?.kind === 'think' && settings.thinkMode === 'timer'
        ? { total: this.thinkTotal(seg, settings), left: Math.max(0, this.thinkLeft ?? this.thinkTotal(seg, settings)) }
        : null,
      lines,
      introduces: step?.type === 'explain' ? step.introduces || [] : [],
      transcript: revealed ? {
        ask: prompt.ask.text,
        answer: prompt.answer.text,
        accept: prompt.accept || [],
        student: studentSeg ? { text: prompt.student.line.text, correct: Boolean(prompt.student.correct) } : null,
      } : null,
      hint: prompt?.hint && seg?.kind === 'think' ? { text: prompt.hint.text, shown: this.hintShown, playing: this.hintPlaying } : null,
      canAnswerNow: answerOrTarget === -1 ? Boolean(item) : this.segIndex < answerOrTarget,
      answerLabel: answerOrTarget === -1 ? 'Skip' : 'Answer',
      progress: { at: this.done ? total : at, total, pct: this.done ? 1 : at / total },
      stats: { got: this.session.got, missed: this.session.missed },
      poolSize: this.progress.pool.length,
      lessonTitle: this.lesson.title,
    };
  }
}
