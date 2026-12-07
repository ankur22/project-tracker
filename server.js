// Zero-dependency project tracker. Run: node server.js  (PORT env optional, default 4321)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 4321;
const DB = process.env.DB || path.join(__dirname, 'projects.json');
const HISTORY = path.join(path.dirname(DB), 'history.jsonl');
const REPORTS = path.join(path.dirname(DB), 'reports.json');
const IDEAS = path.join(path.dirname(DB), 'ideas.json');
const IDEA_STATUSES = ['open', 'started', 'dropped'];
const SESSION_REQUIRED = 'session is required: add "session":{"agent":"opencode|claude|codex|pi","id":"<your session ID>","dir":"<session start dir>"} (see the project-tracker skill)';
const CATEGORIES = ['cycle', 'personal', 'hackathon'];
const STATUSES = ['active', 'paused', 'done', 'aborted'];
const AGENTS = ['opencode', 'claude', 'codex', 'pi'];
const STALE_DAYS = { active: 3, paused: 14 };

const withStale = (p) => ({ ...p, stale: Date.now() - Date.parse(p.updated) >= (STALE_DAYS[p.status] ?? Infinity) * 864e5 });

// Adds the session to p.sessions, or refreshes it if this agent+id is already linked.
function linkSession(p, session, now) {
  if (!session) return;
  p.sessions = (p.sessions || []).filter((s) => !(s.agent === session.agent && s.id === session.id));
  p.sessions.unshift({ ...session, updated: now });
}

const load = (file = DB) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []);
const save = (data, file = DB) => {
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2));
  fs.renameSync(file + '.tmp', file); // atomic, so a crash never leaves a half-written file
};

// Append-only log of every change, for reports. It's secondary to projects.json, so a failed write doesn't fail the request.
const record = (entry) => {
  try {
    fs.appendFileSync(HISTORY, JSON.stringify(entry) + '\n');
  } catch (e) {
    console.error('history write failed:', e.message);
  }
};
const readHistory = () =>
  (fs.existsSync(HISTORY) ? fs.readFileSync(HISTORY, 'utf8').split('\n') : []).flatMap((line) => {
    try { return line ? [JSON.parse(line)] : []; } catch { return []; } // skip a line torn by a crash mid-append
  });

// A date-only `to` (YYYY-MM-DD) includes that whole day (UTC).
const parseBound = (s, isEnd) => (s ? Date.parse(s) + (isEnd && /^\d{4}-\d{2}-\d{2}$/.test(s) ? 864e5 : 0) : isEnd ? Infinity : -Infinity);

function validate(body, partial) {
  const out = {};
  if (body.name !== undefined || !partial) {
    if (typeof body.name !== 'string' || !body.name.trim()) return 'name is required';
    out.name = body.name.trim();
  }
  if (body.category !== undefined || !partial) {
    if (!CATEGORIES.includes(body.category)) return `category must be one of ${CATEGORIES}`;
    out.category = body.category;
  }
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) return `status must be one of ${STATUSES}`;
    out.status = body.status;
  }
  if (body.notes !== undefined) {
    if (typeof body.notes !== 'string') return 'notes must be a string';
    out.notes = body.notes;
  }
  if (body.session !== undefined) {
    const s = body.session;
    if (!s || !AGENTS.includes(s.agent)) return `session.agent must be one of ${AGENTS}`;
    if (typeof s.id !== 'string' || !s.id.trim()) return 'session.id is required';
    if (typeof s.dir !== 'string' || !s.dir.trim()) return 'session.dir is required';
    out.session = { agent: s.agent, id: s.id.trim(), dir: s.dir.trim() };
  }
  if (body.review !== undefined) {
    if (typeof body.review !== 'boolean') return 'review must be true or false';
    out.review = body.review;
  }
  return out;
}

const send = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

// Reports are written by agents in chat and saved here so the page can list them. One report per range: saving the same from/to again replaces it.
function handleReports(req, res, id, raw) {
  const reports = load(REPORTS);
  if (req.method === 'GET' && !id) return send(res, 200, reports.slice().sort((a, b) => b.to.localeCompare(a.to) || b.created.localeCompare(a.created)));
  if (req.method === 'GET') {
    const rep = reports.find((x) => x.id === id);
    return rep ? send(res, 200, rep) : send(res, 404, { error: 'report not found' });
  }
  if (req.method !== 'POST' || id) return send(res, 405, { error: 'method not allowed' });

  let b;
  try { b = JSON.parse(raw || '{}'); } catch { return send(res, 400, { error: 'invalid JSON' }); }
  for (const k of ['title', 'from', 'to', 'body']) {
    if (typeof b[k] !== 'string' || !b[k].trim()) return send(res, 400, { error: `${k} is required` });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.from) || !/^\d{4}-\d{2}-\d{2}$/.test(b.to)) return send(res, 400, { error: 'from and to must be YYYY-MM-DD' });
  const s = b.session;
  if (!s || !AGENTS.includes(s.agent) || typeof s.id !== 'string' || !s.id.trim()) return send(res, 400, { error: SESSION_REQUIRED });
  const now = new Date().toISOString();
  const i = reports.findIndex((x) => x.from === b.from && x.to === b.to);
  const rep = { id: i >= 0 ? reports[i].id : crypto.randomUUID().slice(0, 8), title: b.title.trim(), from: b.from, to: b.to, body: b.body, agent: s.agent, created: now };
  if (i >= 0) reports[i] = rep;
  else reports.push(rep);
  save(reports, REPORTS);
  send(res, i >= 0 ? 200 : 201, rep);
}

// Ideas are things not yet started. They live apart from projects and are never written to the change log.
function handleIdeas(req, res, id, raw, url) {
  const ideas = load(IDEAS);
  const idx = id ? ideas.findIndex((x) => x.id === id) : -1;
  if (id && idx === -1) return send(res, 404, { error: 'idea not found' });
  if (req.method === 'GET' && !id) {
    const status = url.searchParams.get('status');
    return send(res, 200, (status ? ideas.filter((x) => x.status === status) : ideas.slice()).sort((a, b) => b.created.localeCompare(a.created)));
  }
  if (req.method === 'GET') return send(res, 200, ideas[idx]);

  const fromUI = req.headers['x-tracker-ui'] === '1';
  if (req.method === 'DELETE' && id) {
    if (!fromUI) return send(res, 403, { error: 'agents may not delete ideas; set "status":"dropped" instead' });
    const [gone] = ideas.splice(idx, 1);
    save(ideas, IDEAS);
    return send(res, 200, gone);
  }
  const creating = req.method === 'POST' && !id;
  if (!creating && !(req.method === 'PATCH' && id)) return send(res, 405, { error: 'method not allowed' });

  let b;
  try { b = JSON.parse(raw || '{}'); } catch { return send(res, 400, { error: 'invalid JSON' }); }
  const out = {};
  if (b.title !== undefined || creating) {
    if (typeof b.title !== 'string' || !b.title.trim()) return send(res, 400, { error: 'title is required' });
    out.title = b.title.trim();
  }
  if (b.summary !== undefined) {
    if (typeof b.summary !== 'string') return send(res, 400, { error: 'summary must be a string' });
    out.summary = b.summary;
  }
  if (b.links !== undefined) {
    // The page renders these as links, so only http(s) URLs get through.
    if (!Array.isArray(b.links) || !b.links.every((l) => typeof l === 'string' && /^https?:\/\/\S+$/i.test(l))) {
      return send(res, 400, { error: 'links must be a list of http(s) URLs' });
    }
    out.links = b.links;
  }
  if (b.status !== undefined) {
    if (!IDEA_STATUSES.includes(b.status)) return send(res, 400, { error: `status must be one of ${IDEA_STATUSES}` });
    out.status = b.status;
  }
  if (b.project !== undefined) {
    if (!load().some((p) => p.id === b.project)) return send(res, 400, { error: 'project must be the id of an existing project' });
    out.project = b.project;
  }
  if (out.status === 'started' && !(out.project || ideas[idx]?.project)) {
    return send(res, 400, { error: 'a started idea needs "project": the id of the project created for it' });
  }
  const sv = validate({ session: b.session }, true);
  if (typeof sv === 'string') return send(res, 400, { error: sv });
  if (!sv.session && !fromUI) return send(res, 400, { error: SESSION_REQUIRED });

  const now = new Date().toISOString();
  const idea = creating
    ? { id: crypto.randomUUID().slice(0, 8), summary: '', links: [], status: 'open', ...out, sessions: [], created: now, updated: now }
    : { ...ideas[idx], ...out, updated: now };
  linkSession(idea, sv.session, now);
  if (creating) ideas.push(idea);
  else ideas[idx] = idea;
  save(ideas, IDEAS);
  send(res, creating ? 201 : 200, idea);
}

http
  .createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        return res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
      }
      if (req.method === 'GET' && url.pathname === '/api/history') {
        const from = parseBound(url.searchParams.get('from'), false);
        const to = parseBound(url.searchParams.get('to'), true);
        if (Number.isNaN(from) || Number.isNaN(to)) return send(res, 400, { error: 'from and to must be dates, e.g. 2026-12-01' });
        let list = readHistory().filter((e) => Date.parse(e.at) >= from && Date.parse(e.at) < to);
        if (url.searchParams.get('project')) list = list.filter((e) => e.project === url.searchParams.get('project'));
        return send(res, 200, list);
      }
      const r = url.pathname.match(/^\/api\/reports(?:\/([\w-]+))?$/);
      if (r) return handleReports(req, res, r[1], raw);
      const i = url.pathname.match(/^\/api\/ideas(?:\/([\w-]+))?$/);
      if (i) return handleIdeas(req, res, i[1], raw, url);
      const m = url.pathname.match(/^\/api\/projects(?:\/([\w-]+))?$/);
      if (!m) return send(res, 404, { error: 'not found' });

      let body = {};
      if (raw) {
        try { body = JSON.parse(raw); } catch { return send(res, 400, { error: 'invalid JSON' }); }
      }
      const data = load();
      const id = m[1];
      const idx = id ? data.findIndex((p) => p.id === id) : -1;
      if (id && idx === -1) return send(res, 404, { error: 'project not found' });

      if (req.method === 'GET' && !id) {
        let list = data.map(withStale);
        if (url.searchParams.get('category')) list = list.filter((p) => p.category === url.searchParams.get('category'));
        if (url.searchParams.get('status')) list = list.filter((p) => p.status === url.searchParams.get('status'));
        if (url.searchParams.get('stale') === 'true') list = list.filter((p) => p.stale);
        return send(res, 200, list);
      }
      if (req.method === 'GET') return send(res, 200, withStale(data[idx]));

      // Agents must say which session they are; only the web page (which sets this header) may skip it or delete.
      const fromUI = req.headers['x-tracker-ui'] === '1';
      const needSession = (v) => {
        if (fromUI || v.session) return false;
        send(res, 400, { error: SESSION_REQUIRED });
        return true;
      };
      if (req.method === 'DELETE' && !fromUI) return send(res, 403, { error: 'agents may not delete projects; ask the user' });

      if (req.method === 'POST' && !id) {
        const v = validate(body, false);
        if (typeof v === 'string') return send(res, 400, { error: v });
        if (needSession(v)) return;
        const now = new Date().toISOString();
        const { session, review, ...fields } = v;
        const p = { id: crypto.randomUUID().slice(0, 8), status: 'active', notes: '', ...fields, sessions: [], created: now, updated: now };
        linkSession(p, session, now);
        data.push(p);
        save(data);
        record({ at: now, project: p.id, name: p.name, category: p.category, event: 'created', status: p.status, notes: p.notes, agent: session?.agent ?? 'ui' });
        return send(res, 201, p);
      }
      if (req.method === 'PATCH' && id) {
        const v = validate(body, true);
        if (typeof v === 'string') return send(res, 400, { error: v });
        if (needSession(v)) return;
        const { session, review, ...fields } = v;
        const now = new Date().toISOString();
        const before = data[idx];
        const changes = Object.fromEntries(
          Object.entries(fields).filter(([k, val]) => before[k] !== val).map(([k, val]) => [k, { from: before[k], to: val }]),
        );
        data[idx] = { ...before, ...fields, updated: now };
        // A check-in session updates on the user's behalf; linking it would add a resume link that leads away from the work.
        if (!review) linkSession(data[idx], session, now);
        save(data);
        const p = data[idx];
        record({
          at: now, project: p.id, name: p.name, category: p.category, agent: session?.agent ?? 'ui', review: !!review,
          ...(Object.keys(changes).length ? { event: 'updated', changes } : { event: 'reviewed' }),
        });
        return send(res, 200, p);
      }
      if (req.method === 'DELETE' && id) {
        const [p] = data.splice(idx, 1);
        save(data);
        record({ at: new Date().toISOString(), project: p.id, name: p.name, category: p.category, event: 'deleted', agent: 'ui' });
        return send(res, 200, p);
      }
      send(res, 405, { error: 'method not allowed' });
    });
  })
  .listen(PORT, () => console.log(`Tracker on http://localhost:${PORT}`));
