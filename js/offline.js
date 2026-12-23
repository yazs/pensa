// Lessons saved on this device, and keeping Pensa up to date.
// sw.js is the other half: it answers from this storage when you're offline.
//
// Saving a lesson stores its text, its recordings, any earlier questions it
// replays, and the teacher lines every lesson shares. A small note per lesson
// lists what it needs, so removing one never takes away something another
// saved lesson uses.
import {
  loadCourse, loadLesson, loadLessonWithDeps, lessonMeta, isAvailable, linesOf, lessonIdOf, contentChanged,
} from './content.js';
import { recordingFor } from './speech.js';
import { getProgress } from './storage.js';

const SAVED = 'pensa-saved-v1'; // same name in sw.js
const NOTES = new URL('saved-lessons/', document.baseURI).href;
const AT_ONCE = 6; // downloads at the same time

// Browsers only allow this on https addresses and on this computer itself, so
// it's off when a phone opens the local server over Wi-Fi.
export const supported = window.isSecureContext && 'serviceWorker' in navigator && 'caches' in window;

const jobs = new Map(); // saves running now: key -> { done, total, abort }
const listeners = new Set();
const changed = () => listeners.forEach((fn) => fn());
export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const keyOf = (courseId, lessonId) => `${courseId}/${lessonId}`;
const noteUrl = (key) => NOTES + key;

// ---------- What a lesson needs ----------

async function needs(course, lessonId) {
  const meta = lessonMeta(course, lessonId);
  const { lesson, lessons } = await loadLessonWithDeps(course, lessonId);
  const fileOf = (id) => new URL(lessonMeta(course, id).file, course.baseUrl).href;
  const lines = [...linesOf(lesson.steps), ...linesOf(Object.values(course.system || {}))];
  for (const step of lesson.steps) {
    if (step.type !== 'review' || !step.ref) continue;
    const from = lessonIdOf(step.ref);
    if (from === lessonId || !isAvailable(lessonMeta(course, from))) continue;
    if (!lessons.has(from)) throw new Error(`Could not load ${from}`);
    lines.push(...linesOf(lessons.get(from).stepById.get(step.ref)));
  }
  const files = [...lessons.keys()].map(fileOf);

  // Phrases you missed come back as a warm-up in any lesson. Nice to have
  // offline too, but the lesson counts as saved without them.
  const extra = new Set();
  for (const { id } of getProgress(course.id).pool) {
    const from = lessonIdOf(id);
    if (!isAvailable(lessonMeta(course, from))) continue;
    const step = (await loadLesson(course, from).catch(() => null))?.stepById.get(id);
    if (!step) continue;
    extra.add(fileOf(from));
    recordings(linesOf(step), course).forEach((url) => extra.add(url));
  }
  const needed = [...new Set([...files, ...recordings(lines, course)])];
  needed.forEach((url) => extra.delete(url));
  return { courseId: course.id, lessonId: meta.id, needed, extra: [...extra] };
}

const recordings = (lines, course) => lines.map((line) => recordingFor(line, course)).filter(Boolean);

// ---------- Storage ----------

async function readNotes(cache) {
  const keys = (await cache.keys()).map((req) => req.url);
  const notes = await Promise.all(keys.filter((url) => url.startsWith(NOTES))
    .map(async (url) => (await cache.match(url))?.json()));
  return { stored: new Set(keys), notes: notes.filter(Boolean) };
}

const writeNote = (cache, note) => cache.put(noteUrl(keyOf(note.courseId, note.lessonId)),
  new Response(JSON.stringify(note), { headers: { 'Content-Type': 'application/json' } }));

// Deletes everything no saved lesson needs any more.
async function tidy(cache) {
  const { stored, notes } = await readNotes(cache);
  const keep = new Set(notes.flatMap((n) => [...n.needed, ...n.extra, noteUrl(keyOf(n.courseId, n.lessonId))]));
  await Promise.all([...stored].filter((url) => !keep.has(url)).map((url) => cache.delete(url)));
}

async function download(cache, url, signal) {
  const already = await cache.match(url);
  if (already) return Number(already.headers.get('Content-Length')) || 0;
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(url, { signal });
      if (res.status !== 200) throw new Error(`Could not load ${url} (error ${res.status}).`);
      const type = res.headers.get('Content-Type') || '';
      if (!/^audio\/|json/.test(type)) throw new Error(`Unexpected answer for ${url}`);
      const body = await res.blob();
      await cache.put(url, new Response(body, { headers: { 'Content-Type': type, 'Content-Length': String(body.size) } }));
      return body.size;
    } catch (err) {
      if (signal?.aborted || err.name === 'QuotaExceededError' || attempt >= 1) throw err;
    }
  }
}

async function downloadAll(cache, urls, signal, onEach) {
  let next = 0;
  let bytes = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    while (next < urls.length) {
      signal?.throwIfAborted();
      const size = await download(cache, urls[next++], signal);
      bytes += size; // on its own line: several downloads add to it
      onEach?.();
    }
  }));
  return bytes;
}

// ---------- Saving and removing ----------

// Resolves to 'saved', 'stopped', 'offline' or 'full'.
export async function save(course, lessonId) {
  const key = keyOf(course.id, lessonId);
  if (jobs.has(key)) return 'stopped';
  const abort = new AbortController();
  const job = { done: 0, total: 0, abort };
  jobs.set(key, job);
  changed();
  navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear it
  let result = 'saved';
  let cache = null;
  try {
    cache = await caches.open(SAVED);
    const list = await needs(course, lessonId);
    // Written before downloading, so an interrupted save can carry on later.
    const before = await (await cache.match(noteUrl(key)))?.json();
    await writeNote(cache, { ...list, bytes: 0, savedOnce: Boolean(before?.bytes || before?.savedOnce) });
    job.total = list.needed.length;
    const bytes = await downloadAll(cache, list.needed, abort.signal, () => { job.done += 1; changed(); });
    await downloadAll(cache, list.extra, abort.signal).catch(() => {});
    abort.signal.throwIfAborted();
    await writeNote(cache, { ...list, bytes });
  } catch (err) {
    abort.abort(); // stop the other downloads too
    if (job.stopped) {
      await cache?.delete(noteUrl(key));
      result = 'stopped';
    } else {
      console.warn(err);
      result = err.name === 'QuotaExceededError' ? 'full' : 'offline';
    }
  }
  jobs.delete(key);
  if (cache && !jobs.size) await tidy(cache).catch(() => {});
  changed();
  return result;
}

export function stopSaving(course, lessonId) {
  const job = jobs.get(keyOf(course.id, lessonId));
  if (job) { job.stopped = true; job.abort.abort(); }
}

export async function remove(course, lessonId) {
  const cache = await caches.open(SAVED);
  await cache.delete(noteUrl(keyOf(course.id, lessonId)));
  if (!jobs.size) await tidy(cache);
  changed();
}

// What's saved for a course, checked against what is really stored:
// Map of lessonId -> { state: 'saving' | 'saved' | 'partial', pct, bytes }.
export async function status(course) {
  const out = new Map();
  if (!supported) return out;
  const { stored, notes } = await readNotes(await caches.open(SAVED));
  for (const note of notes) {
    if (note.courseId !== course.id) continue;
    const complete = note.bytes > 0 && note.needed.every((url) => stored.has(url));
    // A saved lesson whose update was interrupted still plays offline.
    const playable = complete || Boolean(note.savedOnce);
    out.set(note.lessonId, { state: complete ? 'saved' : 'partial', bytes: note.bytes, playable });
  }
  for (const lesson of course.lessonList) {
    const job = jobs.get(keyOf(course.id, lesson.id));
    if (job) out.set(lesson.id, savingState(job));
  }
  return out;
}

const savingState = (job) => ({ state: 'saving', pct: job.total ? Math.floor((job.done / job.total) * 100) : 0 });

// The progress of a save that's running, without reading storage.
export function saving(course, lessonId) {
  const job = jobs.get(keyOf(course.id, lessonId));
  return job ? savingState(job) : null;
}

// Finishes interrupted saves and fetches changed recordings, for saved lessons
// only. Offline, everything stays as it is.
let toppingUp = false;
export async function topUp() {
  if (!supported || !navigator.onLine || jobs.size || toppingUp) return;
  toppingUp = true;
  try { await topUpAll(); } finally { toppingUp = false; }
}

async function topUpAll() {
  const { stored, notes } = await readNotes(await caches.open(SAVED));
  for (const note of notes) {
    try {
      const course = await loadCourse(note.courseId);
      if (course.id !== note.courseId || !isAvailable(lessonMeta(course, note.lessonId))) continue;
      const list = await needs(course, note.lessonId);
      if ((await loadLesson(course, note.lessonId)).fromCopy || !course.recordings.base) return; // offline after all
      const same = note.bytes > 0
        && JSON.stringify([list.needed, list.extra]) === JSON.stringify([note.needed, note.extra])
        && [...list.needed, ...list.extra].every((url) => stored.has(url));
      if (same || !await caches.match(noteUrl(keyOf(course.id, note.lessonId)))) continue; // up to date, or just removed
      if (await save(course, note.lessonId) !== 'saved') return;
    } catch (err) { console.warn(err); return; }
  }
}

// Before opening a lesson: offline, only a saved one plays properly.
export async function checkPlayable(course, lessonId) {
  if (!supported) return;
  let lesson = null;
  try { lesson = await loadLesson(course, lessonId); }
  catch (err) { if (!err.offline) throw err; }
  if (lesson && !lesson.fromCopy && navigator.onLine) return;
  const mine = (await status(course)).get(lessonId);
  if (lesson && mine?.playable) return;
  const err = new Error('This lesson isn’t saved on this device. Connect to the internet to play it, or pick one that says “Saved”.');
  err.offline = true;
  throw err;
}

// ---------- Staying up to date ----------

export function start() {
  if (!supported) return;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .catch((err) => console.warn('Offline use isn’t available:', err));
}

// The version of the app this page is running. Set at once when the page came
// from the offline copy, otherwise learned from the first check (a page that
// came from the internet is the newest one).
let running = document.documentElement.dataset.copy || null;
let lastCheck = 0;

// True when there's a newer app or course list than the one on screen.
export async function updateReady() {
  if (!supported || !navigator.onLine || jobs.size || Date.now() - lastCheck < 20000) return false;
  lastCheck = Date.now();
  const newest = await askVersion();
  if (newest && !running) running = newest;
  if (newest && newest !== running) return true;
  return contentChanged();
}

async function askVersion() {
  const reg = await navigator.serviceWorker.ready;
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 20000);
    port1.onmessage = (event) => { clearTimeout(timer); resolve(event.data.version); };
    reg.active.postMessage({ type: 'refresh' }, [port2]);
  });
}
