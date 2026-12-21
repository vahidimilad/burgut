/** Sends email through the sender typed in Settings. Without one, problems show only on the page. */
import { createTransport } from 'nodemailer';

export function createMail({ settings, make = createTransport }) {
  let failed = false;
  const send = async (to, subject, text, s = settings.read('mail'), attachments = undefined) => {
    if (!s) return false;
    const local = ['localhost', '127.0.0.1', 'mail'].includes(s.host); // a test mailbox on the same machine
    const transport = make({
      host: s.host, port: s.port, secure: s.port === 465, requireTLS: s.port !== 465 && !local, auth: s.user ? { user: s.user, pass: s.password } : undefined,
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
    });
    try {
      await transport.sendMail({ from: { name: 'Burgut', address: s.from }, to, subject, text, ...(attachments ? { attachments } : null) });
      failed = false;
      return true;
    } catch (err) {
      if (err?.code !== 'EENVELOPE') failed = true; // a refused address says nothing about the sender
      throw err;
    }
  };
  return { send, failed: () => failed };
}
