/** The command window: what is typed goes to a root shell on the server, line by line. */
import { post, run, usePasskey } from './deck.js';
import { banner, button, h, open, say, sure } from './kit.js';

const ESCAPES = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[()][A-Z0-9]|[=>78])/g;
/** What a simple terminal would show: no colours, and a line that is written again replaces itself. */
const plain = (raw) => raw.replace(ESCAPES, '').replace(/\r+\n/g, '\n').split('\n').map((l) => l.slice(l.lastIndexOf('\r', l.length - 2) + 1)).join('\n').replace(/[\x00-\x08\x0b-\x1f]/g, '');

export async function commandWindow(id, name) {
  if (!(await sure(`Open a command window on ${name}?`, 'It gives full control of that server, and what you do there cannot be undone here. It asks for your passkey, is written in the action log, and every owner gets an email. It closes after 10 minutes without use.', 'Use my passkey', false))) return;
  const { options } = await post('shell/start', { id });
  say('Opening…');
  const { window: key } = await post('shell/open', { id, response: await usePasskey(options) });
  const out = h('pre', { class: 'log screen', tabindex: '0', role: 'log', 'aria-label': 'What the server says' }), line = h('input', { class: 'code', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Command', placeholder: 'Type a command and press Enter', maxlength: '3500' });
  const note = h('div', {}), before = [];
  let raw = '', over = false, spot = 0, chain = Promise.resolve();
  /** One after the other, so that nothing typed arrives in another order. */
  const send = (text) => { if (!over) chain = chain.then(() => run(null, () => post('shell/write', { window: key, text }))); };
  const show = () => {
    const end = out.scrollHeight - out.scrollTop - out.clientHeight < 40;
    out.textContent = plain(raw);
    if (end) out.scrollTop = out.scrollHeight;
  };
  const finish = (why) => {
    if (over) return;
    over = true;
    line.disabled = true;
    note.replaceChildren(banner('The window is closed', why, 'blu', 'info'));
  };
  const listen = async () => {
    for (let fails = 0; !over;) {
      try {
        const { text, ended } = await post('shell/read', { window: key });
        fails = 0;
        if (text) { raw = (raw + text).slice(-200_000); show(); }
        if (ended) finish(ended);
      } catch (err) {
        if (err.message !== 'offline' || ++fails > 5) return finish(err.message === 'gone' ? 'It is not there any more.' : 'The connection was lost.');
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  };
  line.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (line.value) before.push(line.value);
      spot = before.length;
      send(`${line.value}\n`);
      line.value = '';
      out.scrollTop = out.scrollHeight;
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      spot = Math.min(before.length, Math.max(0, spot + (e.key === 'ArrowUp' ? -1 : 1)));
      line.value = before[spot] ?? '';
    } else if (e.ctrlKey && e.key === 'c' && line.selectionStart === line.selectionEnd) { e.preventDefault(); send('\x03'); }
  });
  void listen();
  const box = open(`Command window: ${name}`, (close) => [out, note, line, h('div', { class: 'btns' },
    h('span', { class: 'mut small grow' }, 'For commands that print text. Programs that fill the screen, such as nano or top, do not work here.'), button('Stop the command (Ctrl+C)', () => { send('\x03'); line.focus(); }), button('Close', () => close(), 'fill'))], 'wide');
  line.focus();
  await box;
  over = true;
  await post('shell/close', { window: key }).catch(() => undefined);
}
