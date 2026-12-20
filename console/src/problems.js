/**
 * What is wrong now. Each problem is emailed once, after it has lasted a while, and once more when it is over. When one
 * server or website causes too many emails, the next ones wait, and what is new or over until then comes in one email.
 */
const MAILS = 8, MAILS_MS = 15 * 60_000;
export function createProblems({ store, now, allow, tell }) {
  return {
    /** `found` is everything wrong with one server or website now: { id, text, after }. What is missing is over. */
    keep(about, name, found) {
      const { fresh, over } = store.together(() => {
        const ids = new Set(found.map((f) => f.id));
        let gone = store.all('SELECT * FROM problems WHERE about = ?', about).filter((p) => !ids.has(p.id));
        if (gone.some((p) => p.told) && !allow(`over ${about}`, MAILS, MAILS_MS)) gone = gone.filter((p) => !p.told);
        for (const p of gone) store.run('DELETE FROM problems WHERE id = ?', p.id);
        for (const f of found) store.run('INSERT INTO problems (id, about, text, since) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET text = excluded.text', f.id, about, f.text, now());
        let due = found.filter((f) => {
          const p = store.get('SELECT * FROM problems WHERE id = ?', f.id);
          return !p.told && now() - p.since >= f.after;
        });
        if (due.length && !allow(`problem ${about}`, MAILS, MAILS_MS)) due = [];
        for (const f of due) store.run('UPDATE problems SET told = 1 WHERE id = ?', f.id);
        return { fresh: due, over: gone.filter((p) => p.told) };
      });
      if (fresh.length) void tell(`Problem with ${name}`, fresh.map((f) => `- ${f.text}`).join('\n'));
      if (over.length) void tell(`Solved: ${name}`, over.map((p) => `- Over: ${p.text}`).join('\n'));
    },
    of: (about) => store.all('SELECT * FROM problems WHERE about = ?', about),
    forget: (about) => store.run('DELETE FROM problems WHERE about = ?', about),
    list: () => store.all('SELECT id, about, text, since FROM problems ORDER BY since'),
  };
}
