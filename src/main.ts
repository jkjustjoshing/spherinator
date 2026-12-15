import './styles.css';
import { APP_VERSION, CAPTURE } from './config';
import { DEFAULT_GRID, type Target, buildTargets } from './capture/grid';
import { PoseTracker, type PoseSample } from './capture/pose';
import { assess, type Assessment } from './capture/assess';
import { type CameraInfo, displayedCamera, grabFrame, startCamera } from './capture/camera';
import { FrameEncoder } from './capture/encoder';
import { CaptureSession } from './capture/session';
import { Feedback } from './capture/feedback';
import type { ExportContext } from './fixture/export';
import { DEG, angleBetween3 } from './math/quat';
import { forwardOf, projectPinhole, rollOf, worldToCamera } from './math/orientation';
import { setupPwa } from './pwa';
import { type SessionRecord, Store, openDb, requestPersistence } from './storage/db';
import { SessionPersistence, loadSession } from './storage/persistence';
import type { App } from './app/context';
import { GeoWatcher } from './app/geo';
import { Outputs } from './app/outputs';
import { ensurePlace } from './app/places';
import { analytics, errorKind, pagePath, photoBucket, secondsBucket, startAnalytics, track } from './app/analytics';
import { RefineJobs, isAbort } from './app/refine-jobs';
import { type Route, Router } from './app/router';
import { closeExport, initExportSheet, openExport } from './screens/export-sheet';
import { ListScreen } from './screens/list';
import { closeShare, initShareSheet } from './screens/share-sheet';
import { closeMenu, notify, openChoice, openConfirm, openNamePrompt } from './screens/sheets';
import { ViewerScreen } from './screens/viewer';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const els = {
  intro: $('capture-intro'),
  tips: $<HTMLDetailsElement>('tips'),
  introBack: $<HTMLButtonElement>('capture-back'),
  exit: $<HTMLButtonElement>('capture-exit'),
  startBtn: $<HTMLButtonElement>('start-btn'),
  startErr: $('start-err'),
  version: $('version'),
  video: $<HTMLVideoElement>('video'),
  markers: $('markers'),
  horizon: $('horizon'),
  arrow: $('arrow'),
  flash: $('flash'),
  yaw: $('yaw-val'),
  pitch: $('pitch-val'),
  roll: $('roll-val'),
  captured: $('captured-val'),
  progress: $('progress-fill'),
  status: $('status-line'),
  count: $('count-chip'),
  shutter: $<HTMLButtonElement>('shutter'),
  exportBtn: $<HTMLButtonElement>('export-btn'),
  viewBtn: $<HTMLButtonElement>('view-btn'),
  doneView: $<HTMLButtonElement>('done-view-btn'),
  done: $('done-banner'),
  doneExport: $<HTMLButtonElement>('done-export-btn'),
  doneList: $<HTMLButtonElement>('done-list-btn'),
  doneClose: $<HTMLButtonElement>('done-close-btn'),
  restart: $<HTMLButtonElement>('restart-btn'),
};

els.version.textContent = `v${APP_VERSION}`;

const targets = buildTargets(DEFAULT_GRID);
const tracker = new PoseTracker();
const encoder = new FrameEncoder();
const feedback = new Feedback();
const geo = new GeoWatcher();
let camera: CameraInfo | null = null;
let store: Store | null = null;
let session = new CaptureSession(targets);
let persistence: SessionPersistence | null = null;
/** In-flight IndexedDB writes for the live session. */
const pendingWrites = new Set<Promise<void>>();

const outputs = new Outputs(() => store);
const jobs = new RefineJobs(outputs, () => store);
const router = new Router(onRoute);
const app: App = { store: () => store, outputs, jobs, router };
const list = new ListScreen(app);
const viewer = new ViewerScreen(app, () => undefined);
initExportSheet();
initShareSheet();

function deviceInfo(): SessionRecord['device'] {
  return {
    trackSettings: { ...(camera?.settings ?? {}) },
    userAgent: navigator.userAgent,
    screen: { width: screen.width, height: screen.height, devicePixelRatio: devicePixelRatio },
  };
}

function newSession() {
  session = new CaptureSession(targets);
  namePrompted = false;
  stats = { firstPhotoAt: 0, retakes: 0, completed: false };
  attachPersistence();
}

function attachPersistence() {
  persistence = store
    ? new SessionPersistence(store, session, {
        grid: DEFAULT_GRID,
        device: deviceInfo,
        yawZeroing: () => tracker.zeroing,
        location: () => geo.latest,
      })
    : null;
}

function persist(op: Promise<void> | undefined) {
  if (!op) return;
  const p = op.catch((err: unknown) => {
    console.error(err);
    showNotice(`Not saved to storage: ${String(err)}`, 4000);
  });
  pendingWrites.add(p);
  void p.finally(() => pendingWrites.delete(p));
}

async function flushWrites(): Promise<void> {
  while (pendingWrites.size) await Promise.allSettled([...pendingWrites]);
}
let armed = false;
let busy = false;
let lastAssessment: Assessment | null = null;
let doneDismissed = false;
/** Per-capture numbers for analytics. */
let stats = { firstPhotoAt: 0, retakes: 0, completed: false };
/** The name prompt has been shown (or is showing) for the current session. */
let namePrompted = false;
let naming = false;
/** Transient status message that overrides the live status until `until`. */
let notice: { text: string; until: number } | null = null;

function showNotice(text: string, ms = 2500) {
  notice = { text, until: performance.now() + ms };
}

// ---------- Markers ----------
const markerEls = new Map<string, HTMLDivElement>();
for (const t of targets) {
  const m = document.createElement('div');
  m.className = 'marker';
  m.dataset.id = t.id;
  m.addEventListener('click', () => void onMarkerTap(t));
  els.markers.appendChild(m);
  markerEls.set(t.id, m);
}

async function onMarkerTap(t: Target) {
  if (!session.frames.has(t.id) || busy) return;
  if (await openConfirm({ title: 'Retake this frame?', confirmLabel: 'Retake' })) {
    if (!session.frames.has(t.id)) return;
    stats.retakes++;
    track('retake', { from: 'marker' });
    session.remove(t.id);
    outputs.invalidate(session.id);
    persist(persistence?.removeFrame(t.id));
    doneDismissed = false;
    updateCounts();
  }
}

// ---------- Orientation ----------
function onOrientation(e: DeviceOrientationEvent) {
  if (e.alpha == null || e.beta == null || e.gamma == null) return;
  tracker.update({ alpha: e.alpha, beta: e.beta, gamma: e.gamma }, performance.now());
}

const DOE = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
/** iOS can't report motion permission, only ask; remember a past grant so we can re-ask silently. */
const MOTION_GRANTED_KEY = 'spherinator.motionGranted';

async function requestMotionPermission(): Promise<void> {
  if (typeof DOE.requestPermission === 'function') {
    const res = await DOE.requestPermission();
    if (res !== 'granted') {
      track('permission-denied', { kind: 'motion' });
      throw new Error('Motion sensor access denied. Capture needs it to place targets.');
    }
    try {
      localStorage.setItem(MOTION_GRANTED_KEY, '1');
    } catch {
      /* storage unavailable: the intro just shows next time */
    }
  }
}

/**
 * True when capture can start without the intro: camera granted, location
 * already decided (it's optional), and motion granted. Must be called while
 * the tap that opened capture still counts as a user gesture: iOS only
 * answers DeviceOrientationEvent.requestPermission() inside one (without a
 * prompt once granted).
 */
async function permissionsReady(): Promise<boolean> {
  let motion: Promise<boolean> = Promise.resolve(true);
  if (typeof DOE.requestPermission === 'function') {
    let remembered = false;
    try {
      remembered = localStorage.getItem(MOTION_GRANTED_KEY) === '1';
    } catch {
      remembered = false;
    }
    if (!remembered) return false;
    // Call synchronously, before any await, to stay inside the tap.
    motion = DOE.requestPermission().then(
      (r) => r === 'granted',
      () => false,
    );
  }
  const state = async (name: string): Promise<PermissionState> => {
    try {
      return (await navigator.permissions.query({ name: name as PermissionName })).state;
    } catch {
      return 'prompt'; // not queryable here: ask via the intro
    }
  };
  const [cam, loc, mot] = await Promise.all([state('camera'), state('geolocation'), motion]);
  return mot && cam === 'granted' && loc !== 'prompt';
}

// ---------- Render loop ----------
function frame() {
  requestAnimationFrame(frame);
  const pose = tracker.latest;
  if (!armed || !pose || viewer.isOpen) return;
  const now = performance.now();
  const portrait = window.innerHeight >= window.innerWidth;
  const a = assess(pose, targets, session.capturedIds, now);
  lastAssessment = a;
  render(pose, a);
  if (a.status === 'fire' && !busy && portrait && a.nearest) void capture(a.nearest, pose);
}

function render(pose: PoseSample, a: Assessment) {
  const cam = displayedCamera(els.video);
  const W = window.innerWidth;
  const H = window.innerHeight;
  const f = forwardOf(pose.q);

  for (const t of targets) {
    const el = markerEls.get(t.id)!;
    const p = projectPinhole(worldToCamera(pose.q, t.dir), cam.f, cam.cx, cam.cy);
    if (!p || p.x < -100 || p.x > W + 100 || p.y < -100 || p.y > H + 100) {
      el.style.display = 'none';
      continue;
    }
    el.style.display = '';
    // `translate`, not `transform`: CSS applies `transform` after `scale`, so
    // the capture pop (scale) would also scale the position and fling the
    // marker across the screen.
    el.style.translate = `${p.x.toFixed(1)}px ${p.y.toFixed(1)}px`;
    const done = session.frames.has(t.id);
    el.classList.toggle('done', done);
    el.classList.toggle('guided', !done && a.guided?.id === t.id);
    el.classList.toggle(
      'aligned',
      !done && a.nearest?.id === t.id && angleBetween3(f, t.dir) / DEG <= CAPTURE.alignDeg,
    );
  }

  // Off-screen guide arrow toward the guided target.
  const g = a.guided;
  let showArrow = false;
  if (g) {
    const c = worldToCamera(pose.q, g.dir);
    const p = projectPinhole(c, cam.f, cam.cx, cam.cy);
    const onScreen = p && p.x > 30 && p.x < W - 30 && p.y > 90 && p.y < H - 150;
    if (!onScreen) {
      let dx = c[0];
      let dy = -c[1];
      if (Math.hypot(dx, dy) < 1e-3) dx = 1; // directly behind
      const ang = Math.atan2(dy, dx);
      const r = Math.min(W, H) * 0.32;
      els.arrow.style.transform = `translate(${(Math.cos(ang) * r).toFixed(1)}px, ${(Math.sin(ang) * r).toFixed(1)}px) rotate(${ang}rad)`;
      showArrow = true;
    }
  }
  els.arrow.style.display = showArrow ? 'block' : 'none';

  // Horizon indicator: shows true level; turns cyan within the roll gate.
  const roll = rollOf(pose.q);
  const nearPole = Math.abs(a.pitch) >= CAPTURE.rollGateMaxPitchDeg;
  els.horizon.classList.toggle('show', roll !== null && !nearPole);
  els.horizon.classList.toggle('ok', a.rollOk);
  if (roll !== null) els.horizon.style.transform = `rotate(${-roll}deg)`;

  els.yaw.textContent = `${Math.round(a.yaw)}°`;
  els.pitch.textContent = `${Math.round(a.pitch)}°`;
  els.roll.textContent = roll === null ? '--°' : `${Math.round(roll)}°`;
  els.roll.classList.toggle('warn', !a.rollOk);

  els.shutter.classList.toggle('ready', a.nearestDeg <= CAPTURE.alignDeg);
  els.status.textContent = statusText(a, pose);
}

function statusText(a: Assessment, pose: PoseSample): string {
  if (notice && performance.now() < notice.until) return notice.text;
  if (busy) return 'Saving…';
  if (window.innerHeight < window.innerWidth) return 'Hold your phone upright';
  switch (a.status) {
    case 'complete':
      return 'All photos taken!';
    case 'level':
      return 'Straighten your phone to match the line';
    case 'steady':
      return 'Hold still…';
    case 'fire':
      return 'Taking photo…';
    case 'search':
      if (pose.speedDegPerSec > 60) return 'A little slower';
      if (a.guided?.pitch === 90) return 'Point the camera straight up';
      if (a.guided?.pitch === -90) return 'Point the camera straight down';
      return 'Turn to the highlighted circle';
  }
}

// ---------- Capture ----------
async function capture(target: Target, pose: PoseSample) {
  if (busy || !camera) return;
  busy = true;
  try {
    const bitmap = await grabFrame(els.video);
    feedback.shutter(els.flash);
    const enc = await encoder.encode(bitmap);
    const captured = {
      targetId: target.id,
      target: { yaw: target.yaw, pitch: target.pitch },
      quat: pose.q,
      quatRaw: pose.qRaw,
      euler: pose.euler,
      roll: rollOf(pose.q),
      speedDegPerSec: pose.speedDegPerSec,
      capturedAt: Date.now(),
      width: enc.width,
      height: enc.height,
      full: enc.full,
      preview: enc.preview,
    };
    session.add(captured);
    if (!stats.firstPhotoAt) {
      stats.firstPhotoAt = Date.now();
      track('first-photo');
    }
    outputs.invalidate(session.id);
    persist(persistence?.addFrame(captured));
    const el = markerEls.get(target.id)!;
    el.classList.remove('just-captured');
    void el.offsetWidth;
    el.classList.add('just-captured');
    updateCounts();
  } catch (err) {
    showNotice(`Capture failed (${String(err)}). Try again.`, 4000);
    track('photo-failed', { kind: errorKind(err) });
    console.error(err);
  } finally {
    busy = false;
  }
}

els.shutter.addEventListener('click', () => {
  const pose = tracker.latest;
  const a = lastAssessment;
  if (!armed || !pose || !a?.nearest) return;
  if (a.nearestDeg > CAPTURE.manualMaxDeg) {
    showNotice('No target nearby');
    return;
  }
  void capture(a.nearest, pose);
});

function updateCounts() {
  const n = session.frames.size;
  const total = targets.length;
  els.count.textContent = `${n} / ${total}`;
  els.captured.textContent = `${n} / ${total}`;
  els.progress.style.width = `${(100 * n) / total}%`;
  els.exportBtn.disabled = n === 0;
  els.viewBtn.disabled = n === 0;
  if (!session.complete || doneDismissed) return;
  if (!stats.completed) {
    stats.completed = true;
    track('capture-complete', {
      duration: secondsBucket((Date.now() - stats.firstPhotoAt) / 1000),
      retakes: stats.retakes,
      nth: analytics().nextCaptureNumber(),
    });
  }
  if (!namePrompted) {
    // Name it first, then offer the next steps.
    void askName().then(() => {
      if (session.complete && !doneDismissed && router.route?.name === 'capture') els.done.classList.add('show');
    });
  } else if (!naming) setTimeout(() => els.done.classList.add('show'), 400);
}

/**
 * Ask for a name for the current capture, once. Skipping leaves it unnamed,
 * so it goes by its place name (looked up now, while likely still online).
 */
async function askName(): Promise<void> {
  const s = store;
  const sess = session;
  if (namePrompted || !s || !sess.frames.size) return;
  namePrompted = true;
  naming = true;
  try {
    await flushWrites();
    const rec = await s.getSession(sess.id);
    if (!rec) return;
    const place = (rec.place ? Promise.resolve(rec) : ensurePlace(s, rec)).then((r) => r?.place?.label);
    const name = await openNamePrompt(place);
    track('name', { named: !!name });
    if (name) await s.updateSession(sess.id, { name, updatedAt: Date.now() });
  } finally {
    naming = false;
  }
}

// ---------- Export / viewer (live session) ----------
function liveExportContext(): ExportContext {
  const d = deviceInfo();
  return {
    grid: DEFAULT_GRID,
    trackSettings: d.trackSettings,
    yawZeroing: tracker.zeroing,
    userAgent: d.userAgent,
    screen: d.screen,
    location: geo.latest,
  };
}

function retake(targetId: string) {
  stats.retakes++;
  track('retake', { from: 'gap' });
  session.remove(targetId);
  persist(persistence?.removeFrame(targetId));
  outputs.invalidate(session.id);
  doneDismissed = false;
  updateCounts();
}

function openLiveViewer() {
  els.done.classList.remove('show');
  void viewer.open(session, { kind: 'live', onRetake: retake, location: () => geo.latest });
}

els.exportBtn.addEventListener('click', () => void openExport(session, liveExportContext()));
els.doneExport.addEventListener('click', () => void openExport(session, liveExportContext()));
els.viewBtn.addEventListener('click', openLiveViewer);
els.doneView.addEventListener('click', () => {
  track('done-choice', { choice: 'view' });
  if (!store) return openLiveViewer();
  // Finished: hand off to the stored viewer. Replace so Back goes to the list.
  els.done.classList.remove('show');
  const id = session.id;
  void flushWrites().then(() => router.replace({ name: 'viewer', id }));
});
els.doneList.addEventListener('click', () => {
  track('done-choice', { choice: 'list' });
  router.back();
});
els.doneClose.addEventListener('click', () => {
  track('done-choice', { choice: 'retake' });
  doneDismissed = true;
  els.done.classList.remove('show');
});
els.restart.addEventListener('click', async () => {
  if (
    session.frames.size &&
    !session.complete &&
    !(await openConfirm({
      title: 'Start a new sphere?',
      message: 'This one stays saved in your spheres.',
      confirmLabel: 'Start new',
    }))
  )
    return;
  track('done-choice', { choice: 'another' });
  await askName();
  finishSession(session);
  newSession();
  tracker.reset();
  doneDismissed = false;
  els.done.classList.remove('show');
  updateCounts();
});

/**
 * After a capture: look up its place name, then start creating the
 * full-quality sphere. That's the default next step for every capture.
 */
function finishSession(sess: CaptureSession) {
  if (!sess.frames.size) return;
  void flushWrites().then(() => {
    lookUpPlace(sess.id);
    if (sess.frames.size < 2 || !store) return;
    jobs.run(sess).catch((err: unknown) => {
      if (isAbort(err)) return;
      console.error(err);
      notify(`Couldn't create the full-quality sphere: ${String(err)}`, 6000);
    });
  });
}

/** Reverse-geocode a just-finished capture while we're likely still online. */
function lookUpPlace(id: string) {
  const s = store;
  if (!s) return;
  void s.getSession(id).then((rec) => rec && ensurePlace(s, rec));
}

async function initStorage() {
  try {
    store = new Store(await openDb());
    await store.migrate();
    attachPersistence();
  } catch (err) {
    console.error('IndexedDB unavailable', err);
    track('storage-unavailable', { kind: errorKind(err) });
    store = null;
  }
}

// ---------- Capture screen lifecycle ----------
function stopCamera() {
  const stream = els.video.srcObject as MediaStream | null;
  stream?.getTracks().forEach((t) => t.stop());
  els.video.srcObject = null;
  camera = null;
}

async function enterCapture() {
  newSession();
  tracker.reset();
  doneDismissed = false;
  armed = false;
  els.startErr.textContent = '';
  document.body.classList.remove('capture-armed');
  updateCounts();
  // Permissions already granted: skip the intro and go straight to the camera.
  // (Hide the intro while checking so it doesn't flash.)
  document.body.classList.add('capture-checking');
  const ready = await permissionsReady();
  document.body.classList.remove('capture-checking');
  if (ready && router.route?.name === 'capture') {
    void begin();
    return;
  }
  // Tips start open; collapse once there's at least one capture.
  els.tips.open = true;
  if (store && (await store.listSessions()).length > 0) els.tips.open = false;
}

function leaveCapture() {
  armed = false;
  window.removeEventListener('deviceorientation', onOrientation, true);
  stopCamera();
  geo.stop();
  if (viewer.isLive) viewer.close();
  els.done.classList.remove('show');
  closeExport();
  document.body.classList.remove('capture-armed');
  finishSession(session);
}

async function exitCapture() {
  const n = session.frames.size;
  if (n > 0 && !session.complete) {
    const choice = await openChoice({
      title: 'Leave now?',
      message: `You've taken ${n} of ${targets.length} photos. If you save them you can view them, but you can't add more later.`,
      choices: [
        { key: 'save', label: 'Leave and save', style: 'danger-outline' },
        { key: 'discard', label: 'Leave and discard', style: 'danger' },
        { key: 'stay', label: 'Keep going' },
      ],
    });
    if (choice === null || choice === 'stay') return;
    track('capture-left', { choice, photos: photoBucket(n), of: targets.length, retakes: stats.retakes });
    if (choice === 'save') track('capture-saved-partial', { nth: analytics().nextCaptureNumber() });
    if (choice === 'discard') {
      await discardSession();
      if (router.route?.name === 'capture') router.back();
      return;
    }
  }
  await askName();
  if (router.route?.name === 'capture') router.back();
}

/** Throw away the current capture and start an empty one in its place. */
async function discardSession() {
  const sess = session;
  // Detach first so no more writes land, and leaving finishes an empty session.
  newSession();
  await flushWrites();
  outputs.invalidate(sess.id);
  await store?.deleteSession(sess.id);
}

async function begin() {
  els.startErr.textContent = '';
  feedback.unlock();
  track('capture-start');
  void requestPersistence().then((granted) => track('storage-persist', { granted }));
  try {
    // Motion permission must be requested synchronously-ish within the tap on iOS,
    // so ask before the (slower) camera prompt.
    await requestMotionPermission();
  } catch (err) {
    els.startErr.textContent = (err as Error).message;
    return;
  }
  try {
    camera = await startCamera(els.video);
  } catch (err) {
    track('camera-failed', { kind: (err as Error).name || 'Error' });
    els.startErr.textContent = `Camera access failed: ${(err as Error).message}`;
    return;
  }
  if (router.route?.name !== 'capture') return stopCamera();
  // Location is optional: denial or no fix just means an untagged capture.
  geo.start();
  tracker.reset();
  window.addEventListener('deviceorientation', onOrientation, true);
  document.body.classList.add('capture-armed');
  armed = true;
  track('capture-ready');
  updateCounts();
  setTimeout(() => {
    if (armed && !tracker.latest) {
      track('no-motion-data');
      els.status.textContent = 'No motion sensor data. This device may not support capture.';
    }
  }, 2000);
}

els.startBtn.addEventListener('click', () => void begin());
// The shutter sound must be unlocked inside a tap; capture may now start
// without the Start tap, so also unlock on the taps that open capture.
document.addEventListener(
  'click',
  (e) => {
    if ((e.target as Element | null)?.closest?.('#capture-fab, #restart-btn')) feedback.unlock();
  },
  true,
);
els.introBack.addEventListener('click', () => router.back());
els.exit.addEventListener('click', () => void exitCapture());

// ---------- Routing ----------
function onRoute(route: Route, prev: Route | null) {
  closeMenu();
  closeShare();
  document.body.dataset.route = route.name;
  analytics().pageview(pagePath(location.hash));
  if (prev?.name === 'capture' && route.name !== 'capture') leaveCapture();
  if (prev?.name === 'viewer' || (viewer.isOpen && !viewer.isLive)) viewer.close();
  switch (route.name) {
    case 'list':
      void list.render();
      break;
    case 'capture':
      void enterCapture();
      break;
    case 'viewer':
      void openStored(route.id);
      break;
  }
}

async function openStored(id: string) {
  const loaded = store && (await loadSession(store, id));
  if (router.route?.name !== 'viewer' || router.route.id !== id) return;
  if (!loaded || loaded.session.frames.size === 0) {
    notify('Capture not found');
    router.replace({ name: 'list' });
    return;
  }
  await viewer.open(loaded.session, { kind: 'stored', record: loaded.record });
}

// ?debug shows raw pose readouts and the raw-photo export in the capture HUD.
if (new URLSearchParams(location.search).has('debug')) {
  document.body.classList.add('debug');
  $('hud-debug').hidden = false;
  els.exportBtn.hidden = false;
  els.doneExport.hidden = false;
}

startAnalytics();
updateCounts();
requestAnimationFrame(frame);
setupPwa(() => !armed || session.frames.size === 0);
void initStorage()
  .then(() =>
    // No cross-reload resume: a reload on #/capture lands on the list.
    router.start((r) => (!r || r.name === 'capture' ? { name: 'list' } : r)),
  )
  .finally(hideSplash);

/** Fade out the inline splash from index.html once the first screen has painted. */
function hideSplash() {
  const splash = document.getElementById('splash');
  if (!splash) return;
  requestAnimationFrame(() => {
    splash.classList.add('hide');
    setTimeout(() => splash.remove(), 400);
  });
}
