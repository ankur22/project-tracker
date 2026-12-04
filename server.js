// Zero-dependency project tracker. Run: node server.js  (PORT env optional, default 4321)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 4321;
const DB = process.env.DB || path.join(__dirname, 'projects.json');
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

const load = () => (fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB, 'utf8')) : []);
const save = (data) => {
  fs.writeFileSync(DB + '.tmp', JSON.stringify(data, null, 2));
  fs.renameSync(DB + '.tmp', DB); // atomic, so a crash never leaves a half-written file
};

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
        send(res, 400, { error: 'session is required: add "session":{"agent":"opencode|claude|codex|pi","id":"<your session ID>","dir":"<session start dir>"} (see the project-tracker skill)' });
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
        return send(res, 201, p);
      }
      if (req.method === 'PATCH' && id) {
        const v = validate(body, true);
        if (typeof v === 'string') return send(res, 400, { error: v });
        if (needSession(v)) return;
        const { session, review, ...fields } = v;
        const now = new Date().toISOString();
        data[idx] = { ...data[idx], ...fields, updated: now };
        // A check-in session updates on the user's behalf; linking it would add a resume link that leads away from the work.
        if (!review) linkSession(data[idx], session, now);
        save(data);
        return send(res, 200, data[idx]);
      }
      if (req.method === 'DELETE' && id) {
        const [p] = data.splice(idx, 1);
        save(data);
        return send(res, 200, p);
      }
      send(res, 405, { error: 'method not allowed' });
    });
  })
  .listen(PORT, () => console.log(`Tracker on http://localhost:${PORT}`));
