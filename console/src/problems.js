/**
 * What is wrong now. A problem has two texts: `text` for owners, which may hold what a server said, and `plain` for emails
 * and viewers, with only words of Burgut and names people typed, so a server in the wrong hands cannot write to anyone. Each problem is emailed once, after it has lasted a while, and once more when it is over. When one
 * server or website causes too many emails, the next ones wait, and what is new or over until then comes in one email.
 */
const MAILS = 8, MAILS_MS = 15 * 60_000;
export function createProblems({ store, now, allow, tell }) {
  return {
    /** `found` is everything wrong with one server or website now: { id, text, plain?, after }. What is missing is over. */
    keep(about, name, found) {
      const { fresh, over } = store.together(() => {
        const ids = new Set(found.map((f) => f.id));
        let gone = store.all('SELECT * FROM problems WHERE about = ?', about).filter((p) => !ids.has(p.id));
        if (gone.some((p) => p.told) && !allow(`over ${about}`, MAILS, MAILS_MS)) gone = gone.filter((p) => !p.told);
        for (const p of gone) store.run('DELETE FROM problems WHERE id = ?', p.id);
        for (const f of found) store.run('INSERT INTO problems (id, about, text, plain, since) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET text = excluded.text, plain = excluded.plain', f.id, about, f.text, f.plain ?? f.text, now());
        let due = found.filter((f) => {
          const p = store.get('SELECT * FROM problems WHERE id = ?', f.id);
          return !p.told && now() - p.since >= f.after;
        });
        if (due.length && !allow(`problem ${about}`, MAILS, MAILS_MS)) due = [];
        for (const f of due) store.run('UPDATE problems SET told = 1 WHERE id = ?', f.id);
        return { fresh: due, over: gone.filter((p) => p.told) };
      });
      const lines = (all) => [...new Set(all)].join('\n'); // plain texts of several services are the same
      if (fresh.length) void tell(`Problem with ${name}`, lines(fresh.map((f) => `- ${f.plain ?? f.text}`)), { area: 'alarms', about });
      if (over.length) void tell(`Solved: ${name}`, lines(over.map((p) => `- Over: ${p.plain ?? p.text}`)), { area: 'alarms', about });
    },
    of: (about) => store.all('SELECT * FROM problems WHERE about = ?', about),
    forget: (about) => store.run('DELETE FROM problems WHERE about = ?', about),
    /**
     * What `s` may see: problems of the servers their role covers, of websites with alarms, and of Burgut itself with
     * settings. Who may not read that server's logs gets the plain text, and not the id: it can hold the name of a service.
     */
    list: (s) => store.all("SELECT p.id, p.about, p.text, p.plain, p.since, (SELECT 1 FROM servers WHERE id = p.about) server FROM problems p ORDER BY since").filter((p) => (p.server ? s.may('servers', 'read', { server: p.about }) : p.about === 'burgut' ? s.may('settings', 'read') : s.may('alarms', 'read')))
      .map(({ id, text, plain, server, ...p }) => (s.owner || (server && s.may('logs', 'read', { server: p.about })) ? { id, ...p, text } : { ...p, text: plain ?? text })),
  };
}
