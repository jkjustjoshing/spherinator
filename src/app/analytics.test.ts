import { describe, expect, it } from 'vitest';
import { Analytics, type AnalyticsEnv, type SendResult, bucket, cleanProps, pagePath, photoBucket } from './analytics';

function memStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

function setup(over: Partial<AnalyticsEnv> = {}) {
  const sent: { type: string; payload: Record<string, unknown> }[] = [];
  let result: SendResult = 'ok';
  let t = 1_000_000;
  const storage = memStorage();
  const env: AnalyticsEnv = {
    enabled: true,
    send: async (body) => {
      if (result === 'ok') sent.push(JSON.parse(body));
      return result;
    },
    storage,
    hostname: 'spherinator.app',
    language: 'en-US',
    screen: '393x852',
    referrer: 'https://news.example',
    common: { platform: 'ios', installed: false },
    now: () => t,
    newId: () => 'device-1',
    ...over,
  };
  const a = new Analytics(env);
  return {
    a,
    sent,
    storage,
    setResult: (r: SendResult) => (result = r),
    advance: (ms: number) => (t += ms),
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('Analytics', () => {
  it('sends pageviews (referrer on the first only) and events with common props', async () => {
    const { a, sent } = setup();
    a.pageview('/');
    a.pageview('/capture');
    a.track('first-photo', { n: 1 });
    await tick();
    await a.flush();
    expect(sent.map((s) => s.payload.url)).toEqual(['/', '/capture', '/capture']);
    expect(sent[0]!.payload.referrer).toBe('https://news.example');
    expect(sent[1]!.payload.referrer).toBeUndefined();
    expect(sent[2]!.payload).toMatchObject({
      website: '2c5b74e4-deb7-44fc-ad3b-095e8bd3b895',
      name: 'first-photo',
      data: { platform: 'ios', installed: false, n: 1 },
    });
    expect(sent[2]!.type).toBe('event');
  });

  it('queues while offline, persists the queue, and sends late events with their time', async () => {
    const { a, sent, storage, setResult, advance } = setup();
    setResult('retry');
    a.track('capture-start');
    await tick();
    expect(sent).toHaveLength(0);
    expect(JSON.parse(storage.m.get('spherinator.analyticsQueue')!)).toHaveLength(1);

    advance(5 * 60_000);
    setResult('ok');
    await a.flush();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.timestamp).toBe(1000);
    expect(JSON.parse(storage.m.get('spherinator.analyticsQueue')!)).toHaveLength(0);
  });

  it('picks up a queue saved by an earlier visit', async () => {
    const first = setup();
    first.setResult('retry');
    first.a.track('capture-start');
    await tick();
    const sent: unknown[] = [];
    const again = new Analytics({
      enabled: true,
      send: async (b) => (sent.push(b), 'ok'),
      storage: first.storage,
      hostname: 'h',
      language: 'en',
      screen: '1x1',
      referrer: '',
      common: {},
      now: () => 0,
      newId: () => 'unused',
    });
    await again.flush();
    expect(sent).toHaveLength(1);
  });

  it('drops payloads the server rejects instead of retrying forever', async () => {
    const { a, storage, setResult } = setup();
    setResult('drop');
    a.track('x');
    await tick();
    await a.flush();
    expect(JSON.parse(storage.m.get('spherinator.analyticsQueue')!)).toHaveLength(0);
  });

  it('sends nothing when disabled, but logs what it would send', async () => {
    const { a, sent, storage } = setup({ enabled: false });
    a.track('capture-start', { auto: true });
    await a.flush();
    expect(sent).toHaveLength(0);
    expect(storage.m.has('spherinator.analyticsQueue')).toBe(false);
    expect(a.log).toEqual([{ name: 'capture-start', url: '/', data: { platform: 'ios', installed: false, auto: true } }]);
  });

  it('sends a random device ID that persists across visits', async () => {
    const first = setup();
    first.a.track('x');
    await tick();
    expect(first.sent[0]!.payload.id).toBe('device-1');
    let made = 0;
    const later = new Analytics({
      enabled: true,
      send: async () => 'ok',
      storage: first.storage,
      hostname: 'h',
      language: 'en',
      screen: '1x1',
      referrer: '',
      common: {},
      now: () => 0,
      newId: () => (made++, 'device-2'),
    });
    expect(later['base']().id).toBe('device-1');
    expect(made).toBe(0);
  });

  it('sends no ID when storage is unavailable', async () => {
    const { a, sent } = setup({ storage: null });
    a.track('x');
    await tick();
    expect(sent[0]!.payload.id).toBeUndefined();
  });

  it('counts captures on this device', () => {
    const { a } = setup();
    expect(a.nextCaptureNumber()).toBe(1);
    expect(a.nextCaptureNumber()).toBe(2);
  });
});

describe('helpers', () => {
  it('buckets', () => {
    expect(bucket(0, [1, 5])).toBe('0-1');
    expect(photoBucket(1)).toBe('1');
    expect(photoBucket(3)).toBe('2-5');
    expect(photoBucket(29)).toBe('16-29');
    expect(photoBucket(30)).toBe('30+');
  });

  it('strips ids from page paths', () => {
    expect(pagePath('')).toBe('/');
    expect(pagePath('#/')).toBe('/');
    expect(pagePath('#/capture')).toBe('/capture');
    expect(pagePath('#/s/1b2c-uuid')).toBe('/sphere');
  });

  it('cleans props: caps strings, drops non-values', () => {
    const long = 'x'.repeat(200);
    expect(cleanProps({ a: long, b: NaN, c: 3, d: true } as never)).toEqual({ a: 'x'.repeat(60), c: 3, d: true });
  });
});
