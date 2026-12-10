import { describe, expect, it } from 'vitest';
import { type Route, Router, parseRoute, routeHash } from './router';

/** Minimal window stand-in with a real history stack. */
function fakeWindow(initialHash = '') {
  const stack: { state: unknown; hash: string }[] = [{ state: null, hash: initialHash }];
  let i = 0;
  const listeners: Record<string, (() => void)[]> = {};
  const win = {
    location: {
      get hash() {
        return stack[i]!.hash;
      },
    },
    history: {
      get state() {
        return stack[i]!.state;
      },
      pushState(state: unknown, _t: string, url: string) {
        stack.splice(i + 1);
        stack.push({ state, hash: url });
        i++;
      },
      replaceState(state: unknown, _t: string, url: string) {
        stack[i] = { state, hash: url };
      },
      back() {
        if (i > 0) i--;
        for (const f of listeners.popstate ?? []) f();
      },
    },
    addEventListener(type: string, f: () => void) {
      (listeners[type] ??= []).push(f);
    },
  };
  return win as unknown as Window;
}

describe('parseRoute', () => {
  it('parses the three routes', () => {
    expect(parseRoute('')).toEqual({ name: 'list' });
    expect(parseRoute('#/')).toEqual({ name: 'list' });
    expect(parseRoute('#/capture')).toEqual({ name: 'capture' });
    expect(parseRoute('#/s/abc-123')).toEqual({ name: 'viewer', id: 'abc-123' });
    expect(parseRoute('#/nope')).toBeNull();
  });

  it('round-trips through routeHash', () => {
    const routes: Route[] = [{ name: 'list' }, { name: 'capture' }, { name: 'viewer', id: 'a b/c' }];
    for (const r of routes) expect(parseRoute(routeHash(r))).toEqual(r);
  });
});

describe('Router', () => {
  it('push/back returns to the previous route', () => {
    const seen: string[] = [];
    const r = new Router((route) => seen.push(route.name), fakeWindow());
    r.start();
    r.push({ name: 'capture' });
    r.back();
    expect(seen).toEqual(['list', 'capture', 'list']);
  });

  it('back with no in-app history replaces with the fallback', () => {
    const seen: Route[] = [];
    const r = new Router((route) => seen.push(route), fakeWindow('#/s/x'));
    r.start();
    r.back();
    expect(seen).toEqual([{ name: 'viewer', id: 'x' }, { name: 'list' }]);
  });

  it('replace keeps history depth (capture → viewer, back → list)', () => {
    const seen: string[] = [];
    const r = new Router((route) => seen.push(route.name), fakeWindow());
    r.start();
    r.push({ name: 'capture' });
    r.replace({ name: 'viewer', id: 's1' });
    r.back();
    expect(seen).toEqual(['list', 'capture', 'viewer', 'list']);
  });

  it('start() can rewrite the initial route (no resume on #/capture)', () => {
    const seen: string[] = [];
    const win = fakeWindow('#/capture');
    const r = new Router((route) => seen.push(route.name), win);
    r.start((p) => (!p || p.name === 'capture' ? { name: 'list' } : p));
    expect(seen).toEqual(['list']);
    expect(win.location.hash).toBe('#/');
  });
});
