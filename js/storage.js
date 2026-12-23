// Saves settings and progress in the browser (localStorage), so you resume
// exactly where you stopped. Nothing ever leaves your device.
// Each course (language) has its own progress and its own voice choices.
import { STORAGE_PREFIX, DEFAULT_COURSE_ID } from './config.js';

const SETTINGS_KEY = `${STORAGE_PREFIX}.settings.v1`;
const LEGACY_PROGRESS_KEY = `${STORAGE_PREFIX}.progress.v1`; // before there was more than one course
const progressKey = (courseId) => `${STORAGE_PREFIX}.progress.v1.${courseId}`;

const NO_VOICES = { teacher: '', native: '', student: '' }; // '' = pick automatically

export const DEFAULT_SETTINGS = {
  courseId: DEFAULT_COURSE_ID, // the course you're learning right now
  thinkMode: 'tap',            // 'tap' = wait for my tap, 'timer' = think timer
  thinkSeconds: 6,             // 3 to 15
  speed: 1,                    // 0.75 or 1
  showText: false,             // show the transcript after each answer
  voices: {},                  // { [courseId]: { teacher, native, student } }
};

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}

function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch (err) { console.warn('Pensa could not save to this browser:', err); }
}

export function getSettings() {
  const saved = read(SETTINGS_KEY) || {};
  let voices = saved.voices || {};
  // Older saves kept one set of voices for the only course (French).
  if (['teacher', 'native', 'student'].some((role) => typeof voices[role] === 'string')) {
    voices = { [DEFAULT_COURSE_ID]: { ...NO_VOICES, ...voices } };
  }
  return { ...DEFAULT_SETTINGS, ...saved, voices };
}

export function updateSettings(patch) {
  const next = { ...getSettings(), ...patch };
  write(SETTINGS_KEY, next);
  return next;
}

// The chosen voices for one course.
export function voicePrefs(settings, courseId) {
  return { ...NO_VOICES, ...(settings.voices?.[courseId] || {}) };
}

export function setVoice(courseId, role, voiceURI) {
  const s = getSettings();
  return updateSettings({ voices: { ...s.voices, [courseId]: { ...voicePrefs(s, courseId), [role]: voiceURI } } });
}

// Progress shape (one per course):
// {
//   lastLessonId,
//   lessons: { [lessonId]: { cursor: stepId|null, at, total, done: bool, doneAt } },
//   pool:    [ { id: promptId, lesson: lessonId, session: sessionId, at } ]  // missed prompts
//   stats:   { [promptId]: { got, missed, last } },
//   session: { id, lessonId, queue, pos, got, missed, retries, lastActiveAt, done }
// }
function migrateLegacy(courseId) {
  if (courseId !== DEFAULT_COURSE_ID) return;
  try {
    const old = localStorage.getItem(LEGACY_PROGRESS_KEY);
    if (!old) return;
    if (!localStorage.getItem(progressKey(courseId))) localStorage.setItem(progressKey(courseId), old);
    localStorage.removeItem(LEGACY_PROGRESS_KEY);
  } catch { /* ignore */ }
}

export function getProgress(courseId) {
  migrateLegacy(courseId);
  const saved = read(progressKey(courseId)) || {};
  return { lastLessonId: null, lessons: {}, pool: [], stats: {}, session: null, ...saved };
}

export function saveProgress(courseId, progress) {
  write(progressKey(courseId), progress);
}

export function resetProgress(courseId) {
  try {
    localStorage.removeItem(progressKey(courseId));
    if (courseId === DEFAULT_COURSE_ID) localStorage.removeItem(LEGACY_PROGRESS_KEY);
  } catch { /* ignore */ }
}
