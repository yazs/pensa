// Settings: thinking time, speed, text, voices, reset.
import { h, icon } from '../dom.js';
import { getSettings, updateSettings, setVoice, voicePrefs, resetProgress } from '../storage.js';
import * as speech from '../speech.js';

const DEFAULT_TEACHER_SAMPLE = 'Hello. I’ll be explaining things and asking the questions.';

function segmented(name, options, value, onChange) {
  const wrap = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': name });
  const buttons = options.map((opt) => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(opt.value === value),
    onclick: () => {
      buttons.forEach((b, i) => b.setAttribute('aria-checked', String(options[i].value === opt.value)));
      onChange(opt.value);
    },
  }, opt.label));
  wrap.append(...buttons);
  return wrap;
}

export function renderSettings(root, course) {
  document.title = 'Settings · Pensa';
  let settings = getSettings();
  const lang = course.title; // e.g. "French"
  const SAMPLES = {
    teacher: course.samples.teacher || DEFAULT_TEACHER_SAMPLE,
    native: course.samples.native || '',
    student: course.samples.student || course.samples.native || '',
  };
  const ROLE_INFO = {
    teacher: { label: 'Teacher', help: 'Explains and asks, in English.' },
    native: { label: `${lang} voice`, help: 'Says every answer.' },
    student: { label: 'Other student', help: `Sometimes answers before the ${lang} voice.` },
  };
  const save = (patch) => { settings = updateSettings(patch); };

  // Thinking time
  const secondsOut = h('output', { class: 'range-value' }, `${settings.thinkSeconds} seconds`);
  const secondsInput = h('input', {
    type: 'range', min: '3', max: '15', step: '1', value: String(settings.thinkSeconds),
    'aria-label': 'Think time in seconds',
    oninput: (e) => {
      const v = Number(e.target.value);
      secondsOut.textContent = `${v} seconds`;
      save({ thinkSeconds: v });
    },
  });
  const timerRow = h('div', { class: 'range-row' }, secondsInput, secondsOut);
  timerRow.hidden = settings.thinkMode !== 'timer';
  const thinkHelp = h('p', { class: 'help' });
  const setThinkHelp = (mode) => {
    thinkHelp.textContent = mode === 'tap'
      ? 'After each question, the lesson waits until you tap. Best when you want time to think.'
      : 'After each question, a countdown runs, then the answer plays. Good for hands-free practice.';
  };
  setThinkHelp(settings.thinkMode);

  const thinkGroup = h('section', { class: 'set-group' },
    h('h2', {}, 'Thinking time'),
    segmented('Thinking time', [
      { value: 'tap', label: 'Wait for my tap' },
      { value: 'timer', label: 'Think timer' },
    ], settings.thinkMode, (mode) => {
      save({ thinkMode: mode });
      timerRow.hidden = mode !== 'timer';
      setThinkHelp(mode);
    }),
    thinkHelp,
    timerRow,
  );

  // Speed
  const speedGroup = h('section', { class: 'set-group' },
    h('h2', {}, 'Speed'),
    segmented('Speed', [
      { value: 0.75, label: 'Slower (0.75×)' },
      { value: 1, label: 'Normal (1×)' },
    ], settings.speed, (speed) => save({ speed })),
  );

  // Show text
  const textSwitch = h('input', {
    type: 'checkbox', class: 'switch', id: 'show-text', role: 'switch',
    onchange: (e) => save({ showText: e.target.checked }),
  });
  textSwitch.checked = settings.showText;
  const textGroup = h('section', { class: 'set-group' },
    h('div', { class: 'switch-row' },
      h('label', { for: 'show-text' },
        h('span', { class: 'switch-title' }, 'Show text'),
        h('span', { class: 'help' }, 'Show the words on screen. For questions, they only appear after the answer.')),
      textSwitch),
  );

  // Voices
  const voiceRows = h('div', { class: 'voice-rows' });
  const voiceNote = h('p', { class: 'help voice-note' });
  const voiceAlert = h('div', { class: 'voice-warning', role: 'status', hidden: true });

  function voiceLabel(v) {
    return `${v.name.replace(/\s*\(.*\)\s*$/, '') || v.name} (${v.lang})`;
  }

  function renderVoices() {
    settings = getSettings();
    const enLocale = course.locales[course.explainLang];
    const frLocale = course.locales[course.targetLang];
    const lists = { teacher: speech.voicesFor(enLocale), native: speech.voicesFor(frLocale), student: speech.voicesFor(frLocale) };

    const chosen = voicePrefs(settings, course.id);
    voiceRows.replaceChildren(...['teacher', 'native', 'student'].map((role) => {
      const withoutChoice = { ...settings, voices: { ...settings.voices, [course.id]: { ...chosen, [role]: '' } } };
      const auto = speech.voiceForRole(role, withoutChoice, course);
      const select = h('select', {
        id: `voice-${role}`,
        onchange: (e) => { setVoice(course.id, role, e.target.value); settings = getSettings(); },
      },
      h('option', { value: '' }, auto ? `Automatic (${voiceLabel(auto)})` : 'Automatic'),
      lists[role].map((v) => h('option', { value: v.voiceURI }, voiceLabel(v))));
      select.value = chosen[role] && lists[role].some((v) => v.voiceURI === chosen[role]) ? chosen[role] : '';
      const test = h('button', {
        class: 'btn small', type: 'button',
        onclick: () => {
          speech.unlock();
          speech.sample(SAMPLES[role], role, { course, settings: getSettings() });
        },
      }, icon('speaker', { size: 18 }), h('span', {}, 'Test'));
      return h('div', { class: 'voice-row' },
        h('label', { for: `voice-${role}` },
          h('span', { class: 'voice-role', dataset: { role } }, ROLE_INFO[role].label),
          h('span', { class: 'help' }, ROLE_INFO[role].help)),
        h('div', { class: 'voice-pick' }, select, test));
    }));

    // No voice for this language: say so up top, with the fix for each device.
    if (!speech.hasSpeech) {
      voiceAlert.hidden = false;
      voiceAlert.replaceChildren(h('strong', {}, 'This browser has no built-in voices.'), 'Try Chrome or Safari.');
    } else if (!lists.native.length) {
      voiceAlert.hidden = false;
      voiceAlert.replaceChildren(
        h('strong', {}, `This browser has no ${lang} voice, so ${lang} is read by an English voice.`),
        h('span', { class: 'voice-steps' }, `To add one, then close and reopen this page:`),
        h('ul', { class: 'voice-steps' },
          h('li', {}, `iPhone or iPad: Settings, Accessibility, Spoken Content, Voices, ${lang}. Download a voice.`),
          h('li', {}, `Mac: System Settings, Accessibility, Spoken Content, System Voice, Manage Voices. Tick a ${lang} voice.`),
          h('li', {}, `Android: Settings, search for “text-to-speech”, open the engine’s settings, Install voice data, ${lang}.`),
          h('li', {}, `Windows: Settings, Time & language, Speech, Add voices, ${lang}.`)),
      );
    } else {
      voiceAlert.hidden = true;
    }

    const recorded = Object.keys(course.recordings?.lines || {}).length > 0;
    voiceNote.replaceChildren(h('span', { class: 'voice-note-line' },
      `${recorded ? `Recorded lessons play their own natural voices. These browser voices are only used for lines that haven't been recorded yet. ` : ''}These choices are for the ${lang} course. On iPhone and iPad you can download nicer voices in Settings, Accessibility, Spoken Content, Voices. Look for ones marked Enhanced or Premium, then reopen Pensa. Safari only shows some of the installed voices.`));
  }

  const voiceGroup = h('section', { class: 'set-group' },
    h('h2', {}, 'Voices'),
    voiceAlert,
    voiceRows,
    voiceNote,
  );

  // Reset
  const resetMsg = h('p', { class: 'help', 'aria-live': 'polite' });
  const resetGroup = h('section', { class: 'set-group' },
    h('h2', {}, 'Progress'),
    h('p', { class: 'help' }, `Your progress is saved in this browser only. Clearing it starts the ${lang} course from the beginning. Other languages keep their progress.`),
    h('button', {
      class: 'btn danger', type: 'button',
      onclick: () => {
        if (!confirm(`Clear your ${lang} progress? This can’t be undone.`)) return;
        resetProgress(course.id);
        resetMsg.textContent = `${lang} progress cleared.`;
      },
    }, `Clear ${lang} progress`),
    resetMsg,
  );

  const screen = h('section', { class: 'screen settings' },
    h('header', { class: 'settings-top' },
      h('a', { class: 'icon-btn', href: '#/', 'aria-label': 'Back to course' }, icon('chevron')),
      h('h1', {}, 'Settings')),
    h('div', { class: 'settings-body' },
      thinkGroup, speedGroup, textGroup, voiceGroup, resetGroup,
      h('p', { class: 'about' }, 'Pensa is a free, original course that teaches by ear. It runs entirely in your browser: no account, nothing sent anywhere.')),
  );
  root.append(screen);

  renderVoices();
  speech.initVoices().then(renderVoices);
  const off = speech.onVoicesChanged(renderVoices);
  return () => { off(); speech.stop(); };
}
