// Minimal CDP client for the real Krix app running in Edge.
// Uses Node 22+ global WebSocket + fetch. No external deps.
import { setTimeout as sleep } from 'node:timers/promises';

export async function findPageTarget(port = 9222) {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const page =
        list.find((t) => t.type === 'page' && t.url.includes('127.0.0.1:3000')) ||
        list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  throw new Error('no CDP page target found');
}

export class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const l of this.listeners) l(msg);
      }
    });
  }

  static async connect(port = 9222) {
    const target = await findPageTarget(port);
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    const cdp = new CDP(ws);
    cdp.target = target;
    return cdp;
  }

  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 120000);
    });
  }

  on(fn) { this.listeners.push(fn); return () => { this.listeners = this.listeners.filter((l) => l !== fn); }; }

  async evaluate(expression, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      allowUnsafeEvalBlockedByCSP: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`page eval error: ${JSON.stringify(res.exceptionDetails).slice(0, 500)}`);
    }
    return res.result?.value;
  }

  async navigate(url) {
    await this.send('Page.navigate', { url });
    await sleep(1500);
  }

  async reload() {
    await this.send('Page.reload', { ignoreCache: false });
    await sleep(2500);
  }

  /** Collect network requests matching a predicate while `fn` runs. */
  async capture(predicate, fn, timeoutMs = 90000) {
    const hits = [];
    const off = this.on((msg) => {
      if (msg.method === 'Network.requestWillBeSent') {
        const r = msg.params.request;
        if (predicate(r)) {
          hits.push({ url: r.url, method: r.method, postData: r.postData, headers: r.headers });
        }
      }
    });
    try {
      await this.send('Network.enable');
      const result = await Promise.race([
        fn(),
        sleep(timeoutMs).then(() => ({ timedOut: true })),
      ]);
      return { hits, result };
    } finally {
      off();
    }
  }

  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

export { sleep };
