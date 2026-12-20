/**
 * What an app is made of: image, addresses, settings, limits. Read here from what a person typed or from a Compose
 * file. The server checks all of it once more and has no way to take anything else.
 */
import { parse } from 'yaml';

const SLUG = /^[a-z](?:[a-z0-9-]{0,28}[a-z0-9])?$/;
const DOMAIN = /^(?=.{4,200}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/;
const WORD = '[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*';
const IMAGE = new RegExp(`^(?:[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,200}[a-zA-Z0-9])?(?::\\d{1,5})?/)?${WORD}(?:/${WORD})*(?::\\w[\\w.-]{0,127})?$`);
const SETTING = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const FOLDER = /^(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9._-]+){1,12}$/;
const CHECK = /^\/[A-Za-z0-9._~/%?=&-]{0,200}$/;
const MOST_BYTES = 80_000;

/** Said to the person as it is. */
export class Wrong extends Error {}
const need = (ok, text) => { if (!ok) throw new Wrong(text); };
const text = (v, most) => typeof v === 'string' && v.length <= most && !v.includes('\0');
const list = (v, most, name) => {
  const all = Array.isArray(v) ? v : [];
  need(all.length <= most, `There are too many ${name}.`);
  return all;
};
const once = (all, say) => { const twice = all.find((x, i) => all.indexOf(x) !== i); need(twice === undefined, say(twice)); };

/** The web server is in the networks of all apps, so no app may be called what it looks for: VueDeck itself, a copy of another app, or an address. */
export const isAlias = (v) => typeof v === 'string' && /^(?!vd-|vuedeck)[a-z0-9][a-z0-9_-]{0,62}$/i.test(v);
/** Where an image comes from: the part before the first / when it looks like an address, else Docker Hub. */
const registryOf = (image) => { const [first, ...rest] = image.split('/'); return rest.length && /[.:]|^localhost$/.test(first) && first !== 'docker.io' ? first : 'docker.io'; };
export const isName = (v) => typeof v === 'string' && SLUG.test(v);
/** "https://Shop.Example.com/" becomes "shop.example.com". */
export function cleanDomain(v) {
  try {
    const u = new URL(/^https?:\/\//i.test(String(v).trim()) ? String(v).trim() : `https://${String(v).trim()}`);
    return u.pathname === '/' && !u.port && !u.search && !u.username && DOMAIN.test(u.hostname) ? u.hostname : null;
  } catch {
    return null;
  }
}

/** The checked spec. A secret left empty keeps the value of `old`, the spec before. */
export function cleanSpec(s, old) {
  need(typeof s?.image === 'string' && s.image.trim().length <= 300 && IMAGE.test(s.image.trim()), 'Check the image. It looks like ghcr.io/you/shop:1.2 or nginx:1.29.');
  const whole = (v, low, high, say) => { const n = Number(v); need(Number.isInteger(n) && n >= low && n <= high, say); return n; };
  const domains = list(s.domains, 20, 'addresses').map((d) => { const c = cleanDomain(d); need(c, `"${String(d).slice(0, 80)}" is not a web address such as shop.example.com.`); return c; });
  once(domains, (d) => `${d} is written twice.`);
  const env = list(s.env, 200, 'settings').map((e) => {
    need(typeof e?.name === 'string' && SETTING.test(e.name), `"${String(e?.name).slice(0, 80)}" cannot be the name of a setting. Use letters, numbers and _.`);
    const secret = e.secret === true;
    const value = secret && (e.value === null || e.value === undefined) ? old?.env.find((x) => x.name === e.name && x.secret)?.value : e.value;
    need(text(value, 20_000), `Type a value for ${e.name}.`);
    return { name: e.name, value, secret };
  });
  once(env.map((e) => e.name), (n) => `The setting ${n} is there twice.`);
  const volumes = list(s.volumes, 10, 'folders').map((v) => {
    need(isName(v?.name), 'A kept folder needs a short name with small letters, such as data.');
    need(typeof v.path === 'string' && FOLDER.test(v.path), `"${String(v.path).slice(0, 80)}" is not a folder inside the app, such as /data.`);
    return { name: v.name, path: v.path };
  });
  once(volumes.map((v) => v.name), (n) => `Two folders are named ${n}.`);
  once(volumes.map((v) => v.path), (p) => `The folder ${p} is there twice.`);
  const copies = whole(s.copies, 0, 10, 'Copies can be 0 to 10.');
  need(!volumes.length || copies <= 1, 'An app that keeps a folder can have only one copy: two would damage each other’s files.');
  const cpu = Number(s.cpu);
  need(cpu >= 0.05 && cpu <= 256, 'Processor: use a number such as 0.5 or 1.');
  const command = list(s.command, 100, 'parts in the command');
  need(command.every((c) => text(c, 4000)), 'Check the command.');
  const check = typeof s.check === 'string' && s.check.trim() ? s.check.trim() : null;
  need(check === null || CHECK.test(check), 'The page to check starts with /, such as /health.');
  let login = null;
  if (s.login?.user) {
    const password = s.login.password || (old?.login?.user === s.login.user && registryOf(old.image) === registryOf(s.image.trim()) ? old.login.password : '');
    need(text(s.login.user, 300) && text(password, 5000) && password, 'Type the password or token for the registry.');
    login = { user: s.login.user, password };
  }
  const out = {
    image: s.image.trim(), port: s.port === '' || s.port === null || s.port === undefined ? 0 : whole(s.port, 0, 65535, 'Check the port.'), domains, env, volumes, copies,
    memory: whole(s.memory, 16, 1_000_000, 'Memory: use a whole number of MB, 16 or more.'), cpu, command, check, login,
  };
  need(Buffer.byteLength(JSON.stringify(out)) <= MOST_BYTES, 'This is too much. Keep all settings together under 80 KB.');
  return out;
}

/** For the page: what is secret stays here. */
export const showSpec = (s) => ({ ...s, env: s.env.map((e) => (e.secret ? { ...e, value: null } : e)), login: s.login && { user: s.login.user } });

/** The task for the server. */
export const taskOf = (app, n, s, digest, restore = null) => ({
  restore,
  app: app.name, group: app.grp, alias: app.alias, release: n, image: s.image, digest: digest || null, copies: s.copies, port: s.port, memory: s.memory, cpu: s.cpu, check: s.check,
  domains: s.domains, env: s.env.map((e) => [e.name, e.value, e.secret]), volumes: s.volumes.map((v) => [v.name, v.path]), command: s.command, login: s.login && [s.login.user, s.login.password],
});

/** A command on a timer: what it runs and for how long at most. */
export function cleanJob({ command, minutes }, name) {
  need(isName(name), 'Give it a short name with small letters, numbers and -, such as clean-up.');
  const words = list(command, 100, 'parts in the command');
  need(words.length && words.every((c) => text(c, 4000) && c), 'Type the command.');
  const most = Number(minutes);
  need(Number.isInteger(most) && most >= 1 && most <= 360, 'It may run for 1 to 360 minutes.');
  return { command: words, minutes: most };
}

// ---- Compose files ----

const SECRET = /pass|pwd|secret|token|key|credential|private|salt|dsn|auth|ur[il]$|_sk$|webhook|connection|cookie|session|jwt|cert|pin$/i;
const LOGIN_IN = /:\/\/[^/\s@:]*:[^/\s@]+@|-----BEGIN |password=/i; // a value that shows it is one, whatever its name
/** Said when it is in the file, because leaving it out is safe but may surprise. */
const LEFT_OUT = ['restart', 'container_name', 'networks', 'logging', 'labels', 'hostname', 'stop_grace_period', 'stop_signal', 'init', 'pull_policy', 'platform', 'healthcheck', 'stdin_open', 'tty', 'read_only', 'cap_drop', 'security_opt', 'pids_limit', 'profiles', 'tmpfs', 'shm_size', 'ulimits'];
const READ = ['image', 'environment', 'ports', 'expose', 'volumes', 'command', 'depends_on', 'deploy', 'mem_limit', 'cpus', 'scale'];
const WHY_NOT = {
  build: 'VueDeck does not build apps, because that can use all memory of a small server. Build the image on your computer or on GitHub and write its name as “image”',
  env_file: 'VueDeck sees only this file. Write the settings under “environment”', privileged: 'this would give the app the whole server', network_mode: 'this would put the app on the server’s own network',
};

const slugOf = (v) => String(v).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 30).replace(/-+$/, '');
const bytes = (v) => { const m = /^(\d+(?:\.\d+)?)\s*([kmg]?)b?$/i.exec(String(v ?? '')); return m ? Number(m[1]) * { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[m[2].toLowerCase()] : 0; };
/** "a 'b c'" as a shell would split it. */
const split = (line) => [...String(line).matchAll(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)].map(([w]) => w.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));

/** Proposals for every service of a Compose file, in the order they should start. Refuses what cannot be done safely. */
export function readCompose(source, name) {
  need(text(source, 60_000) && source.trim(), 'Paste the Compose file.');
  need(isName(name), 'Give it a short name with small letters, numbers and -.');
  let file;
  try {
    file = parse(source, { maxAliasCount: 20 });
  } catch (err) {
    throw new Wrong(`This is not a correct Compose file${err?.linePos ? `: look at line ${err.linePos[0].line}` : ''}.`);
  }
  need(file && typeof file === 'object' && file.services && typeof file.services === 'object' && !Array.isArray(file.services), 'This file has no “services”.');
  const others = Object.keys(file).filter((k) => !['services', 'volumes', 'networks', 'version', 'name'].includes(k) && !k.startsWith('x-'));
  need(!others.length, `VueDeck cannot use “${others[0]}” in a Compose file.`);
  const names = Object.keys(file.services), missing = new Set(), notes = [];
  need(names.length && names.length <= 20, 'Use a file with 1 to 20 services.');
  for (const [kind, all] of [['volume', file.volumes], ['network', file.networks]]) for (const [k, v] of Object.entries(all ?? {})) {
    need(!v?.external, `The ${kind} ${k} is “external”: it belongs to something else on the server, and VueDeck gives an app only its own.`);
    need(kind !== 'volume' || !(v?.driver_opts || (v?.driver && v.driver !== 'local')), `The volume ${k} uses a special driver. VueDeck keeps files only on the server itself.`);
    need(kind !== 'network' || !v?.internal, `The network ${k} is “internal”, so its services cannot reach the internet. VueDeck cannot promise that: all apps can.`);
    if (kind === 'volume' && v?.name) notes.push(`The volume ${k} starts empty: VueDeck does not take over “${String(v.name).slice(0, 80)}”.`);
  }
  const nets = new Set(Object.values(file.services).map((s) => (Array.isArray(s?.networks) ? s.networks : Object.keys(s?.networks ?? { default: 1 })).map(String).sort().join(' ')));
  if (nets.size > 1) notes.push('The services are on different networks in this file. In VueDeck all of them can reach each other. Put them online as separate groups if they must not.');
  /** Fills in ${NAME:-something}; a name without a value is asked for on the page. */
  const fill = (v) => {
    let empty = false;
    need(String(v ?? '').length <= 20_000, 'A value in this file is too long.');
    const out = String(v ?? '').replace(/\$\$|\$\{([A-Za-z_]\w*)(?:(:?[-?])([^}$]*))?\}|\$([A-Za-z_]\w*)|\$\{/g, (all, a, how, more, b) => {
      if (all === '$$') return '$';
      need(all !== '${', 'VueDeck cannot read one of the “${…}” in this file. Write the value itself, or only ${NAME} or ${NAME:-value}.');
      if (how?.endsWith('-')) return more;
      missing.add(a ?? b);
      empty = true;
      return '';
    });
    return { out, empty };
  };
  const apps = names.map((service) => {
    const s = file.services[service], say = (what) => `${service}: ${what}.`;
    need(s && typeof s === 'object', say('there is nothing in it'));
    for (const k of Object.keys(s)) {
      need(READ.includes(k) || LEFT_OUT.includes(k) || k.startsWith('x-'), say(WHY_NOT[k] ?? `VueDeck cannot use “${k}”`));
      if (LEFT_OUT.includes(k) && !['restart', 'container_name', 'networks', 'security_opt', 'init'].includes(k)) notes.push(say(`“${k}” is left out`));
    }
    need(isAlias(service), say('rename this service. Use letters, numbers, - and _, and do not start with vd- or vuedeck'));
    need(s.image, say(WHY_NOT.build));
    if ([s.security_opt ?? []].flat().some((x) => !/^no-new-privileges(:true)?$/.test(x))) notes.push(say('“security_opt” is left out. VueDeck uses its own rules'));
    for (const k of Object.keys(s.deploy ?? {})) if (!['replicas', 'resources'].includes(k)) notes.push(say(`“deploy: ${k}” is left out`));
    if (s.deploy?.resources?.reservations) notes.push(say('“reservations” is left out'));
    for (const k of Object.keys(s.deploy?.resources?.limits ?? {})) if (!['memory', 'cpus'].includes(k)) notes.push(say(`the limit “${k}” is left out`));
    const env = (Array.isArray(s.environment) ? s.environment.map((e) => { const i = String(e).indexOf('='); return i < 0 ? [String(e), null] : [String(e).slice(0, i), String(e).slice(i + 1)]; }) : Object.entries(s.environment ?? {})).map(([k, v]) => {
      const { out, empty } = fill(v);
      if (v === null) missing.add(k);
      return { name: k, value: v === null || (empty && !out) ? '' : out, secret: SECRET.test(k) || LOGIN_IN.test(String(v)), ask: v === null || empty };
    });
    const volumes = (s.volumes ?? []).map((v) => {
      const [from, path, how] = typeof v === 'string' ? v.split(':') : [v?.source, v?.target, v?.read_only ? 'ro' : ''];
      need(path && (typeof v === 'string' || !v.type || v.type === 'volume') && /^[a-zA-Z0-9][\w.-]*$/.test(from ?? ''), say('only named volumes can be kept, such as “data:/data”. Folders and files of the server cannot be given to an app'));
      need(!String(how ?? '').split(',').includes('ro'), say('a volume that is only read, shared with another service, cannot be used'));
      return { name: slugOf(from), path, from };
    });
    const ports = [...new Set([...(s.ports ?? []).map((p) => (typeof p === 'object' ? p.target : String(fill(p).out).split('/')[0].split(':').at(-1))), ...(s.expose ?? [])].map(Number))];
    if (s.ports?.length) notes.push(say('its port is not opened to the internet. Give it a web address instead, or leave it reachable only by the other services'));
    const limits = s.deploy?.resources?.limits ?? {};
    return {
      service, name: names.length === 1 ? name : slugOf(`${name}-${service}`), alias: service, group: name, after: Array.isArray(s.depends_on) ? s.depends_on : Object.keys(s.depends_on ?? {}),
      web: !!s.ports?.length,
      spec: {
        image: fill(s.image).out, port: ports.length === 1 && Number.isInteger(ports[0]) ? ports[0] : 0, domains: [], env, volumes, copies: Number(s.deploy?.replicas ?? s.scale ?? 1),
        memory: Math.max(16, Math.round((bytes(limits.memory ?? s.mem_limit) || 512 * 1024 ** 2) / 1024 ** 2)), cpu: Number(limits.cpus ?? s.cpus) || 1,
        command: Array.isArray(s.command) ? s.command.map((c) => fill(c).out) : s.command ? split(fill(s.command).out) : [], check: null, login: null,
      },
    };
  });
  for (const a of apps) for (const v of a.spec.volumes) need(apps.every((b) => b === a || !b.spec.volumes.some((x) => x.from === v.from)), `Two services share the volume ${v.from}. VueDeck gives each app its own.`);
  for (const a of apps) a.spec.volumes = a.spec.volumes.map(({ name: n, path }) => ({ name: n, path }));
  once(apps.map((a) => a.name), (n) => `Two services would both be named ${n}.`);
  const sorted = [];
  const add = (a, way = []) => {
    if (sorted.includes(a)) return;
    need(!way.includes(a), 'The services wait for each other in a circle.');
    for (const x of a.after) { const b = apps.find((y) => y.service === x); if (b) add(b, [...way, a]); }
    sorted.push(a);
  };
  apps.forEach((a) => add(a));
  return { apps: sorted.map(({ after, ...a }) => a), missing: [...missing], notes };
}
