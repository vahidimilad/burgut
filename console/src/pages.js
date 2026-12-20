/** The page and the helper's files, read once at the start. */
import { readFileSync } from 'node:fs';

const file = (name) => readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const part = (body, type, more = {}) => ({ body, headers: { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', ...more } });
const POLICY = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; require-trusted-types-for 'script'; trusted-types 'none'";

export const loadPages = (origin) => new Map([
  ['/', part(file('./pages/index.html'), 'text/html', { 'Content-Security-Policy': POLICY })],
  ['/deck.css', part(file('./pages/deck.css'), 'text/css')],
  ['/deck.js', part(file('./pages/deck.js'), 'text/javascript')],
  ['/apps.js', part(file('./pages/apps.js'), 'text/javascript')],
  ['/care.js', part(file('./pages/care.js'), 'text/javascript')],
  ['/shell.js', part(file('./pages/shell.js'), 'text/javascript')],
  ['/kit.js', part(file('./pages/kit.js'), 'text/javascript')],
  ['/helper/install.sh', part(file('../../helper/install.sh').replaceAll('{{ORIGIN}}', () => origin), 'text/plain')],
  ['/helper/helper.py', part(file('../../helper/helper.py'), 'text/plain')],
]);
