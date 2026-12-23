// The lesson player screen.
import { h, icon, setIcon } from '../dom.js';
import { Engine } from '../engine.js';
import * as speech from '../speech.js';
import { loadLessonWithDeps, lessonMeta, nextLessonMeta, isAvailable, linesOf } from '../content.js';
import { getSettings, updateSettings, getProgress } from '../storage.js';

const KIND_TAGS = {
  review: 'Review',
  again: 'One more try',
  warmup: 'From last time',
  repeat: 'Repeat after me',
};

const RING_C = 2 * Math.PI * 46;

export async function renderPlayer(root, course, lessonId) {
  const meta = lessonMeta(course, lessonId);
  if (!isAvailable(meta)) { location.hash = '#/'; return () => {}; }

  const missedIds = getProgress(course.id).pool.map((e) => e.id);
  const { lesson, lessons } = await loadLessonWithDeps(course, lessonId, missedIds);
  await speech.initVoices();
  document.title = `${lesson.title} · Pensa`;

  const tl = course.targetLang; // the language being learned, e.g. "fr" or "sv"
  const SPEAKER_NAMES = {
    teacher: 'Teacher',
    native: `${course.title} voice`,
    student: 'Another student',
  };

  // If this browser has no voice for the language, it quietly reads it with
  // an English voice. Say so plainly, and point to the fix. Recorded lines
  // don't need a browser voice, so only lines without a recording count.
  const needsBrowserVoice = linesOf(lesson.steps)
    .some((line) => line.lang === tl && !speech.recordingFor(line, course));
  const voiceWarning = h('p', { class: 'voice-warning', role: 'status' });
  function checkVoice() {
    const missing = needsBrowserVoice && speech.hasSpeech && !speech.hasVoiceFor(course.locales[tl]);
    voiceWarning.hidden = !missing;
    if (missing) {
      voiceWarning.replaceChildren(
        h('strong', {}, `This browser has no ${course.title} voice.`), ' ',
        `${course.title} words are being read by an English voice instead. `,
        h('a', { href: '#/settings' }, 'How to add one'));
    }
  }
  checkVoice();
  const offVoices = speech.onVoicesChanged(checkVoice);

  // ---------- Build the screen ----------
  const meter = h('span', { class: 'meter-fill' });
  const textToggle = h('button', { class: 'icon-btn text-toggle', type: 'button', 'aria-label': 'Show text', 'aria-pressed': 'false', title: 'Show text (T)' }, icon('text'));
  const jumpBtn = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Jump to a part of the lesson', 'aria-haspopup': 'dialog', title: 'Jump to (J)' }, icon('list'));
  const topbar = h('header', { class: 'topbar' },
    h('a', { class: 'icon-btn', href: '#/', 'aria-label': 'Back to course' }, icon('chevron')),
    h('div', { class: 'topbar-mid' },
      h('p', { class: 'topbar-title' }, `Lesson ${meta.number}: ${lesson.title}`),
      h('div', { class: 'meter', role: 'progressbar', 'aria-label': 'Lesson progress', 'aria-valuemin': '0', 'aria-valuemax': '100' }, meter),
    ),
    jumpBtn,
    textToggle,
  );

  // "Jump to": the lesson's sections, to carry on from any of them.
  const jumpList = h('ol', { class: 'jump-list' });
  const jumpClose = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close' }, icon('cross'));
  const jumpDialog = h('dialog', { class: 'jump-sheet', 'aria-labelledby': 'jump-title' },
    h('div', { class: 'jump-head' },
      h('div', {},
        h('h2', { class: 'jump-title', id: 'jump-title' }, 'Jump to'),
        h('p', { class: 'jump-sub' }, 'Each part starts with something new. Tap one to carry on from there.')),
      jumpClose),
    jumpList);

  const ringFill = svgEl('circle', { class: 'ring-fill', cx: 50, cy: 50, r: 46, 'stroke-dasharray': RING_C.toFixed(2) });
  const ring = svgEl('svg', { class: 'ring', viewBox: '0 0 100 100', 'aria-hidden': 'true' },
    svgEl('circle', { class: 'ring-track', cx: 50, cy: 50, r: 46 }), ringFill);
  const orbCore = h('span', { class: 'orb-core' });
  const orb = h('div', { class: 'orb', 'aria-hidden': 'true' }, h('span', { class: 'orb-pulse' }), ring, orbCore);

  const tag = h('p', { class: 'stage-tag' });
  const cue = h('h1', { class: 'cue', 'aria-live': 'polite' });
  const sub = h('p', { class: 'sub' });
  const transcript = h('div', { class: 'transcript', 'aria-live': 'polite' });
  const hintBtn = h('button', { class: 'hint-btn', type: 'button', title: 'Hint (H)' }, icon('hint', { size: 20 }), h('span', {}, 'Hint'));
  const hintText = h('p', { class: 'hint-text' });
  const missBtn = h('button', { class: 'judge-btn miss', type: 'button', title: 'Missed it (M)' }, icon('cross'), h('span', {}, 'Missed it'));
  const gotBtn = h('button', { class: 'judge-btn got', type: 'button', title: 'Got it (G)' }, icon('check'), h('span', {}, 'Got it'));
  const judge = h('div', { class: 'judge' }, missBtn, gotBtn);
  const finish = h('div', { class: 'finish' });

  const stageInner = h('div', { class: 'stage-inner' }, tag, orb, cue, sub, h('div', { class: 'hint-wrap' }, hintBtn, hintText), transcript, judge);
  const stage = h('main', { class: 'stage' }, voiceWarning, stageInner, finish);

  const dockBtn = (act, iconName, label, key) => h('button', { class: 'dock-btn', type: 'button', dataset: { act }, title: `${label} (${key})` },
    icon(iconName), h('span', { class: 'dock-label' }, label));
  const backBtn = dockBtn('back', 'back', 'Back', '←');
  const replayBtn = dockBtn('replay', 'replay', 'Replay', 'R');
  const mainBtn = h('button', { class: 'dock-main', type: 'button', dataset: { act: 'toggle' }, 'aria-label': 'Play', title: 'Pause or play (space)' }, icon('play', { size: 30 }));
  const answerBtn = dockBtn('answer', 'forward', 'Answer', '→');
  const speedValue = h('b', { class: 'speed-value' });
  const speedBtn = h('button', { class: 'dock-btn speed', type: 'button', dataset: { act: 'speed' }, title: 'Speed' }, speedValue, h('span', { class: 'dock-label' }, 'Speed'));
  const dock = h('footer', { class: 'dock' }, backBtn, replayBtn, mainBtn, answerBtn, speedBtn);

  const screen = h('section', { class: 'screen player' }, topbar, stage, dock, jumpDialog);
  root.append(screen);

  // ---------- Engine ----------
  let last = null;
  const engine = new Engine({ course, lesson, lessons, onChange: render });

  // ---------- Events ----------
  stage.addEventListener('click', (e) => {
    if (e.target.closest('button, a, .voice-warning')) return;
    engine.primary();
  });
  hintBtn.addEventListener('click', () => engine.playHint());
  gotBtn.addEventListener('click', () => engine.judge('got'));
  missBtn.addEventListener('click', () => engine.judge('missed'));
  dock.addEventListener('click', (e) => {
    const act = e.target.closest('button')?.dataset.act;
    if (act === 'toggle') engine.togglePause();
    else if (act === 'back') engine.back();
    else if (act === 'replay') engine.replay();
    else if (act === 'answer') engine.answerNow();
    else if (act === 'speed') toggleSpeed();
  });
  textToggle.addEventListener('click', toggleText);
  jumpBtn.addEventListener('click', openJump);
  jumpClose.addEventListener('click', () => jumpDialog.close());
  // A tap on the dimmed backdrop (outside the panel) closes it too.
  jumpDialog.addEventListener('click', (e) => { if (e.target === jumpDialog) jumpDialog.close(); });

  let resumeAfterJump = false;
  jumpDialog.addEventListener('close', () => {
    if (resumeAfterJump) engine.resume();
    resumeAfterJump = false;
  });

  function openJump() {
    if (jumpDialog.open) return;
    resumeAfterJump = last?.status === 'playing';
    engine.pause();
    const sections = engine.sections();
    const at = last?.status === 'done' ? Infinity : (last?.progress.at ?? 0);
    let here = 0;
    sections.forEach((s, i) => { if (s.index <= at) here = i; });
    jumpList.replaceChildren(...sections.map((s, i) => h('li', {},
      h('button', {
        class: 'jump-row', type: 'button', 'aria-current': i === here ? 'step' : null,
        onclick: () => {
          resumeAfterJump = false;
          jumpDialog.close();
          engine.jumpToStep(s.id);
        },
      },
      h('span', { class: 'jump-num' }, String(i + 1)),
      h('span', { class: `jump-label${s.lang === tl ? ' tl' : ''}`, lang: s.lang }, s.label),
      i === here ? h('span', { class: 'jump-here' }, 'You’re here') : null))));
    jumpDialog.showModal();
    jumpList.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
  }

  function toggleSpeed() {
    const s = getSettings();
    updateSettings({ speed: s.speed === 1 ? 0.75 : 1 });
    if (last) render(last);
  }

  function toggleText() {
    updateSettings({ showText: !getSettings().showText });
    if (last) render(last);
  }

  function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (jumpDialog.open) return; // the list handles its own keys (Esc closes it)
    if (e.target.closest?.('input, select, textarea')) return;
    const k = e.key;
    if (k === ' ' || k === 'Spacebar') { e.preventDefault(); engine.primary(); }
    else if (k === 'ArrowRight') { e.preventDefault(); engine.answerNow(); }
    else if (k === 'ArrowLeft') { e.preventDefault(); engine.back(); }
    else if (k === 'r' || k === 'R') engine.replay();
    else if (k === 'g' || k === 'G') engine.judge('got');
    else if (k === 'm' || k === 'M') engine.judge('missed');
    else if (k === 'h' || k === 'H') engine.playHint();
    else if (k === 't' || k === 'T') toggleText();
    else if (k === 'j' || k === 'J') openJump();
  }
  // Stop the space bar from also "clicking" whichever button has focus.
  function onKeyUp(e) {
    if ((e.key === ' ' || e.key === 'Spacebar') && e.target.closest?.('button')) e.preventDefault();
  }
  function onVisibility() {
    if (document.hidden) engine.pause();
  }
  document.addEventListener('keydown', onKey);
  document.addEventListener('keyup', onKeyUp);
  document.addEventListener('visibilitychange', onVisibility);

  // Keep the screen awake while a lesson plays (browser voices stop when the phone locks).
  let wakeLock = null;
  let wakeBusy = false;
  async function syncWakeLock(playing) {
    if (!('wakeLock' in navigator) || wakeBusy) return;
    wakeBusy = true;
    try {
      if (playing && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } else if (!playing && wakeLock) {
        const lock = wakeLock;
        wakeLock = null;
        await lock.release();
      }
    } catch { wakeLock = null; }
    wakeBusy = false;
  }

  // ---------- Render ----------
  function render(snap) {
    last = snap;
    const settings = getSettings();
    const playing = snap.status === 'playing';
    screen.dataset.status = snap.status;
    screen.dataset.phase = snap.phase;
    screen.dataset.speaker = playing ? (snap.speaker || 'none') : 'none';
    screen.dataset.text = settings.showText ? 'on' : 'off';
    syncWakeLock(playing);
    stageInner.hidden = snap.status === 'done';

    // Top bar
    const pct = Math.round(snap.progress.pct * 100);
    meter.style.width = `${pct}%`;
    meter.parentElement.setAttribute('aria-valuenow', String(pct));
    textToggle.setAttribute('aria-pressed', String(settings.showText));

    // Dock
    setIcon(mainBtn, playing ? 'pause' : 'play');
    mainBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    answerBtn.querySelector('.dock-label').textContent = snap.answerLabel;
    answerBtn.title = `${snap.answerLabel} (→)`;
    answerBtn.disabled = !snap.canAnswerNow || snap.status === 'done';
    backBtn.disabled = snap.status === 'done';
    replayBtn.disabled = snap.status === 'done';
    mainBtn.disabled = snap.status === 'done';
    speedValue.textContent = settings.speed === 1 ? '1×' : '0.75×';
    speedBtn.setAttribute('aria-label', `Speed ${speedValue.textContent}. Tap to change.`);

    if (snap.status === 'done') { renderFinish(snap); return; }
    finish.replaceChildren();

    // Stage tag
    let tagText = KIND_TAGS[snap.kind] || '';
    if (snap.kind === 'explain' && snap.introduces.length) tagText = 'New';
    tag.textContent = tagText;
    tag.hidden = !tagText;

    // Orb, cue and sub line
    ring.classList.toggle('on', Boolean(snap.countdown) && playing);
    if (snap.countdown) {
      const frac = snap.countdown.left / snap.countdown.total;
      ringFill.setAttribute('stroke-dashoffset', (RING_C * (1 - frac)).toFixed(2));
    }

    let cueText = '';
    let subText = '';
    let core = null;
    if (snap.status === 'ready') {
      cueText = 'Ready when you are';
      subText = 'Find a spot where you can speak out loud, then tap to start.';
      core = 'play';
    } else if (snap.status === 'blocked') {
      cueText = speech.hasSpeech ? 'Tap to turn on sound' : 'This browser can’t speak';
      subText = speech.hasSpeech
        ? 'Your browser needs a tap before it can play voices.'
        : 'Try Chrome or Safari, or check that speech is allowed.';
      core = 'play';
    } else if (snap.status === 'paused') {
      cueText = 'Paused';
      subText = 'Tap anywhere to carry on.';
      core = 'play';
    } else if (snap.phase === 'think') {
      cueText = 'Your turn';
      subText = snap.tapMode ? 'Say it out loud, then tap.' : 'Say it out loud.';
      core = snap.countdown ? String(Math.ceil(snap.countdown.left / 1000)) : 'speak';
    } else if (snap.phase === 'repeat') {
      cueText = 'Say it after them';
      subText = snap.tapMode ? 'Out loud. Tap when you’re done.' : 'Out loud.';
      core = snap.countdown ? String(Math.ceil(snap.countdown.left / 1000)) : 'speak';
    } else if (snap.phase === 'judge') {
      cueText = 'Did you get it?';
      subText = 'Missed ones come back for another go.';
    } else if (snap.speaker === 'student') {
      cueText = 'Another student tries';
      subText = 'Were they right?';
      core = 'bars';
    } else {
      cueText = 'Listen';
      subText = SPEAKER_NAMES[snap.speaker] || '';
      core = snap.speaker ? 'bars' : null;
    }
    cue.textContent = cueText;
    sub.textContent = subText;
    if (core && /^\d+$/.test(core)) {
      orbCore.replaceChildren(h('span', { class: 'orb-count' }, core));
    } else if (core === 'bars') {
      if (orbCore.dataset.icon !== 'bars') orbCore.replaceChildren(h('span', { class: 'bars' }, h('i'), h('i'), h('i')));
    } else if (core) {
      if (orbCore.dataset.icon !== core) orbCore.replaceChildren(icon(core, { size: core === 'play' ? 40 : 36 }));
    } else {
      orbCore.replaceChildren();
    }
    orbCore.dataset.icon = core && !/^\d+$/.test(core) ? core : '';

    // Hint
    const showHint = playing && Boolean(snap.hint) && (snap.phase === 'think');
    hintBtn.hidden = !showHint;
    hintBtn.disabled = Boolean(snap.hint?.playing);
    hintText.hidden = !(showHint && snap.hint.shown && settings.showText);
    hintText.textContent = snap.hint?.text || '';

    // Judge
    judge.hidden = !(playing && snap.phase === 'judge');

    // Transcript (only when "show text" is on, and prompts only after the answer)
    renderTranscript(snap, settings.showText);
  }

  function renderTranscript(snap, show) {
    transcript.hidden = !show;
    if (!show) { transcript.replaceChildren(); return; }
    const parts = [];
    if (snap.introduces.length) {
      parts.push(h('p', { class: 'chips', 'aria-label': 'New in this step' },
        snap.introduces.map((item) => h('span', { class: 'chip tl', lang: tl }, item))));
    }
    if (snap.transcript) {
      const t = snap.transcript;
      parts.push(h('p', { class: 't-ask' }, t.ask));
      if (t.student) {
        parts.push(h('p', { class: `t-student ${t.student.correct ? 'ok' : 'off'}` },
          h('span', { class: 't-who' }, t.student.correct ? 'The other student got it:' : 'The other student said:'),
          ' ', h('span', { class: 'tl', lang: tl }, t.student.text)));
      }
      parts.push(h('p', { class: 't-answer tl', lang: tl }, t.answer));
      if (t.accept.length) parts.push(h('p', { class: 't-also' }, 'Also fine: ', h('span', { class: 'tl', lang: tl }, t.accept.join(' / '))));
    } else if (snap.lines.length) {
      const lines = snap.lines.slice(-4);
      lines.forEach((line, i) => {
        const latest = i === lines.length - 1;
        const teacher = line.role === 'teacher';
        parts.push(h('p', {
          class: `t-line ${teacher ? 't-teacher' : 't-native tl'}${latest ? ' latest' : ''}`,
          lang: line.lang,
        }, line.text));
      });
    }
    transcript.replaceChildren(...parts);
  }

  function renderFinish(snap) {
    const progress = getProgress(course.id);
    const missedNow = progress.pool.filter((e) => e.session === progress.session?.id).length;
    const answered = snap.stats.got + snap.stats.missed;
    const next = nextLessonMeta(course, lessonId);
    const nextReady = isAvailable(next);

    const actions = [];
    if (nextReady) {
      actions.push(h('button', { class: 'btn primary', type: 'button', onclick: () => { speech.unlock(); location.hash = `#/lesson/${next.id}`; } },
        `Start lesson ${next.number}`));
    } else {
      actions.push(h('a', { class: 'btn primary', href: '#/' }, 'Back to the course'));
    }
    actions.push(h('button', { class: 'btn', type: 'button', onclick: () => engine.restart() }, 'Do this lesson again'));

    finish.replaceChildren(
      h('div', { class: 'finish-inner' },
        h('div', { class: 'finish-mark', 'aria-hidden': 'true' }, icon('check', { size: 40 })),
        h('h1', { class: 'finish-title' }, `Lesson ${meta.number} done`),
        h('p', { class: 'finish-body' },
          answered ? `You answered ${answered} prompts. ` : '',
          missedNow
            ? `The ${missedNow === 1 ? 'one' : missedNow} you missed will come back at the start of your next session.`
            : 'Nothing to review: you got every one.'),
        next && !nextReady ? h('p', { class: 'finish-note' }, `Lesson ${next.number} is on its way.`) : null,
        h('div', { class: 'finish-actions' }, actions),
      ),
    );
  }

  // Start straight away if the browser already allows sound (you tapped to get here).
  if (speech.isUnlocked()) engine.start();
  else render(engine.snapshot());

  return () => {
    resumeAfterJump = false;
    if (jumpDialog.open) jumpDialog.close();
    engine.destroy();
    offVoices();
    syncWakeLock(false);
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('keyup', onKeyUp);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

function svgEl(tag, attrs = {}, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  children.forEach((c) => el.append(c));
  return el;
}
