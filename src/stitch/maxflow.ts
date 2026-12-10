/**
 * Max-flow / min-cut (Dinic) on a small directed graph with float capacities.
 * Used by seam finding (alpha-expansion graph cuts).
 */
export class FlowGraph {
  private head: Int32Array;
  private next: Int32Array;
  private to: Int32Array;
  private cap: Float64Array;
  private m = 0;
  private level: Int32Array;
  private iter: Int32Array;
  private queue: Int32Array;

  /** `edgeHint`: expected number of addEdge calls (grows if exceeded). */
  constructor(readonly n: number, edgeHint = 4 * n) {
    this.head = new Int32Array(n).fill(-1);
    this.level = new Int32Array(n);
    this.iter = new Int32Array(n);
    this.queue = new Int32Array(n);
    const cap = Math.max(16, 2 * edgeHint);
    this.next = new Int32Array(cap);
    this.to = new Int32Array(cap);
    this.cap = new Float64Array(cap);
  }

  private grow(): void {
    const n = this.to.length * 2;
    const next = new Int32Array(n);
    next.set(this.next);
    const to = new Int32Array(n);
    to.set(this.to);
    const cap = new Float64Array(n);
    cap.set(this.cap);
    this.next = next;
    this.to = to;
    this.cap = cap;
  }

  /** Edge u→v with capacity c (and reverse capacity rc). */
  addEdge(u: number, v: number, c: number, rc = 0): void {
    if (this.m + 2 > this.to.length) this.grow();
    const e = this.m;
    this.to[e] = v;
    this.cap[e] = c;
    this.next[e] = this.head[u]!;
    this.head[u] = e;
    this.to[e + 1] = u;
    this.cap[e + 1] = rc;
    this.next[e + 1] = this.head[v]!;
    this.head[v] = e + 1;
    this.m += 2;
  }

  private bfs(s: number, t: number): boolean {
    const level = this.level;
    level.fill(-1);
    const q = this.queue;
    let qh = 0;
    let qt = 0;
    q[qt++] = s;
    level[s] = 0;
    while (qh < qt) {
      const u = q[qh++]!;
      for (let e = this.head[u]!; e !== -1; e = this.next[e]!) {
        const v = this.to[e]!;
        if (this.cap[e]! > 1e-9 && level[v] === -1) {
          level[v] = level[u]! + 1;
          q[qt++] = v;
        }
      }
    }
    return level[t] !== -1;
  }

  /** Iterative blocking-flow DFS from s. */
  private dfs(s: number, t: number): number {
    const { level, iter, to, cap, next } = this;
    const stackNode: number[] = [s];
    const stackEdge: number[] = [];
    let total = 0;
    while (stackNode.length) {
      const u = stackNode[stackNode.length - 1]!;
      if (u === t) {
        // Bottleneck along the path, then augment.
        let f = Infinity;
        for (const e of stackEdge) f = Math.min(f, cap[e]!);
        for (const e of stackEdge) {
          cap[e] = cap[e]! - f;
          cap[e ^ 1] = cap[e ^ 1]! + f;
        }
        total += f;
        // Pop back to the first saturated edge.
        let k = 0;
        while (k < stackEdge.length && cap[stackEdge[k]!]! > 1e-9) k++;
        stackEdge.length = k;
        stackNode.length = k + 1;
        continue;
      }
      let advanced = false;
      for (let e = iter[u]!; e !== -1; e = next[e]!) {
        iter[u] = e;
        const v = to[e]!;
        if (cap[e]! > 1e-9 && level[v] === level[u]! + 1) {
          stackNode.push(v);
          stackEdge.push(e);
          advanced = true;
          break;
        }
      }
      if (!advanced) {
        iter[u] = -1;
        level[u] = -1; // dead end
        stackNode.pop();
        if (stackEdge.length) {
          stackEdge.pop();
          // Retry the parent's current edge next time is wasteful: skip it.
          const p = stackNode[stackNode.length - 1]!;
          const e = iter[p]!;
          if (e !== -1) iter[p] = next[e]!;
        }
      }
    }
    return total;
  }

  maxflow(s: number, t: number): number {
    let flow = 0;
    while (this.bfs(s, t)) {
      this.iter.set(this.head);
      flow += this.dfs(s, t);
    }
    return flow;
  }

  /** After maxflow: true if node is on the source side of the min cut. */
  sourceSide(s: number): Uint8Array {
    const seen = new Uint8Array(this.n);
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const u = stack.pop()!;
      for (let e = this.head[u]!; e !== -1; e = this.next[e]!) {
        const v = this.to[e]!;
        if (!seen[v] && this.cap[e]! > 1e-9) {
          seen[v] = 1;
          stack.push(v);
        }
      }
    }
    return seen;
  }
}
