// Loads the course list, a course, and its lesson JSON files.
import { COURSES_URL, DEFAULT_COURSE_ID } from './config.js';
import { fingerprint } from './hash.js';

let coursesPromise = null;
const coursePromises = new Map();
const lessonCache = new Map();

const loaded = new Map(); // each file loaded so far -> fingerprint of its text

async function fetchText(url) {
  let res;
  try { res = await fetch(url, { cache: 'no-cache' }); }
  catch {
    const err = new Error('Pensa couldn’t reach the internet. Check your connection and try again.');
    err.offline = true;
    throw err;
  }
  if (!res.ok) throw new Error(`Could not load ${url} (error ${res.status}).`);
  // sw.js marks the copies it hands out when you're offline.
  return { text: await res.text(), fromCopy: res.headers.has('X-Pensa-Copy') };
}

async function fetchJSON(url) {
  const { text, fromCopy } = await fetchText(url);
  loaded.set(url, fingerprint(text));
  const data = JSON.parse(text);
  if (fromCopy) data.fromCopy = true;
  return data;
}

// True when a course list, recording list or lesson on screen has been
// replaced online since it was loaded.
export async function contentChanged() {
  const checks = await Promise.all([...loaded].map(async ([url, print]) => {
    try { return fingerprint((await fetchText(url)).text) !== print; }
    catch { return false; }
  }));
  return checks.includes(true);
}

// All courses: [{ id, title, url }]
export function loadCourses() {
  if (!coursesPromise) {
    const listUrl = new URL(COURSES_URL, location.href);
    coursesPromise = fetchJSON(listUrl.href)
      .then((data) => data.courses.map((c) => ({ ...c, url: new URL(c.url, listUrl).href })))
      .catch((err) => { coursesPromise = null; throw err; });
  }
  return coursesPromise;
}

// One course. Falls back to the default course if the ID is unknown.
// The list of recorded lines (made by tools/record.mjs). Without it, or if it
// can't load, every line is spoken by the browser's own voices.
async function loadRecordings(baseUrl) {
  try {
    const manifest = await fetchJSON(new URL('audio/manifest.json', baseUrl).href);
    return { base: new URL('audio/', baseUrl).href, lines: manifest.lines || {} };
  } catch {
    return { base: '', lines: {} };
  }
}

// Every spoken line inside a lesson: objects with id, text, lang and role.
export function linesOf(node, out = []) {
  if (Array.isArray(node)) node.forEach((x) => linesOf(x, out));
  else if (node && typeof node === 'object') {
    if (typeof node.id === 'string' && typeof node.text === 'string' && node.lang && node.role) out.push(node);
    for (const [key, value] of Object.entries(node)) {
      if (key !== 'stepById' && key !== 'stepIndex') linesOf(value, out);
    }
  }
  return out;
}

export async function loadCourse(courseId) {
  const courses = await loadCourses();
  const entry = courses.find((c) => c.id === courseId)
    || courses.find((c) => c.id === DEFAULT_COURSE_ID)
    || courses[0];
  if (!coursePromises.has(entry.id)) {
    const promise = fetchJSON(entry.url).then(async (course) => {
      course.id = entry.id;
      course.baseUrl = new URL('.', entry.url).href;
      course.recordings = await loadRecordings(course.baseUrl);
      course.samples = course.samples || {};
      course.lessonList = course.units.flatMap((unit, unitIndex) =>
        unit.lessons.map((lesson, index) => ({
          ...lesson,
          unitId: unit.id,
          unitTitle: unit.title,
          unitIndex,
          index,
          number: index + 1,
        })),
      );
      return course;
    }).catch((err) => { coursePromises.delete(entry.id); throw err; });
    coursePromises.set(entry.id, promise);
  }
  return coursePromises.get(entry.id);
}

export function lessonMeta(course, lessonId) {
  return course.lessonList.find((l) => l.id === lessonId) || null;
}

export function isAvailable(meta) {
  return Boolean(meta && meta.file);
}

export function nextLessonMeta(course, lessonId) {
  const i = course.lessonList.findIndex((l) => l.id === lessonId);
  return course.lessonList[i + 1] || null;
}

// Prompt and step IDs start with their lesson ID, e.g. "u1l1.p04" belongs to "u1l1".
export function lessonIdOf(id) {
  return String(id).split('.')[0];
}

export function loadLesson(course, lessonId) {
  const key = `${course.id}/${lessonId}`;
  if (lessonCache.has(key)) return lessonCache.get(key);
  const meta = lessonMeta(course, lessonId);
  if (!isAvailable(meta)) return Promise.reject(new Error(`Lesson "${lessonId}" isn't available yet.`));
  const promise = fetchJSON(new URL(meta.file, course.baseUrl).href)
    .then((lesson) => {
      lesson.stepById = new Map(lesson.steps.map((step) => [step.id, step]));
      lesson.stepIndex = new Map(lesson.steps.map((step, i) => [step.id, i]));
      return lesson;
    })
    .catch((err) => { lessonCache.delete(key); throw err; });
  lessonCache.set(key, promise);
  return promise;
}

// Loads a lesson plus any other lessons it needs (for review steps and for
// missed prompts that come back as a warm-up).
export async function loadLessonWithDeps(course, lessonId, extraPromptIds = []) {
  const lesson = await loadLesson(course, lessonId);
  const needed = new Set();
  for (const step of lesson.steps) {
    if (step.type === 'review' && step.ref) needed.add(lessonIdOf(step.ref));
  }
  for (const id of extraPromptIds) needed.add(lessonIdOf(id));
  needed.delete(lessonId);

  const lessons = new Map([[lessonId, lesson]]);
  await Promise.all([...needed].map(async (id) => {
    if (!isAvailable(lessonMeta(course, id))) return;
    try { lessons.set(id, await loadLesson(course, id)); }
    catch (err) { console.warn(err); }
  }));
  return { lesson, lessons };
}
