import type { Request, Response, NextFunction } from 'express';

/**
 * Local-only request guard for the Krisha server.
 *
 * Binding to 127.0.0.1 stops other machines, but any web page open in your
 * browser can still send requests to http://127.0.0.1:3000. This middleware
 * closes two ways that happens:
 *
 *  1. DNS rebinding: an attacker's domain re-resolves to 127.0.0.1, so the
 *     browser sends requests with `Host: evil.example`. We only accept the
 *     exact loopback hosts below.
 *  2. Cross-site requests (CSRF): a page on another origin POSTs to the
 *     server. Browsers always attach `Origin` / `Sec-Fetch-Site` to those, so
 *     we reject anything that isn't same-origin.
 *
 * Requests with no Origin and no Sec-Fetch-Site (curl, PowerShell, the tray,
 * the test scripts) are allowed: they are not browser-driven cross-site
 * requests. Host is still enforced for everyone.
 *
 * Usage (as the FIRST middleware, before express.json() and any routes):
 *
 *   import { localOnlyGuard } from './localOnlyGuard';
 *   app.use(localOnlyGuard(PORT));
 *
 * If you override KRISHA_BIND or serve the UI from another origin, pass the
 * extra hosts/origins explicitly:
 *
 *   app.use(localOnlyGuard(PORT, { extraHosts: ['krisha.local:3000'] }));
 */
export interface LocalOnlyGuardOptions {
  /** Additional exact Host header values to accept (host:port). */
  extraHosts?: string[];
  /** Additional exact Origin values to accept (scheme://host:port). */
  extraOrigins?: string[];
  /** Called when a request is rejected (wire this to your audit log). */
  onReject?: (info: { reason: string; host?: string; origin?: string; path: string }) => void;
}

export function localOnlyGuard(port: number, opts: LocalOnlyGuardOptions = {}) {
  const hosts = new Set<string>([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`,
    ...(opts.extraHosts ?? []).map((h) => h.toLowerCase()),
  ]);
  const origins = new Set<string>([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://[::1]:${port}`,
    ...(opts.extraOrigins ?? []),
  ]);

  const reject = (
    req: Request,
    res: Response,
    reason: string,
    origin?: string,
  ) => {
    opts.onReject?.({ reason, host: req.headers.host, origin, path: req.path });
    // Deliberately terse: don't help a probing page learn what is allowed.
    res.status(403).json({ error: 'forbidden', reason });
  };

  return (req: Request, res: Response, next: NextFunction) => {
    // 1. DNS-rebinding defence: exact Host match.
    const host = (req.headers.host ?? '').toLowerCase();
    if (!hosts.has(host)) return reject(req, res, 'bad_host');

    // 2. Cross-site defence.
    const site = req.headers['sec-fetch-site'];
    if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') {
      return reject(req, res, 'cross_site');
    }

    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin !== 'null' && !origins.has(origin)) {
      return reject(req, res, 'bad_origin', origin);
    }
    // `Origin: null` comes from sandboxed iframes and file:// pages: refuse.
    if (origin === 'null') return reject(req, res, 'null_origin', origin);

    next();
  };
}
