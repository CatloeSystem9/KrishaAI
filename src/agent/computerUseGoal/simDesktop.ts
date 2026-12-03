/**
 * simDesktop.ts — TEST ONLY. A small fake Windows desktop that implements
 * ComputerDriver, so the goal runner can be exercised without a real PC.
 *
 * NOT PART OF THE PRODUCTION BUILD: nothing in `src/` imports this module, so
 * it is never bundled (vite/esbuild only ship what is reachable from the
 * entry points). It lives beside the code it tests so its relative imports
 * stay identical to the reference implementation.
 *
 * It models what makes real computer use hard: the Start menu, apps that open
 * late, windows that steal focus, keystrokes that get dropped, a result that
 * updates after a lag, and a Calculator that is already showing an old result.
 * Calculator arithmetic uses Standard-mode "immediate execution" (so 2+3*4 = 20).
 */
import {
  AbortedError,
  hashString,
  type Action,
  type Clock,
  type ComputerDriver,
  type DriverCapabilities,
  type ElementQuery,
  type RawObservation,
} from './computerUseTypes';

export class FakeClock implements Clock {
  t = 1_700_000_000_000;
  onAdvance?: () => void;
  now(): number {
    return this.t;
  }
  async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new AbortedError();
    this.t += ms;
    this.onAdvance?.();
  }
}

/* ----------------------------- Calculator model ------------------------- */

const sym = (op: string): string => (op === '*' ? '×' : op === '/' ? '÷' : op);

function fmt(n: number): string {
  const r = Number(n.toPrecision(15));
  const s = String(r);
  const neg = s.startsWith('-');
  const [int, frac] = (neg ? s.slice(1) : s).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${grouped}${frac !== undefined ? '.' + frac : ''}`;
}

function apply(a: number, op: string, b: number): number | null {
  if (op === '/' && b === 0) return null;
  return op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : a / b;
}

export class CalcModel {
  acc: number | null = null;
  op: string | null = null;
  entry = '';
  display = '0';
  expr = '';
  just = false;
  error = false;

  clear(): void {
    this.acc = null;
    this.op = null;
    this.entry = '';
    this.display = '0';
    this.expr = '';
    this.just = false;
    this.error = false;
  }

  private fail(): void {
    this.error = true;
    this.display = 'Cannot divide by zero';
  }

  press(ch: string): void {
    if (this.error) return;
    if (/[0-9.]/.test(ch)) {
      if (this.just && this.op === null) {
        this.acc = null;
        this.expr = '';
        this.just = false;
      }
      if (ch === '.' && this.entry.includes('.')) return;
      this.entry += ch;
      this.display = this.entry;
      return;
    }
    if ('+-*/'.includes(ch)) {
      if (this.entry !== '') {
        if (this.op !== null && this.acc !== null) {
          const r = apply(this.acc, this.op, Number(this.entry));
          if (r === null) return this.fail();
          this.acc = r;
        } else {
          this.acc = Number(this.entry);
        }
        this.expr += `${this.entry} ${sym(ch)} `;
        this.entry = '';
        this.display = fmt(this.acc);
        this.op = ch;
        this.just = false;
      } else if (this.acc !== null) {
        this.op = ch;
        this.expr = `${fmt(this.acc)} ${sym(ch)} `;
        this.just = false;
      }
      return;
    }
    if (ch === '=') this.equals();
  }

  equals(): void {
    if (this.error) return;
    if (this.op !== null && this.entry !== '' && this.acc !== null) {
      const r = apply(this.acc, this.op, Number(this.entry));
      if (r === null) return this.fail();
      this.expr += `${this.entry} =`;
      this.acc = r;
      this.op = null;
      this.entry = '';
      this.display = fmt(r);
      this.just = true;
    } else if (this.entry !== '') {
      this.acc = Number(this.entry);
      this.expr = `${this.entry} =`;
      this.display = fmt(this.acc);
      this.entry = '';
      this.just = true;
    }
  }
}

/* -------------------------------- Desktop ------------------------------- */

const APPS: { match: RegExp; title: string; app: string }[] = [
  { match: /calc/i, title: 'Calculator', app: 'CalculatorApp.exe' },
  { match: /notepad/i, title: 'Untitled - Notepad', app: 'notepad.exe' },
  { match: /paint/i, title: 'Untitled - Paint', app: 'mspaint.exe' },
];

export interface SimOptions {
  clock: FakeClock;
  launchDelayMs?: number;
  /** A chat window grabs focus when an app opens: once, or on every launch. */
  stealFocus?: 'once' | 'always';
  /** Drop typed characters in Calculator: the first `count` once, or the first char of EVERY typing action. */
  dropChars?: { count: number; persistent?: boolean };
  /** Calculator is already open and active, showing this display (from an earlier calculation). */
  staleCalculator?: string;
  /** Launching never produces a window. */
  neverOpen?: boolean;
  /** Image-only driver: no visible text. */
  noText?: boolean;
  caps?: Partial<DriverCapabilities>;
  /** The window that is in front at the start (e.g. a terminal). */
  startWindow?: { title: string; app?: string };
  ignoreEscape?: boolean;
  /** Enter's result shows up this long after pressing it. */
  lagMs?: number;
  screen?: { width: number; height: number };
}

interface Win {
  title: string;
  app: string;
}

export class SimDesktop {
  readonly calc = new CalcModel();
  readonly windows: Win[] = [];
  active = -1;
  menu = { open: false, text: '' };
  readonly log: Action[] = [];
  readonly stray: { window: string; text: string }[] = [];
  observeCount = 0;
  private scheduled: { at: number; fn: () => void }[] = [];
  private dropRemaining: number;
  private stolen = false;
  readonly driver: ComputerDriver;
  readonly caps: DriverCapabilities;

  constructor(private o: SimOptions) {
    this.dropRemaining = o.dropChars?.persistent ? 0 : o.dropChars?.count ?? 0;
    this.caps = {
      activeWindow: true,
      visibleText: !o.noText,
      readElement: !o.noText,
      launch: true,
      focus: true,
      ...o.caps,
    };
    if (o.stealFocus) this.windows.push({ title: 'Messenger', app: 'messenger.exe' });
    if (o.startWindow) {
      this.windows.push({ title: o.startWindow.title, app: o.startWindow.app ?? '' });
      this.active = this.windows.length - 1;
    }
    if (o.staleCalculator !== undefined) {
      this.windows.push({ title: 'Calculator', app: 'CalculatorApp.exe' });
      this.active = this.windows.length - 1;
      this.calc.display = o.staleCalculator;
      this.calc.expr = '1 + 1 =';
    }
    const self = this;
    this.driver = {
      capabilities: this.caps,
      observe: () => self.observe(),
      perform: (a) => self.perform(a),
      readElementText: this.caps.readElement ? (q) => self.readElement(q) : undefined,
    };
  }

  pump(): void {
    const now = this.o.clock.now();
    const due = this.scheduled.filter((e) => e.at <= now).sort((a, b) => a.at - b.at);
    this.scheduled = this.scheduled.filter((e) => e.at > now);
    for (const e of due) e.fn();
  }

  private schedule(delay: number, fn: () => void): void {
    this.scheduled.push({ at: this.o.clock.now() + delay, fn });
  }

  private activeWin(): Win {
    if (this.menu.open) return { title: 'Search', app: 'SearchHost.exe' };
    return this.active >= 0 ? this.windows[this.active] : { title: 'Desktop', app: 'explorer.exe' };
  }

  private isCalcActive(): boolean {
    return !this.menu.open && this.activeWin().title === 'Calculator';
  }

  private openApp(name: string): void {
    const spec = APPS.find((a) => a.match.test(name));
    if (!spec || this.o.neverOpen) return;
    this.schedule(this.o.launchDelayMs ?? 600, () => {
      this.windows.push({ title: spec.title, app: spec.app });
      const steal = this.o.stealFocus === 'always' || (this.o.stealFocus === 'once' && !this.stolen);
      const messenger = this.windows.findIndex((w) => w.title === 'Messenger');
      if (steal && messenger >= 0) {
        this.stolen = true;
        this.active = messenger;
      } else {
        this.active = this.windows.length - 1;
      }
    });
  }

  async perform(a: Action): Promise<void> {
    this.pump();
    this.log.push(a);
    switch (a.type) {
      case 'click':
      case 'move':
      case 'scroll':
      case 'wait':
        return;
      case 'launch':
        if (!this.caps.launch) throw new Error('launch is not supported');
        this.openApp(a.app);
        return;
      case 'focus': {
        const i = this.windows.findIndex((w) => w.title.toLowerCase().includes(a.title.toLowerCase()));
        if (i < 0) throw new Error(`no window titled "${a.title}"`);
        this.menu.open = false;
        this.active = i;
        return;
      }
      case 'key':
        return this.key(a.keys);
      case 'type':
        return this.typeText(a.text);
    }
  }

  private key(keys: string): void {
    if (keys === 'win') {
      this.menu.open = !this.menu.open;
      this.menu.text = '';
      return;
    }
    if (keys === 'escape') {
      if (this.menu.open) this.menu.open = false;
      else if (this.isCalcActive() && !this.o.ignoreEscape) this.calc.clear();
      return;
    }
    if (keys === 'enter') {
      if (this.menu.open) {
        const text = this.menu.text;
        this.menu.open = false;
        this.openApp(text);
      } else if (this.isCalcActive()) {
        if (this.o.lagMs) this.schedule(this.o.lagMs, () => this.calc.press('='));
        else this.calc.press('=');
      } else {
        this.stray.push({ window: this.activeWin().title, text: '<enter>' });
      }
      return;
    }
    this.stray.push({ window: this.activeWin().title, text: `<${keys}>` });
  }

  private typeText(text: string): void {
    if (this.menu.open) {
      this.menu.text += text;
      return;
    }
    if (!this.isCalcActive()) {
      this.stray.push({ window: this.activeWin().title, text });
      return;
    }
    let drop = this.dropRemaining;
    if (this.o.dropChars?.persistent) drop = 1;
    for (const ch of text) {
      if (drop > 0) {
        drop--;
        if (!this.o.dropChars?.persistent) this.dropRemaining--;
        continue;
      }
      this.calc.press(ch);
    }
  }

  private screenText(): string {
    const w = this.activeWin();
    switch (w.title) {
      case 'Calculator':
        return `Calculator\nStandard Calculator\nExpression is ${this.calc.expr}\nDisplay is ${this.calc.display}\nMemory\nHistory\nOne\nTwo\nThree`;
      case 'Search':
        return `Search\nType here to search\n${this.menu.text}\nBest match`;
      case 'Messenger':
        return 'Messenger\nAlex: are you there?\nType a message';
      case 'Desktop':
        return 'Desktop\nRecycle Bin';
      default:
        return /powershell|command prompt/i.test(w.title) ? `${w.title}\nPS C:\\Users\\Expert>` : `${w.title}\nFile Edit View Help`;
    }
  }

  async observe(): Promise<RawObservation> {
    this.pump();
    this.observeCount++;
    const w = this.activeWin();
    const text = this.screenText();
    const fp = hashString(`${w.title}|${text}`);
    const base = { activeWindow: { title: w.title, app: w.app }, fingerprint: fp, screen: this.o.screen ?? { width: 1920, height: 1080 } };
    return this.o.noText ? { ...base, image: `pixels:${fp}` } : { ...base, visibleText: text };
  }

  async readElement(q: ElementQuery): Promise<string | null> {
    this.pump();
    if (q.automationId === 'CalculatorResults' && this.isCalcActive()) return `Display is ${this.calc.display}`;
    return null;
  }
}
