// Scroll film: turns the page's scroll position into a "film" position (0 = departure, n = island n)
// and drives the 3D world, the text panels, the top bar and the island rail from it.
// Without WebGL, or with reduced motion, the page stays a plain stacked page (no .film class).

const root = document.documentElement;
const beats = Array.from(document.querySelectorAll('.beat'));
const railLinks = Array.from(document.querySelectorAll('.rail a'));
const whereLabel = document.querySelector('.where-label');
const canvas = document.getElementById('world');

/** True when the browser can draw WebGL. */
function hasWebGL() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { return false; }
}

/** Splits each panel heading into words so they can rise in one after another. */
function splitHeadings() {
  document.querySelectorAll('.panel h2, .hero h1').forEach((h) => {
    let i = 0;
    const walk = (node) => {
      Array.from(node.childNodes).forEach((n) => {
        if (n.nodeType === 3) {
          const frag = document.createDocumentFragment();
          n.textContent.split(/(\s+)/).forEach((w) => {
            if (!w) return;
            if (/^\s+$/.test(w)) { frag.appendChild(document.createTextNode(w)); return; }
            const s = document.createElement('span'); s.className = 'w'; s.style.setProperty('--i', i++);
            const inner = document.createElement('span'); inner.textContent = w; s.appendChild(inner);
            frag.appendChild(s);
          });
          n.replaceWith(frag);
        } else if (n.nodeType === 1) walk(n);
      });
    };
    walk(h);
  });
}

/** Reads the film position the scroll asks for: beat index + progress through that beat. */
function targetFilm() {
  const y = window.scrollY, vh = window.innerHeight;
  let film = 0;
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i];
    if (y + 1 < b.offsetTop) break;
    const span = Math.max(1, b.offsetHeight - vh);
    film = i + Math.min(1, (y - b.offsetTop) / span);
  }
  return film;
}

let current = -1;
/** Marks the island in view in the top bar and the rail. */
function setCurrent(i) {
  if (i === current) return;
  current = i;
  railLinks.forEach((a, k) => {
    a.classList.toggle('here', k === i);
    a.classList.toggle('visited', k < i);
    if (k === i) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current');
  });
  const label = beats[i] && beats[i].dataset.label;
  if (!whereLabel || !label) return;
  whereLabel.classList.add('swap');
  setTimeout(() => { whereLabel.textContent = label; whereLabel.classList.remove('swap'); }, 180);
}

/* Between islands a small "next stop" card says where the bird is flying, so some text is always
   on screen: the island's card shows while the bird circles it, then hands over to this card. */
const PANEL_END = 0.7, ARRIVE = 0.97;
let enroute, erName, erKicker, erTeaser, erBar, erTarget = -1;
function makeEnroute() {
  enroute = document.createElement('a');
  enroute.className = 'enroute';
  enroute.innerHTML = '<span class="er-k"></span><strong class="er-name"></strong><span class="er-t"></span><span class="er-bar"><i></i></span>';
  [erKicker, erName, erTeaser, erBar] = ['.er-k', '.er-name', '.er-t', '.er-bar i'].map((q) => enroute.querySelector(q));
  document.body.appendChild(enroute);
}
function setEnroute(next, progress) {
  if (next !== erTarget) {
    erTarget = next;
    const b = beats[next], h = b.querySelector('h2');
    enroute.href = '#' + b.id;
    erKicker.textContent = next === 0 ? 'Back to the start' : next === beats.length - 1 ? 'Flying home' : `Next stop · Island ${next} of ${beats.length - 1}`;
    erName.textContent = b.dataset.label;
    erTeaser.textContent = h ? h.textContent.replace(/\s+/g, ' ').trim() : '';
  }
  erBar.style.transform = `scaleX(${Math.max(0.04, Math.min(1, progress)).toFixed(3)})`;
}

/** Shows exactly one thing at every scroll position: the island's card while the bird circles it,
    otherwise the "next stop" card for the island ahead. */
let flight = null; // { to, from }: a jump to another island the gull is still flying
function updatePanels(film, want) {
  const last = beats.length - 1;
  let i = Math.floor(film + (1 - ARRIVE)), local = film - i;
  i = Math.min(i, last);
  const end = i === 0 ? 0.4 : PANEL_END;
  // The page has already moved to another island's notch: that island's card is the one on screen,
  // so until the gull gets there, show it as the next stop with the flight's progress.
  const target = Math.min(Math.floor(want + (1 - ARRIVE)), last);
  if (target !== i && Math.abs(want - film) > 0.03) {
    if (!flight || flight.to !== target) flight = { to: target, from: film };
  } else flight = null;
  const panelOn = !flight && (i === last || local < end);
  beats.forEach((b, k) => b.classList.toggle('on', panelOn && k === i));
  const flying = !panelOn;
  if (flight) setEnroute(flight.to, 1 - Math.abs(want - film) / Math.max(0.01, Math.abs(want - flight.from)));
  else if (flying) setEnroute(i + 1, (local - end) / (ARRIVE - end));
  enroute.classList.toggle('on', flying);
  setCurrent(i);
  root.style.setProperty('--progress', (film / beats.length).toFixed(4));
}

/* Gear-notch scrolling: each island is a notch the scroll clicks into. One flick of the wheel, the
   trackpad or a finger moves exactly one notch, however fast it is, and the page rests on that
   island's card until the visitor scrolls again. The notches are tiny markers the browser snaps to
   (CSS scroll-snap with scroll-snap-stop: always), so it feels native on every device; the film then
   flies the gull to the new island on its own. Notch positions are film positions: 0 = departure,
   1..6 = an island's card, and Home Port's notch sits once the gull has landed. */
const NOTCH_AT = (i) => (i === beats.length - 1 ? 0.98 : 0);
function addNotches() {
  beats.forEach((b, i) => {
    const n = document.createElement('i');
    n.className = 'notch'; n.setAttribute('aria-hidden', 'true');
    b.appendChild(n);
  });
  const place = () => beats.forEach((b, i) => {
    const n = b.querySelector('.notch');
    n.style.top = `${Math.max(0, (b.offsetHeight - window.innerHeight) * NOTCH_AT(i))}px`;
  });
  place();
  window.addEventListener('resize', place);
  root.classList.add('notched'); // snapping starts only once every notch is in place
  setupGear();
}

/* Touch already moves one notch per swipe (scroll-snap-stop). A mouse wheel, though, sends a burst
   of separate ticks and a trackpad a long tail of momentum, and the browser would step one notch per
   tick. So in the film, wheel and keys are handled here: one burst = one notch, and the page stays
   put on that card until the visitor pauses and scrolls again. Past Home Port, in the support
   section, scrolling is left alone. */
function setupGear() {
  const GAP = 220; // ms of quiet that ends a wheel burst
  let lastWheel = 0, owner = null, busyUntil = 0; // owner of the current burst: 'gear' or 'page'
  const notchYs = () => Array.from(document.querySelectorAll('.notch'), (n) => Math.round(n.getBoundingClientRect().top + window.scrollY));
  /** Moves one notch up or down. Returns false when outside the film (let the browser scroll). */
  const step = (dir) => {
    const ys = notchYs(), y = window.scrollY, lastY = ys[ys.length - 1];
    if (y > lastY + 2 || (dir > 0 && y >= lastY - 2)) return false; // support section, or leaving Home Port for it
    if (performance.now() < busyUntil) return true;
    let i = ys.findIndex((v) => v > y + 2); if (i < 0) i = ys.length; // first notch below
    const here = ys.findIndex((v) => Math.abs(v - y) <= 2);
    const to = here >= 0 ? here + dir : (dir > 0 ? i : i - 1);
    if (to < 0) return true;
    busyUntil = performance.now() + 700;
    window.scrollTo({ top: ys[Math.min(to, ys.length - 1)], behavior: 'smooth' });
    return true;
  };
  window.addEventListener('wheel', (e) => {
    if (e.ctrlKey || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return; // pinch-zoom, sideways swipes
    const now = performance.now();
    if (now - lastWheel > GAP) owner = null; // a new burst
    lastWheel = now;
    if (owner === 'page') return;
    if (owner === 'gear') { e.preventDefault(); return; } // the rest of a burst that already moved a notch
    if (Math.abs(e.deltaY) < 1) return;
    if (step(Math.sign(e.deltaY))) { owner = 'gear'; e.preventDefault(); } else owner = 'page';
  }, { passive: false });
  // Phones: swipe left for the next island, right to go back, one notch per swipe (a mostly sideways, quick flick)
  let sx = 0, sy = 0, st = 0, tracking = false;
  window.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || e.target.closest('input, textarea, select, [contenteditable]')) { tracking = false; return; }
    sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = performance.now(); tracking = true;
  }, { passive: true });
  window.addEventListener('touchend', (e) => {
    if (!tracking) return; tracking = false;
    const t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
    if (performance.now() - st > 700 || Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
    step(dx < 0 ? 1 : -1);
  }, { passive: true });
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.target.closest('input, textarea, select, [contenteditable]')) return;
    const dir = { ArrowDown: 1, PageDown: 1, ArrowRight: 1, ArrowUp: -1, PageUp: -1, ArrowLeft: -1, ' ': e.shiftKey ? -1 : 1 }[e.key];
    if (dir && step(dir)) e.preventDefault();
  });
}

/* Sound: off until the visitor turns it on; the choice is remembered for their next visit. */
const ICON_ON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const ICON_OFF = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 9.5l5 5m0-5l-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
/** A short silent WAV, played through an <audio> element alongside the Web Audio sound: on iPhone
    this lets the page's sound play even when the ring/silent switch is on silent. */
function silentWav() {
  const n = 4410, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, str) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 44100, true); v.setUint32(28, 88200, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

async function setupSound() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return { update() {} };
  let on = false, ctx = null, sound = null, keepAlive = null;
  try { on = localStorage.getItem('tw-sound') === 'on'; } catch (e) { /* storage blocked: stay off */ }
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'sound-toggle';
  const show = () => {
    btn.setAttribute('aria-pressed', String(on));
    btn.setAttribute('aria-label', on ? 'Turn sound off' : 'Turn on ocean sounds');
    btn.innerHTML = (on ? ICON_ON : ICON_OFF) + `<span>${on ? 'Sound on' : 'Sound'}</span>`;
  };
  show();
  const contact = document.querySelector('.top-contact');
  contact.parentNode.insertBefore(btn, contact);
  // Fetch the sound code now, so nothing needs to load (and the tap isn't "used up") when it's pressed
  const modP = import('./sound.js');

  /** Runs inside the tap itself: browsers (Safari especially) only let sound start here. */
  function unlock() {
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* older Safari */ }
    if (!ctx) ctx = new AC();
    if (ctx.state !== 'running') ctx.resume();
    const blip = ctx.createBufferSource(); blip.buffer = ctx.createBuffer(1, 1, 22050); blip.connect(ctx.destination); blip.start(0);
    if (!keepAlive) { keepAlive = new Audio(silentWav()); keepAlive.loop = true; keepAlive.setAttribute('playsinline', ''); }
    keepAlive.play().catch(() => {});
  }
  async function apply() {
    if (on) unlock();
    else if (keepAlive) keepAlive.pause();
    if (!ctx) return;
    if (!sound) sound = (await modP).createSound(ctx);
    sound.setOn(on);
  }
  btn.addEventListener('click', () => {
    on = !on; show();
    try { localStorage.setItem('tw-sound', on ? 'on' : 'off'); } catch (e) { /* not remembered */ }
    apply();
  });
  if (on) { // remembered as on: sound can only start with a tap or key press, so start on the first one
    const events = ['click', 'touchend', 'keydown'];
    const start = (e) => {
      if (e.target.closest && e.target.closest('.sound-toggle')) return;
      events.forEach((t) => window.removeEventListener(t, start, true));
      if (on) apply();
    };
    events.forEach((t) => window.addEventListener(t, start, true));
  }
  // Silence while the tab is hidden, so it never plays in the background
  document.addEventListener('visibilitychange', () => {
    if (!ctx) return;
    if (document.hidden) { ctx.suspend(); if (keepAlive) keepAlive.pause(); }
    else if (on) { ctx.resume(); if (keepAlive) keepAlive.play().catch(() => {}); }
  });
  return { update: (film) => { if (sound && ctx.state === 'running') sound.update(film); } };
}

/** Where the subject should sit: right of the text on wide screens; on phones above the card,
    except at departure, where the bird flies below the headline. Eased toward every frame. */
const frame = { x: 0, y: 0 };
function frameFor(world, film, k) {
  const wide = window.innerWidth >= 900;
  const hero = Math.max(0, 1 - film * 1.6);
  let tx = wide ? 0.17 + 0.06 * hero : 0, fit = 0;
  // Centre the island in the free space to the right of the text card, wherever the card ends on this screen
  const card = wide && document.querySelector('.beat.on .panel');
  if (card) {
    const w = window.innerWidth, h = window.innerHeight, a = card.getBoundingClientRect().right + 28, b = w - 70;
    if (b > a) { tx = Math.max(0.1, Math.min(0.3, (a + b) / 2 / w - 0.5)); fit = (b - a) / h; }
  }
  const ty = wide ? 0 : 0.06 * hero - 0.15 * (1 - hero);
  if (world.setFit) world.setFit(fit);
  frame.x += (tx - frame.x) * k; frame.y += (ty - frame.y) * k;
  world.setFrame(frame.x, frame.y);
}

/* Turning the phone between portrait and landscape changes every beat's height, so the same scroll position would mean a different
   place in the film and the gull would jump forward or back. So when the window's shape changes, the film is held where it was
   and the scroll position is moved to match once the new layout has settled. */
let holdFilm = null, holdTimer = 0, lastW = window.innerWidth, lastH = window.innerHeight, stableFilm = 0;
window.addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  const shaped = w !== lastW || Math.abs(h - lastH) > lastH * 0.25; // not the address bar sliding away
  lastW = w; lastH = h;
  if (!shaped || !beats.length) return;
  if (holdFilm === null) holdFilm = stableFilm;
  clearTimeout(holdTimer);
  holdTimer = setTimeout(() => {
    const f = Math.max(0, Math.min(holdFilm, beats.length - 0.0001)), i = Math.floor(f), b = beats[i];
    const span = Math.max(1, b.offsetHeight - window.innerHeight);
    window.scrollTo({ top: b.offsetTop + (f - i) * span, behavior: 'instant' });
    holdFilm = null;
  }, 320);
});

const FLY_SPEED = 0.78; // film units (islands) per second, at most

const WARM = [
  ['modulepreload', 'vendor/three.module.min.js'], ['modulepreload', 'js/world.js'], ['modulepreload', 'js/glsl.js'], ['modulepreload', 'js/bird.js'],
  ['modulepreload', 'js/islands.js'], ['modulepreload', 'js/terrain.js'], ['modulepreload', 'js/ocean.js'], ['modulepreload', 'js/post.js'],
  ['modulepreload', 'js/film-gull.js'], ['modulepreload', 'js/scanned.js'], ['modulepreload', 'js/surface.js'], ['modulepreload', 'js/particles.js'],
  ['modulepreload', 'js/pcss.js'], ['modulepreload', 'js/atmosphere.js'], ['modulepreload', 'js/fractal.js'],
  ['modulepreload', 'vendor/addons/GLTFLoader.js'], ['modulepreload', 'vendor/addons/BufferGeometryUtils.js'],
  ['preload', 'models/palm.glb', 'fetch'], ['preload', 'models/rock.glb', 'fetch'], ['preload', 'models/fern.glb', 'fetch'], ['preload', 'clips/tex-rock.jpg', 'image'],
];
/** Starts the scene's downloads side by side. Only runs when the 3D film will actually play. */
function warmDownloads() {
  WARM.forEach(([rel, href, as]) => {
    const l = document.createElement('link');
    l.rel = rel; l.href = href;
    if (as) l.as = as;
    if (as === 'fetch') l.crossOrigin = '';
    document.head.appendChild(l);
  });
}

async function startFilm() {
  warmDownloads();
  root.classList.add('film');
  splitHeadings();
  makeEnroute();
  root.classList.add('loading'); // holds the page still, with a small note, until the scene is fully in
  let world;
  try {
    const mod = await import('./world.js');
    world = mod.createWorld(canvas);
  } catch (e) {
    root.classList.remove('film', 'loading');
    return;
  }
  window.addEventListener('resize', () => { world.resize(); });
  if (world.ready) await world.ready; // shaders compiled off the main thread before the first frame
  if (world.loaded) await world.loaded; // models and the gull's clips are in, so the tour never stutters as things pop in
  addNotches();
  const sound = await setupSound();
  let film = targetFilm(), last = performance.now(), first = true;
  const loop = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    const want = holdFilm !== null ? holdFilm : targetFilm();
    if (holdFilm === null) stableFilm = want;
    // Smooth, unhurried catch-up like a camera on rails: eases in and out, and never flies faster than
    // about one island a second on a single step, so a notch-to-notch jump plays as the gull's whole flight
    const step = (want - film) * (1 - Math.exp(-dt * 2.7));
    const cap = Math.max(FLY_SPEED, Math.abs(want - film) * 0.85) * dt; // long jumps (the island rail) go quicker
    film += Math.max(-cap, Math.min(cap, step));
    if (Math.abs(want - film) < 0.0005) film = want;
    frameFor(world, film, first ? 1 : 1 - Math.exp(-dt * 4));
    world.render(film, dt);
    sound.update(film);
    updatePanels(film, want);
    if (first) { first = false; root.classList.add('ready'); root.classList.remove('loading'); }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Visitors who asked to save data, or are on a very slow connection, get the plain stacked page:
    the 3D scene is about 4 MB of models and clips. */
function lowData() {
  const c = navigator.connection;
  return !!(c && (c.saveData || /(^|-)2g$/.test(c.effectiveType || '')));
}
/** Starts the 3D film only after the page's text and styles have painted, so the first screen
    never waits on the models. */
function afterFirstPaint(fn) {
  const go = () => requestAnimationFrame(() => setTimeout(fn, 0));
  if (document.readyState === 'complete') go(); else window.addEventListener('load', go, { once: true });
}
if (!reduce && !lowData() && hasWebGL() && canvas) afterFirstPaint(startFilm);
