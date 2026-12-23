// App-wide settings that you might want to tweak. Plain values only.

// The list of courses (one per language). To add a language, copy a folder
// such as content/sv, edit it, and add it to content/courses.json.
export const COURSES_URL = 'content/courses.json';

// The course shown the very first time someone opens Pensa.
export const DEFAULT_COURSE_ID = 'pensa-fr';

// Prefix for everything saved in the browser (localStorage).
export const STORAGE_PREFIX = 'pensa';

// If you come back after this long, it counts as a new session:
// prompts you missed last time are played first as a warm-up.
export const SESSION_GAP_MS = 20 * 60 * 1000;

// A missed prompt comes back after this many steps...
export const RETRY_AFTER_STEPS = 3;
// ...at most this many times in the same session.
export const MAX_RETRIES = 2;

// How many missed prompts to replay as a warm-up at the start of a session.
export const MAX_WARMUP = 8;
