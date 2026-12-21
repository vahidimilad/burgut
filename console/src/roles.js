/**
 * Roles. Owners may do everything. Every other person has one role, made by the team: for each area it says what they may
 * do (read, add, edit, delete), and where: on all servers or chosen ones, and on all apps there or chosen ones.
 * Whoever gives a role can give only what they hold themselves.
 */
import { no, ok } from './answers.js';
import { random } from './crypto.js';

export const AREAS = ['servers', 'apps', 'logs', 'backups', 'jobs', 'alarms', 'team', 'settings'];
export const ACTS = ['read', 'add', 'edit', 'delete'];
/** What a role can hold in an area, when not every act. */
export const ONLY = { settings: ['read'] };
const MOST = 50;

/**
 * What each route needs, from its body: [area, act, where], or a list of those of which one is enough. `where` is
 * { server }, { app }, { error }, { newServer: true }, { newApp: server } or null for the area as a whole.
 * Routes not named here are for everyone signed in, or, with who: 'owner', for owners only.
 */
const id = (b) => (typeof b.id === 'string' ? b.id : null);
export const NEEDS = {
  // The list also for who searches logs or adds apps: they choose a server.
  servers: () => [['servers', 'read', null], ['logs', 'read', null], ['apps', 'add', null]],
  server: (b) => ['servers', 'read', { server: id(b) }],
  'server/history': (b) => ['servers', 'read', { server: id(b) }],
  service: (b) => ['servers', 'read', { server: id(b) }],
  'service/history': (b) => ['servers', 'read', { server: id(b) }],
  'server/restart': (b) => ['servers', 'edit', { server: id(b) }],
  'server/forget': (b) => ['servers', 'edit', { server: id(b) }],
  'servers/add': (b) => (b.id ? ['servers', 'edit', { server: id(b) }] : ['servers', 'add', { newServer: true }]),
  'servers/rename': (b) => ['servers', 'edit', { server: id(b) }],
  'servers/remove': (b) => ['servers', 'delete', { server: id(b) }],
  'servers/limits': (b) => ['alarms', 'edit', { server: id(b) }],
  'server/logs': (b) => ['logs', 'read', { server: id(b) }],
  'logs/search': (b) => ['logs', 'read', { server: id(b) }],
  errors: () => ['logs', 'read', null],
  error: (b) => ['logs', 'read', { error: id(b) }],
  'error/set': (b) => ['logs', 'edit', { error: id(b) }],
  apps: () => ['apps', 'read', null],
  app: (b) => ['apps', 'read', { app: id(b) }],
  'app/history': (b) => ['apps', 'read', { app: id(b) }],
  'app/dns': (b) => ['apps', 'edit', { app: id(b) }],
  'apps/compose': () => ['apps', 'add', null],
  'apps/save': (b) => (b.id ? ['apps', 'edit', { app: id(b) }] : ['apps', 'add', { newApp: typeof b.server === 'string' ? b.server : null }]),
  'apps/update': (b) => ['apps', 'edit', { app: id(b) }],
  'apps/back': (b) => ['apps', 'edit', { app: id(b) }],
  'apps/remove': (b) => ['apps', 'delete', { app: id(b) }],
  'app/care': (b) => [['backups', 'read', { app: id(b) }], ['jobs', 'read', { app: id(b) }]],
  'backups/plan': (b) => ['backups', 'edit', { app: id(b) }],
  'backups/now': (b) => ['backups', 'add', { app: id(b) }],
  'backups/restore': (b) => ['backups', 'edit', { app: id(b) }],
  'jobs/save': (b) => ['jobs', b.job ? 'edit' : 'add', { app: id(b) }],
  'jobs/run': (b) => ['jobs', 'edit', { app: id(b) }],
  'jobs/remove': (b) => ['jobs', 'delete', { app: id(b) }],
  sites: () => ['alarms', 'read', null],
  site: () => ['alarms', 'read', null],
  'site/history': () => ['alarms', 'read', null],
  'sites/save': (b) => ['alarms', b.id ? 'edit' : 'add', null],
  'sites/remove': () => ['alarms', 'delete', null],
  // Settings can only be seen with a role. Changing them is for owners: whoever picks the email sender reads every code
  // and link Burgut sends, so could sign in as anyone; the storage decides where copies of everything go.
  mail: () => ['settings', 'read', null],
  storage: () => ['settings', 'read', null],
  team: () => ['team', 'read', null],
  roles: () => ['team', 'read', null],
  'roles/save': () => ['team', 'edit', null],
  'roles/remove': () => ['team', 'delete', null],
  'team/role': () => ['team', 'edit', null],
  'team/reset': () => ['team', 'edit', null],
  'team/invite': () => ['team', 'add', null],
  'team/uninvite': () => ['team', 'delete', null],
  'team/remove': () => ['team', 'delete', null],
};

/** A role as typed, made safe: only known areas and acts, and whoever may change something may also see it. */
function cleanRights(typed) {
  const out = {};
  if (!typed || typeof typed !== 'object' || Array.isArray(typed)) return null;
  for (const [area, acts] of Object.entries(typed)) {
    if (!AREAS.includes(area) || !Array.isArray(acts) || !acts.every((a) => (ONLY[area] ?? ACTS).includes(a))) return null;
    const set = new Set(acts);
    if (set.size) set.add('read');
    if (set.size) out[area] = ACTS.filter((a) => set.has(a));
  }
  return out;
}
const cleanPlaces = (typed, table, store) => {
  if (typed === 'all') return 'all';
  if (!Array.isArray(typed) || typed.length > 500 || !typed.every((x) => typeof x === 'string')) return null;
  const ids = [...new Set(typed)];
  return ids.every((x) => store.get(`SELECT 1 x FROM ${table} WHERE id = ?`, x)) ? ids : null;
};

export function createRoles({ store, now, note }) {
  const row = (rid) => store.get('SELECT * FROM roles WHERE id = ?', String(rid));
  // A role saved before an area was narrowed holds only what the area still allows.
  const narrow = (rights) => Object.fromEntries(Object.entries(rights).map(([area, acts]) => [area, acts.filter((a) => (ONLY[area] ?? ACTS).includes(a))]).filter(([, acts]) => acts.length));
  const read = (r) => ({ id: r.id, name: r.name, rights: narrow(JSON.parse(r.rights)), servers: JSON.parse(r.servers), apps: JSON.parse(r.apps) });
  const OWNER = { owner: true, rights: Object.fromEntries(AREAS.map((a) => [a, [...ACTS]])), servers: 'all', apps: 'all' };
  const NOTHING = { owner: false, rights: {}, servers: [], apps: [] };

  /** What someone with this role holds. */
  const grant = (role) => {
    if (role === 'owner') return OWNER;
    const r = row(role);
    return r ? { owner: false, ...read(r) } : NOTHING;
  };
  const inList = (list, x) => list === 'all' || (x !== null && list.includes(x));
  /** Whether a place is inside what the grant covers. A thing not found counts as covered only for who covers everything. */
  function covers(g, where) {
    if (!where) return true;
    if (g.owner) return true;
    if (where.newServer) return g.servers === 'all';
    if ('newApp' in where) return g.apps === 'all' && inList(g.servers, where.newApp);
    let server = where.server ?? null, app = null;
    if ('app' in where) {
      const a = where.app && store.get('SELECT id, server FROM apps WHERE id = ?', where.app);
      if (!a) return g.servers === 'all' && g.apps === 'all';
      app = a.id;
      server = a.server;
      return (Array.isArray(g.apps) && g.apps.includes(app)) || (g.apps === 'all' && inList(g.servers, server));
    }
    if ('error' in where) {
      const e = where.error && store.get('SELECT server FROM errors WHERE id = ?', where.error);
      if (!e) return g.servers === 'all';
      server = e.server;
    }
    if (server === null || !store.get('SELECT 1 x FROM servers WHERE id = ?', server)) return g.servers === 'all';
    return inList(g.servers, server);
  }
  const may = (g, area, act, where = null) => g.owner || (!!g.rights[area]?.includes(act) && covers(g, where));

  /** Whether `inner` gives nothing that `outer` does not hold. */
  function within(inner, outer) {
    if (outer.owner) return true;
    if (inner.owner) return false;
    const places = (a, b) => b === 'all' || (a !== 'all' && a.every((x) => b.includes(x)));
    // All apps of some servers; or each chosen app, which the other may hold as chosen or as one of all apps of its server.
    const appsInside = inner.apps === 'all' ? outer.apps === 'all' : inner.apps.every((x) => covers(outer, { app: x }));
    return Object.entries(inner.rights).every(([area, acts]) => acts.every((a) => outer.rights[area]?.includes(a))) && places(inner.servers, outer.servers) && appsInside;
  }

  // ---- For the Team page ----

  const list = () => store.all('SELECT r.*, (SELECT count(*) FROM staff WHERE role = r.id AND gone = 0) people FROM roles r ORDER BY name COLLATE NOCASE').map((r) => ({ ...read(r), people: r.people }));
  function save({ id: rid, name: typed, rights, servers, apps }, s) {
    const name = typeof typed === 'string' ? typed.replace(/\s+/g, ' ').trim().slice(0, 40) : '';
    if (!name || name.toLowerCase() === 'owner') return no(400, 'role_name');
    const r = { owner: false, rights: cleanRights(rights), servers: cleanPlaces(servers, 'servers', store), apps: cleanPlaces(apps, 'apps', store) };
    if (!r.rights || !r.servers || !r.apps) return no(400, 'role');
    const old = rid ? row(rid) : null;
    if (rid && !old) return no(404, 'gone');
    if (!within(r, s.grant) || (old && !within({ owner: false, ...read(old) }, s.grant))) return no(403, 'more_than_yours');
    if (old && s.role === old.id) return no(409, 'own_role');
    if (store.get('SELECT 1 x FROM roles WHERE name = ? COLLATE NOCASE AND id <> ?', name, old?.id ?? '')) return no(409, 'role_taken');
    if (!old && store.get('SELECT count(*) n FROM roles').n >= MOST) return no(409, 'most');
    const key = old?.id ?? random(16);
    store.run('INSERT INTO roles (id, name, rights, servers, apps, added_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, rights = excluded.rights, servers = excluded.servers, apps = excluded.apps',
      key, name, JSON.stringify(r.rights), JSON.stringify(r.servers), JSON.stringify(r.apps), now());
    note(s.staff, `${old ? 'changed' : 'made'} the role ${name}`);
    return ok({ id: key });
  }
  function remove({ id: rid }, s) {
    const old = rid ? row(rid) : null;
    if (!old) return no(404, 'gone');
    if (!within({ owner: false, ...read(old) }, s.grant)) return no(403, 'more_than_yours');
    if (store.get('SELECT 1 x FROM staff WHERE role = ? AND gone = 0', old.id) || store.get('SELECT 1 x FROM invites WHERE role = ?', old.id)) return no(409, 'role_used');
    store.run('DELETE FROM roles WHERE id = ?', old.id);
    note(s.staff, `removed the role ${old.name}`);
    return ok();
  }
  /** The name people see. */
  const nameOf = (role) => (role === 'owner' ? 'Owner' : row(role)?.name ?? 'No role');

  return { grant, covers, may, within, list, nameOf, exists: (role) => role === 'owner' || !!row(role), routes: { roles: { who: 'all', run: () => ok({ roles: list(), areas: AREAS, acts: ACTS, only: ONLY }) }, 'roles/save': { who: 'all', fresh: true, run: save }, 'roles/remove': { who: 'all', fresh: true, run: remove } } };
}
