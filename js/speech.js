// Everything that makes sound.
// Each line plays its recording (made by tools/record.mjs) when there is one
// that still matches the line's text. Otherwise the browser's own voice
// (speechSynthesis) says it, which works on every device for free.
//
// Browser voices have quirks this file works around:
// - The voice list loads late (and sometimes only after a first tap on iPhone).
// - iPhone and Chrome block speech until you have tapped something on the page.
// - Chrome sometimes never fires the "finished" event, or cuts off long text.
// - Pausing a browser voice is unreliable, so "pause" stops the current line
//   and "resume" plays that line again from its start.

import { fingerprint } from './hash.js';

const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
export const hasSpeech = Boolean(synth) && typeof window.SpeechSynthesisUtterance === 'function';

let voices = [];
let unlocked = false;
let active = null;          // the line currently speaking: { finish }
const keepAlive = new Set(); // stops Chrome from garbage-collecting an utterance mid-sentence
const voiceListeners = new Set();

// ---------- Voices ----------

function refreshVoices() {
  if (!hasSpeech) return;
  const list = synth.getVoices();
  const changed = list.length !== voices.length || list.some((v, i) => v.voiceURI !== voices[i]?.voiceURI);
  if (list.length && changed) {
    voices = list;
    voiceListeners.forEach((fn) => fn(voices));
  }
}

let initPromise = null;
export function initVoices() {
  if (!hasSpeech) return Promise.resolve([]);
  if (initPromise) return initPromise;
  refreshVoices();
  if (typeof synth.addEventListener === 'function') synth.addEventListener('voiceschanged', refreshVoices);
  initPromise = new Promise((resolve) => {
    if (voices.length) return resolve(voices);
    let tries = 0;
    const timer = setInterval(() => {
      refreshVoices();
      if (voices.length || ++tries > 40) { clearInterval(timer); resolve(voices); }
    }, 100);
  });
  return initPromise;
}

export function onVoicesChanged(fn) {
  voiceListeners.add(fn);
  return () => voiceListeners.delete(fn);
}

// Language tags arrive as "sv-SE", "sv_SE", "sv" or, on some Android phones,
// three-letter codes like "swe-SWE". Turn them all into "sv-se".
const THREE_LETTER = { eng: 'en', fra: 'fr', fre: 'fr', swe: 'sv', deu: 'de', ger: 'de', spa: 'es', ita: 'it', nld: 'nl', dut: 'nl', por: 'pt', nor: 'no', nob: 'nb', dan: 'da', fin: 'fi' };
const normLang = (lang) => {
  const [base = '', ...rest] = String(lang || '').replace(/_/g, '-').toLowerCase().split('-');
  // A three-letter region ("SWE") can't be shortened reliably, so drop it:
  // matching on the language alone is enough.
  return [THREE_LETTER[base] || base, ...rest.filter((r) => !/^[a-z]{3}$/.test(r))].join('-');
};

// macOS and iOS ship joke voices (bells, whispers, robots). Never pick those
// automatically. A few newer ones are fine but not first choice.
const NOVELTY = /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|organ|superstar|trinoids|whisper|wobble|zarvox|junior|ralph|fred|kathy|grandma|grandpa|rocko)\b/i;
const SECOND_TIER = /\b(eddy|flo|reed|sandy|shelley)\b/i;

function score(voice, locale) {
  const lang = normLang(voice.lang);
  const want = normLang(locale);
  const name = voice.name.toLowerCase();
  let s = 0;
  if (lang === want) s += 10;
  else if (lang.split('-')[0] === want.split('-')[0]) s += 5;
  if (name.includes('premium')) s += 7;
  if (/enhanced|neural|natural/.test(name)) s += 6;
  if (name.includes('google')) s += 3;
  if (voice.localService) s += 1;
  if (NOVELTY.test(name)) s -= 30;
  if (SECOND_TIER.test(name)) s -= 3;
  return s;
}

// Some browsers add voices bit by bit without saying so, so always ask for
// the latest list rather than trusting the one from page load.
function currentVoices() {
  if (!hasSpeech) return voices;
  const list = synth.getVoices();
  if (list.length && list.length !== voices.length) {
    voices = list;
    setTimeout(() => voiceListeners.forEach((fn) => fn(voices)), 0);
  }
  return voices;
}

// All voices for a language, best first. `locale` is like "fr-FR".
export function voicesFor(locale) {
  const base = normLang(locale).split('-')[0];
  return currentVoices()
    .filter((v) => normLang(v.lang).split('-')[0] === base)
    .sort((a, b) => score(b, locale) - score(a, locale));
}

// True when this browser can speak the course's language with a real voice.
export function hasVoiceFor(locale) {
  return voicesFor(locale).length > 0;
}

export function isNovelty(voice) {
  return NOVELTY.test(voice.name);
}

function roleLocale(role, course) {
  const lang = role === 'teacher' ? course.explainLang : course.targetLang;
  return course.locales[lang] || lang;
}

// The voice to use for a role ("teacher", "native", "student").
export function voiceForRole(role, settings, course) {
  const locale = roleLocale(role, course);
  const list = voicesFor(locale);
  const chosen = settings.voices?.[course.id]?.[role];
  if (chosen) {
    const match = currentVoices().find((v) => v.voiceURI === chosen);
    if (match) return match;
  }
  if (role === 'student') {
    // A different voice from the French voice, so you can tell them apart.
    const native = voiceForRole('native', settings, course);
    return list.find((v) => v !== native && !isNovelty(v)) || native;
  }
  return list[0] || null;
}

// ---------- Unlocking (iPhone and Chrome) ----------

// Call this directly inside a tap or click handler, before any waiting.
// Browsers only allow speech that starts from a tap.
export function unlock() {
  unlockAudio();
  if (!hasSpeech || unlocked) return;
  try {
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    synth.speak(u);
    unlocked = true;
    refreshVoices();
  } catch { /* ignore */ }
}

export const isUnlocked = () => unlocked;

// ---------- Speaking ----------

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Long text gets cut off in some browsers, so split it at sentence ends.
function splitText(text) {
  if (text.length <= 220) return [text];
  const sentences = text.match(/[^.!?;:]+[.!?;:]*\s*/g) || [text];
  const chunks = [];
  let current = '';
  for (const s of sentences) {
    if ((current + s).length > 220 && current) { chunks.push(current.trim()); current = ''; }
    current += s;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

function speakChunk(text, { voice, locale, rate, pitch }) {
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.lang = voice?.lang || locale;
    u.rate = rate;
    u.pitch = pitch;

    let started = false;
    let finished = false;
    const t0 = Date.now();
    const limit = 6000 + (text.length * 200) / rate;

    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearInterval(watch);
      keepAlive.delete(u);
      if (active && active.u === u) active = null;
      resolve(result);
    };

    u.onstart = () => { started = true; };
    u.onend = () => finish('done');
    u.onerror = (e) => {
      if (e.error === 'interrupted' || e.error === 'canceled') finish('cancelled');
      else finish(started ? 'done' : 'failed');
    };

    keepAlive.add(u);
    active = { u, finish };
    synth.speak(u);

    // Safety net for missing events.
    const watch = setInterval(() => {
      const busy = synth.speaking || synth.pending;
      if (synth.speaking) started = true;
      const elapsed = Date.now() - t0;
      if (!started && elapsed > 5000) return finish('failed'); // blocked: needs a tap
      if (started && !busy && elapsed > 600) return finish('done'); // ended silently
      if (elapsed > limit) { synth.cancel(); finish('done'); }  // stuck
    }, 250);
  });
}

// ---------- Recordings ----------

// One audio element, reused for every line: iPhones only let a page play
// sound on an element that first played during a tap (see unlockAudio).
let player = null;
function getPlayer() {
  if (!player && typeof Audio === 'function') {
    player = new Audio();
    player.preload = 'auto';
  }
  return player;
}

// A tenth of a second of silence, played during the first tap.
function silentWav() {
  const samples = 800;
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const text = (at, s) => { for (let i = 0; i < s.length; i++) bytes[at + i] = s.charCodeAt(i); };
  text(0, 'RIFF'); view.setUint32(4, 36 + samples, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true); view.setUint32(28, 8000, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true);
  text(36, 'data'); view.setUint32(40, samples, true);
  bytes.fill(128, 44);
  return `data:audio/wav;base64,${btoa(String.fromCharCode(...bytes))}`;
}

let audioUnlocked = false;
function unlockAudio() {
  const audio = getPlayer();
  if (!audio || audioUnlocked) return;
  audioUnlocked = true;
  if (!audio.paused) return; // already playing a line, so nothing to unlock
  audio.src = silentWav();
  audio.play()
    .then(() => { if (audio.currentSrc.startsWith('data:')) audio.pause(); })
    .catch((err) => { if (err?.name === 'NotAllowedError') audioUnlocked = false; }); // try again next tap
}

// The address of a line's recording, or null if it has none or the lesson
// text has changed since it was recorded.
export function recordingFor(line, course) {
  const rec = course?.recordings;
  const entry = rec?.lines?.[line.id];
  if (!entry || entry.text !== fingerprint(line.text)) return null;
  return new URL(`${entry.file}?v=${entry.hash}`, rec.base).href;
}

function playRecording(url, rate) {
  const audio = getPlayer();
  if (!audio) return Promise.resolve('failed');
  return new Promise((resolve) => {
    let finished = false;
    let watch = null;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(watch);
      audio.onended = audio.onerror = audio.onplaying = null;
      if (result !== 'done') audio.pause();
      if (active && active.finish === finish) active = null;
      resolve(result);
    };
    audio.onended = () => finish('done');
    audio.onerror = () => finish('failed');
    audio.onplaying = () => {
      // Safety net in case "ended" never comes.
      clearTimeout(watch);
      const seconds = Number.isFinite(audio.duration) ? audio.duration / rate : 60;
      watch = setTimeout(() => finish('done'), seconds * 1000 + 3000);
    };
    active = { finish };
    audio.src = url;
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
    audio.preservesPitch = true; // slower without sounding lower
    audio.webkitPreservesPitch = true;
    audio.play().catch((err) => finish(err?.name === 'AbortError' ? 'cancelled' : 'failed'));
    watch = setTimeout(() => finish('failed'), 8000); // never started: offline or blocked
  });
}

// ---------- Saying a line ----------

// Speak one lesson line: { id, text, lang, role }.
// Resolves to 'done', 'cancelled' (stopped by us) or 'failed' (blocked or no voice).
export async function say(line, { course, settings }) {
  const url = recordingFor(line, course);
  if (url) {
    const result = await playRecording(url, settings.speed || 1);
    if (result !== 'failed') return result;
    // The recording didn't play (offline, say): use the browser voice instead.
  }
  if (!hasSpeech) return 'failed';
  const voice = voiceForRole(line.role, settings, course);
  const locale = course.locales[line.lang] || line.lang;
  let pitch = 1;
  if (line.role === 'student') {
    const native = voiceForRole('native', settings, course);
    if (!voice || voice === native) pitch = 1.25; // same voice? make it sound like someone else
  }
  const rate = settings.speed || 1;
  for (const chunk of splitText(line.text)) {
    const result = await speakChunk(chunk, { voice, locale, rate, pitch });
    if (result !== 'done') return result;
  }
  return 'done';
}

// Speak any text with a role's voice (used by the voice "Test" buttons).
export function sample(text, role, { course, settings }) {
  stop();
  const lang = role === 'teacher' ? course.explainLang : course.targetLang;
  return say({ id: 'sample', text, lang, role }, { course, settings });
}

// Stop whatever is speaking right now.
let lastStop = 0;
export function stop() {
  const current = active;
  active = null;
  if (hasSpeech && (synth.speaking || synth.pending)) {
    synth.cancel();
    lastStop = Date.now();
  }
  current?.finish('cancelled');
}

// Chrome drops speech that starts right after a stop. The player waits for this.
export async function settle() {
  const since = Date.now() - lastStop;
  if (since < 150) await wait(150 - since);
}
