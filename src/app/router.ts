/**
 * Hash router. Three routes:
 *   #/          list of captures (home)
 *   #/capture   capture screen
 *   #/s/:id     viewer for a stored capture
 *
 * history.state carries a depth counter so `back()` knows whether there is an
 * in-app page to return to, or whether it must replace with a fallback route
 * (e.g. a deep link or a reload landed us here).
 */
export type Route = { name: 'list' } | { name: 'capture' } | { name: 'viewer'; id: string };

export function parseRoute(hash: string): Route | null {
  const h = hash.replace(/^#/, '');
  if (h === '' || h === '/') return { name: 'list' };
  if (h === '/capture') return { name: 'capture' };
  const m = /^\/s\/([^/]+)$/.exec(h);
  if (m) return { name: 'viewer', id: decodeURIComponent(m[1]!) };
  return null;
}

export function routeHash(r: Route): string {
  switch (r.name) {
    case 'list':
      return '#/';
    case 'capture':
      return '#/capture';
    case 'viewer':
      return `#/s/${encodeURIComponent(r.id)}`;
  }
}

interface NavState {
  depth: number;
}

export type RouteHandler = (route: Route, prev: Route | null) => void;

export class Router {
  private current: Route | null = null;

  constructor(
    private onRoute: RouteHandler,
    private win: Pick<Window, 'location' | 'history' | 'addEventListener'> = window,
  ) {
    win.addEventListener('popstate', () => this.dispatch());
    win.addEventListener('hashchange', () => this.dispatch());
  }

  get route(): Route | null {
    return this.current;
  }

  private get depth(): number {
    return (this.win.history.state as NavState | null)?.depth ?? 0;
  }

  /** Resolve the initial URL. `rewrite` lets the app redirect (e.g. no resume on #/capture). */
  start(rewrite: (r: Route | null) => Route = (r) => r ?? { name: 'list' }): void {
    const parsed = parseRoute(this.win.location.hash);
    const r = rewrite(parsed);
    this.win.history.replaceState({ depth: 0 } satisfies NavState, '', routeHash(r));
    this.dispatch();
  }

  push(r: Route): void {
    this.win.history.pushState({ depth: this.depth + 1 } satisfies NavState, '', routeHash(r));
    this.dispatch();
  }

  replace(r: Route): void {
    this.win.history.replaceState({ depth: this.depth } satisfies NavState, '', routeHash(r));
    this.dispatch();
  }

  /** Go back in history if we got here in-app; otherwise replace with `fallback`. */
  back(fallback: Route = { name: 'list' }): void {
    if (this.depth > 0) this.win.history.back();
    else this.replace(fallback);
  }

  private dispatch(): void {
    const next = parseRoute(this.win.location.hash) ?? { name: 'list' };
    const prev = this.current;
    if (prev && routeHash(prev) === routeHash(next)) return;
    this.current = next;
    this.onRoute(next, prev);
  }
}
