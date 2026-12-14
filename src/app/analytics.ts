/**
 * Usage analytics, sent straight to Umami Cloud's API (no third-party
 * script, no cookies). Only event names, counts, coarse buckets and a random
 * per-device ID are sent: never photos, coordinates, place names or the names
 * people type. The ID (kept in localStorage) lets Umami recognize a returning
 * device across visits, instead of its default IP + user-agent hash. Events queue in localStorage while offline and are sent once
 * the device is back online.
 */

const WEBSITE_ID = '2c5b74e4-deb7-44fc-ad3b-095e8bd3b895';
const ENDPOINT = 'https://cloud.umami.is/api/send';
const QUEUE_KEY = 'spherinator.analyticsQueue';
const COUNT_KEY = 'spherinator.captureCount';
const ID_KEY = 'spherinator.analyticsId';
const MAX_QUEUE = 200;
/** Events that waited longer than this carry their original time. */
const LATE_MS = 60_000;
const MAX_STRING = 60;

export type Props = Record<string, string | number | boolean>;

export interface Payload {
  website: string;
  hostname: string;
  language: string;
  screen: string;
  url: string;
  title: string;
  referrer?: string;
  name?: string;
  data?: Props;
  timestamp?: number;
  /** Distinct ID: Umami groups sessions by this instead of IP + user agent. */
  id?: string;
}

interface Queued {
  payload: Payload;
  at: number;
}

export type SendResult = 'ok' | 'retry' | 'drop';

export interface AnalyticsEnv {
  enabled: boolean;
  send: (body: string) => Promise<SendResult>;
  storage: Pick<Storage, 'getItem' | 'setItem'> | null;
  hostname: string;
  language: string;
  screen: string;
  referrer: string;
  /** Added to every event (platform, installed launch). */
  common: Props;
  now: () => number;
  newId: () => string;
}

/** Cap strings and drop anything that isn't a plain value. */
export function cleanProps(p: Props | undefined): Props | undefined {
  if (!p) return undefined;
  const out: Props = {};
  for (const [k, v] of Object.entries(p)) {
    if (typeof v === 'string') out[k] = v.slice(0, MAX_STRING);
    else if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
  }
  return out;
}

/** "2-5" style bucket: `edges` are the upper bounds of each bucket. */
export function bucket(n: number, edges: number[], start = 0): string {
  let lo = start;
  for (const hi of edges) {
    if (n <= hi) return lo === hi ? `${hi}` : `${lo}-${hi}`;
    lo = hi + 1;
  }
  return `${lo}+`;
}

export const photoBucket = (n: number) => bucket(n, [1, 5, 15, 29], 1);
export const secondsBucket = (s: number) => bucket(Math.round(s), [30, 60, 120, 300, 600]);

/** Route → page path with ids stripped, so all captures count as one page. */
export function pagePath(hash: string): string {
  const h = hash.replace(/^#/, '') || '/';
  if (h.startsWith('/s/')) return '/sphere';
  return h.split('?')[0]!;
}

export class Analytics {
  private queue: Queued[];
  private flushing = false;
  private url = '/';
  private referrer: string | undefined;
  private id: string | undefined;
  /** What would have been sent, for tests and dev (only kept when disabled). */
  readonly log: { name?: string; url: string; data?: Props }[] = [];

  constructor(private env: AnalyticsEnv) {
    this.queue = this.load();
    this.referrer = env.referrer || undefined;
    this.id = this.loadId();
  }

  pageview(url: string): void {
    this.url = url;
    this.enqueue({ ...this.base(), ...(this.referrer ? { referrer: this.referrer } : {}) });
    this.referrer = undefined; // only the landing page carries it
  }

  track(name: string, data?: Props): void {
    this.enqueue({ ...this.base(), name, data: cleanProps({ ...this.env.common, ...data }) });
  }

  /** Count of finished captures on this device, including this one. */
  nextCaptureNumber(): number {
    const n = Number(this.env.storage?.getItem(COUNT_KEY) ?? 0) + 1;
    try {
      this.env.storage?.setItem(COUNT_KEY, String(n));
    } catch {
      /* storage full or blocked */
    }
    return n;
  }

  async flush(): Promise<void> {
    if (!this.env.enabled || this.flushing) return;
    this.flushing = true;
    try {
      while (this.queue.length) {
        const q = this.queue[0]!;
        const late = this.env.now() - q.at > LATE_MS;
        const payload = late ? { ...q.payload, timestamp: Math.floor(q.at / 1000) } : q.payload;
        const res = await this.env.send(JSON.stringify({ type: 'event', payload }));
        if (res === 'retry') break;
        this.queue.shift();
        this.save();
      }
    } finally {
      this.flushing = false;
    }
  }

  private base(): Payload {
    const { hostname, language, screen } = this.env;
    return {
      website: WEBSITE_ID,
      hostname,
      language,
      screen,
      url: this.url,
      title: 'Spherinator',
      ...(this.id ? { id: this.id } : {}),
    };
  }

  /** This device's random ID, created on first use. None if storage is unavailable (it wouldn't persist). */
  private loadId(): string | undefined {
    const s = this.env.storage;
    if (!s) return undefined;
    try {
      let id = s.getItem(ID_KEY);
      if (!id) {
        id = this.env.newId();
        s.setItem(ID_KEY, id);
      }
      return id;
    } catch {
      return undefined;
    }
  }

  private enqueue(payload: Payload): void {
    if (!this.env.enabled) {
      this.log.push({ name: payload.name, url: payload.url, data: payload.data });
      return;
    }
    this.queue.push({ payload, at: this.env.now() });
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE);
    this.save();
    void this.flush();
  }

  private load(): Queued[] {
    if (!this.env.enabled) return [];
    try {
      const raw = this.env.storage?.getItem(QUEUE_KEY);
      const q = raw ? (JSON.parse(raw) as Queued[]) : [];
      return Array.isArray(q) ? q : [];
    } catch {
      return [];
    }
  }

  private save(): void {
    try {
      this.env.storage?.setItem(QUEUE_KEY, JSON.stringify(this.queue));
    } catch {
      /* storage full or blocked: events stay in memory */
    }
  }
}

async function sendToUmami(body: string): Promise<SendResult> {
  if (!navigator.onLine) return 'retry';
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    });
    if (res.ok) return 'ok';
    // Rate limited or server trouble: try later. Rejected payload: give up on it.
    return res.status === 429 || res.status >= 500 ? 'retry' : 'drop';
  } catch {
    return 'retry';
  }
}

function platform(): string {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  return 'other';
}

/** crypto.randomUUID needs iOS 15.4+; fall back to random bytes. */
function randomId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Only real visits to the deployed site are sent (not dev, previews on localhost, or automation). */
function shouldSend(): boolean {
  const host = location.hostname;
  return import.meta.env.PROD && !navigator.webdriver && host !== 'localhost' && host !== '127.0.0.1' && host !== '';
}

function referrerOrigin(): string {
  try {
    const r = document.referrer ? new URL(document.referrer) : null;
    return r && r.origin !== location.origin ? r.origin : '';
  } catch {
    return '';
  }
}

let instance: Analytics | null = null;

/** The app-wide instance, created on first use (browser only). */
export function analytics(): Analytics {
  instance ??= new Analytics({
    enabled: shouldSend(),
    send: sendToUmami,
    storage: safeStorage(),
    hostname: location.hostname,
    language: navigator.language,
    screen: `${screen.width}x${screen.height}`,
    referrer: referrerOrigin(),
    common: {
      platform: platform(),
      installed:
        matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true,
    },
    now: () => Date.now(),
    newId: randomId,
  });
  return instance;
}

export const track = (name: string, data?: Props) => {
  if (typeof window !== 'undefined') analytics().track(name, data);
};

/** Error name plus the start of its message (code-generated text, never user input). */
export function errorKind(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`.slice(0, MAX_STRING);
  return String(err).slice(0, MAX_STRING);
}

/** Send queued events now and whenever the connection comes back; report uncaught errors. */
export function startAnalytics(): void {
  addEventListener('online', () => void analytics().flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void analytics().flush();
  });
  addEventListener('appinstalled', () => track('app-installed'));
  addEventListener('error', (e) => track('error', { kind: errorKind(e.error ?? e.message) }));
  addEventListener('unhandledrejection', (e) => {
    if ((e.reason as Error | undefined)?.name !== 'AbortError') track('error', { kind: errorKind(e.reason) });
  });
  // Expose what would be sent, for e2e checks (nothing is sent in that case).
  if (!shouldSend()) (window as { __analytics?: Analytics }).__analytics = analytics();
  void analytics().flush();
}
