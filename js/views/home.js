// Course home: where you left off, and the list of lessons.
import { h, icon, setIcon } from '../dom.js';
import { isAvailable, lessonMeta } from '../content.js';
import { getProgress } from '../storage.js';
import * as speech from '../speech.js';
import * as offline from '../offline.js';

function lessonState(meta, progress) {
  if (!isAvailable(meta)) return 'soon';
  const lp = progress.lessons[meta.id];
  if (lp?.cursor) return 'started';
  if (lp?.done) return 'done';
  return 'new';
}

function lessonPct(meta, progress) {
  const lp = progress.lessons[meta.id];
  if (!lp?.cursor || !lp.total) return 0;
  return Math.round((lp.at / lp.total) * 100);
}

// What the big button should open.
function pickContinue(course, progress) {
  const last = progress.lastLessonId && lessonMeta(course, progress.lastLessonId);
  if (last && lessonState(last, progress) === 'started') return { meta: last, verb: 'Continue lesson' };
  const next = course.lessonList.find((l) => ['new', 'started'].includes(lessonState(l, progress)));
  if (next) return { meta: next, verb: lessonState(next, progress) === 'started' ? 'Continue lesson' : 'Start lesson' };
  const fallback = last || course.lessonList.find(isAvailable);
  return fallback ? { meta: fallback, verb: 'Do it again', allDone: true } : null;
}

function openLesson(meta, progress) {
  // This tap is what allows the browser to speak, so unlock sound right now.
  speech.unlock();
  if (lessonState(meta, progress) === 'done'
    && !confirm(`Start lesson ${meta.number} again from the beginning?`)) return;
  location.hash = `#/lesson/${meta.id}`;
}

// ---------- Saving a lesson for offline ----------

const SAVE_PROBLEMS = {
  offline: 'Couldn’t finish saving. Check your connection, then tap to carry on',
  full: 'Not enough space on this device',
};
const megabytes = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;
const minutes = (meta) => `About ${meta.minutes} minutes`;

// The round button beside a lesson: save, saving (tap to stop), saved (tap to
// remove). `note` is the small line under the lesson's title.
function saveButton(course, meta, note) {
  let state = null;
  let problem = null;
  const btn = h('button', { class: 'save-btn', type: 'button', onclick: onTap });

  function show(next) {
    state = next || { state: 'none' };
    btn.dataset.state = state.state;
    const name = `lesson ${meta.number}, ${meta.title}`;
    if (state.state === 'saving') {
      btn.style.setProperty('--pct', `${state.pct}%`);
      setIcon(btn, 'stop');
      btn.setAttribute('aria-label', `Stop saving ${name}`);
      note.textContent = `Saving… ${state.pct}%`;
      return;
    }
    setIcon(btn, 'download');
    const saved = state.state === 'saved';
    btn.setAttribute('aria-label', saved ? `Remove the saved copy of ${name}` : `Save ${name} for offline`);
    btn.title = saved ? 'Saved. Tap to remove' : 'Save for offline';
    note.textContent = saved ? `${meta.minutes} min · Saved, ${megabytes(state.bytes)}`
      : problem ? problem
      : state.state === 'partial' ? `${meta.minutes} min · Not fully saved yet`
      : minutes(meta);
  }

  async function onTap() {
    if (state?.state === 'saving') { offline.stopSaving(course, meta.id); return; }
    if (state?.state === 'saved') {
      if (confirm(`Remove lesson ${meta.number} from this device? You can save it again any time. Your progress stays.`)) {
        await offline.remove(course, meta.id);
      }
      return;
    }
    problem = null;
    const result = await offline.save(course, meta.id);
    problem = SAVE_PROBLEMS[result] || null;
    if (problem) show(state?.state === 'saving' ? { state: 'partial' } : state);
  }

  show(null);
  return { btn, show, lessonId: meta.id };
}

export function renderHome(root, course, { courses = [], onSwitchCourse } = {}) {
  document.title = 'Pensa';
  const progress = getProgress(course.id);
  const pick = pickContinue(course, progress);

  let hero = null;
  if (pick) {
    const { meta, verb } = pick;
    const pct = lessonPct(meta, progress);
    const state = lessonState(meta, progress);
    hero = h('div', { class: 'continue' },
      h('p', { class: 'continue-where' }, `${meta.unitTitle}, lesson ${meta.number}`),
      h('h1', { class: 'continue-title' }, meta.title),
      meta.summary ? h('p', { class: 'continue-summary' }, meta.summary) : null,
      state === 'started'
        ? h('div', { class: 'continue-progress' },
          h('div', { class: 'meter', role: 'progressbar', 'aria-label': 'Lesson progress', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' },
            h('span', { class: 'meter-fill', style: `width:${pct}%` })),
          h('span', { class: 'continue-pct' }, `${pct}%`))
        : h('p', { class: 'continue-time' }, `About ${meta.minutes} minutes`),
      h('button', { class: 'btn primary big', type: 'button', onclick: () => openLesson(meta, progress) },
        icon('play', { size: 22 }), h('span', {}, verb)),
    );
  }

  const missed = progress.pool.length;
  const poolNote = missed
    ? h('p', { class: 'pool-note' },
      missed === 1
        ? 'One phrase you missed will come back as a warm-up at the start of your next session.'
        : `${missed} phrases you missed will come back as a warm-up at the start of your next session.`)
    : null;

  const saveButtons = [];

  const units = course.units.map((unit, ui) => h('section', { class: 'unit' },
    h('h2', { class: 'unit-title' }, unit.title, unit.subtitle ? h('span', { class: 'unit-sub' }, unit.subtitle) : null),
    h('ol', { class: 'lesson-list' },
      course.lessonList.filter((l) => l.unitIndex === ui).map((meta) => {
        const state = lessonState(meta, progress);
        const pct = lessonPct(meta, progress);
        const status = state === 'done' ? h('span', { class: 'lesson-status done' }, icon('check', { size: 20, label: 'Done' }))
          : state === 'started' ? h('span', { class: 'lesson-status' }, `${pct}%`)
          : state === 'soon' ? h('span', { class: 'lesson-status soon' }, 'Soon')
          : null;
        const note = h('span', { class: 'lesson-meta' }, state === 'soon' ? 'Coming soon' : minutes(meta));
        const save = offline.supported && state !== 'soon' ? saveButton(course, meta, note) : null;
        if (save) saveButtons.push(save);
        return h('li', { class: 'lesson-item' },
          h('button', {
            class: 'lesson-row', type: 'button', dataset: { state },
            disabled: state === 'soon',
            onclick: () => openLesson(meta, progress),
          },
          h('span', { class: 'lesson-num', 'aria-hidden': 'true' }, String(meta.number)),
          h('span', { class: 'lesson-text' },
            h('span', { class: 'lesson-title' },
              /^lesson\b/i.test(meta.title) ? null : h('span', { class: 'visually-hidden' }, `Lesson ${meta.number}: `),
              meta.title),
            note),
          status),
          save?.btn);
      })),
  ));

  // Language switcher (only when there's more than one course).
  const switcher = courses.length > 1
    ? h('div', { class: 'segmented course-switch', role: 'radiogroup', 'aria-label': 'Language you’re learning' },
      courses.map((c) => h('button', {
        type: 'button', role: 'radio', 'aria-checked': String(c.id === course.id),
        onclick: () => { if (c.id !== course.id) onSwitchCourse?.(c.id); },
      }, c.title)))
    : null;

  const screen = h('section', { class: 'screen home' },
    h('header', { class: 'home-top' },
      h('div', { class: 'brand' },
        h('span', { class: 'brand-mark', 'aria-hidden': 'true' }),
        h('span', { class: 'brand-name' }, 'Pensa'),
        switcher ? null : h('span', { class: 'brand-course' }, course.title)),
      h('a', { class: 'icon-btn', href: '#/settings', 'aria-label': 'Settings' }, icon('sliders'))),
    h('div', { class: 'home-body' },
      switcher,
      hero,
      poolNote,
      units,
      h('section', { class: 'howto' },
        h('h2', {}, 'How it works'),
        h('p', {}, `Your teacher explains one small piece of ${course.title} at a time, then asks you to say something with it. Pause, work it out, and say it out loud. Then listen to the answer and say whether you got it.`),
        h('p', {}, 'Nothing to memorize. Everything you need has already been explained. Use headphones if you can, and find a place where you can talk.'),
        offline.supported
          ? h('p', {}, 'Going somewhere without internet? Tap the arrow next to a lesson first to save it on this device.')
          : null),
    ),
  );
  root.append(screen);

  // Fill in the save buttons, and keep them up to date while saving. Storage
  // is only read again when a save starts or ends, not on every file.
  let busy = '';
  async function refreshSaved() {
    const running = saveButtons.filter((b) => offline.saving(course, b.lessonId));
    running.forEach((b) => b.show(offline.saving(course, b.lessonId)));
    const now = running.map((b) => b.lessonId).join();
    if (now && now === busy) return;
    busy = now;
    const saved = await offline.status(course);
    saveButtons.forEach((b) => b.show(offline.saving(course, b.lessonId) || saved.get(b.lessonId)));
  }
  if (!saveButtons.length) return () => {};
  refreshSaved().catch((err) => console.warn(err));
  return offline.onChange(() => refreshSaved().catch((err) => console.warn(err)));
}
