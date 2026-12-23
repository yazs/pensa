// Starts the app and switches between screens using the address bar:
//   #/                 course home
//   #/lesson/u1l1      lesson player
//   #/settings         settings
import { loadCourse, loadCourses } from './content.js';
import { initVoices } from './speech.js';
import { getSettings, updateSettings } from './storage.js';
import { h } from './dom.js';
import * as offline from './offline.js';
import { renderHome } from './views/home.js';
import { renderPlayer } from './views/player.js';
import { renderSettings } from './views/settings.js';

const app = document.getElementById('app');
let cleanup = null;
let routeToken = 0;

async function route() {
  const token = ++routeToken;
  if (cleanup) { try { cleanup(); } catch (err) { console.error(err); } }
  cleanup = null;

  const [name, arg] = location.hash.replace(/^#\/?/, '').split('/');
  try {
    const [courses, course] = await Promise.all([loadCourses(), loadCourse(getSettings().courseId)]);
    if (token !== routeToken) return;
    const view = h('div', { class: 'view' });
    let done;
    if (name === 'lesson' && arg) {
      await offline.checkPlayable(course, arg);
      if (token !== routeToken) return;
      done = await renderPlayer(view, course, arg);
    }
    else if (name === 'settings') done = renderSettings(view, course);
    else {
      done = renderHome(view, course, {
        courses,
        onSwitchCourse: (courseId) => { updateSettings({ courseId }); route(); },
      });
    }
    if (token !== routeToken) { done?.(); return; } // you moved on while it loaded
    app.replaceChildren(view);
    cleanup = done;
    window.scrollTo(0, 0);
    view.querySelector('h1, .cue')?.focus?.({ preventScroll: true });
  } catch (err) {
    console.error(err);
    if (token !== routeToken) return;
    app.replaceChildren(h('section', { class: 'screen error' },
      h('h1', {}, err.offline ? 'You’re offline' : 'Something didn’t load'),
      h('p', {}, err.message),
      err.offline ? null : h('p', {}, 'If you opened index.html straight from a folder, start the local server instead (see the README).'),
      h('a', { class: 'btn primary', href: '#/' }, 'Back to the course')));
  }
}

// Newer app or lessons online? Reload to show them, but only on the home
// screen, never during a lesson. Then finish or refresh saved lessons.
const onHome = () => !/^#\/?(lesson|settings)/.test(location.hash);
async function catchUp() {
  if (!onHome() || document.hidden) return;
  try {
    if (await offline.updateReady() && onHome()) { location.reload(); return; }
    await offline.topUp();
  } catch (err) { console.warn(err); }
}

window.addEventListener('hashchange', () => { route(); catchUp(); });
document.addEventListener('visibilitychange', catchUp);
window.addEventListener('online', catchUp);
initVoices();
offline.start();
route().then(catchUp);
