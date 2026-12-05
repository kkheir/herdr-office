// Live "office" view of coding agents. node server.js → http://localhost:8270
// Sources: herdr (`hc events`) when installed, and Claude Code hooks POSTing to /hook (see README).
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');
const readline = require('readline');

const PORT = +process.env.PORT || 8270;
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const terms = new Map();    // address -> hc terminal object
const sessions = new Map(); // id -> Claude Code session reported by hooks
const clients = new Set();

// Only coding agents get a desk; plain shells have no status.app.
const view = () => [...terms.values()]
  .filter(t => t.state === 'live' && t.status && t.status.app)
  .map(t => ({
    id: t.address,
    agent: t.status.app,
    state: t.status.state,           // working | idle | done | error | ...
    msg: t.status.msg || '',
    title: t.title || '',
    repo: path.basename(t.cwd || ''),
    cwd: t.cwd || '',
    space: ((t.labels && t.labels.where) || '').split(' / ')[0],
    role: (t.labels && t.labels['office.role']) || '',
    turn: t.turn,
    since: t.status_ms,
    ctl: true, // herdr can focus, stop and type into it
  }))
  .concat([...sessions.values()].map(({ transcript, last, ...s }) => s))
  .map(a => ({ ...a, subs: subTree[a.id] || [] }));

let pushTimer;
const push = () => {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    const msg = `data: ${JSON.stringify(view())}\n\n`;
    for (const res of clients) res.write(msg);
  }, 150);
};

const run = (cmd, args, timeout = 20000) => new Promise(resolve =>
  execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 8 << 20 },
    (err, out, errOut) => resolve({ ok: !err, out: String(out || errOut || (err && err.message) || '').trim() })));

const refresh = async (addr) => {
  const r = await run('hc', ['get', addr, '--json']);
  if (!r.ok) terms.delete(addr); else try { terms.set(addr, JSON.parse(r.out)); } catch {}
  push();
};

// ---- herdr ----------------------------------------------------------------------
let noHerdr = false;
function follow() {
  const p = spawn('hc', ['events', '--json'], { windowsHide: true });
  p.on('error', e => { if (e.code === 'ENOENT') noHerdr = true; });
  readline.createInterface({ input: p.stdout }).on('line', (line) => {
    let o; try { o = JSON.parse(line); } catch { return; }
    if (o.terminals) { terms.clear(); for (const t of o.terminals) terms.set(t.address, t); return push(); }
    const e = o.params;
    if (o.method !== 'event' || !e || !e.terminal) return;
    const t = terms.get(e.terminal);
    if (t && e.type === 'status') { t.status = e.data.status; t.status_ms = Date.now(); return push(); }
    if (t && e.type === 'turn') { Object.assign(t, e.data); return push(); }
    refresh(e.terminal); // new / finished / title / anything else: re-read that terminal
  });
  p.on('close', () => noHerdr
    ? console.log('herdr not installed: showing Claude Code hook sessions only')
    : setTimeout(follow, 2000)); // core restarted → reconnect
}
follow();

// ---- Claude Code hooks: every hook POSTs its JSON to /hook ----------------------
const HOOK_STATE = { SessionStart: 'idle', UserPromptSubmit: 'working', PreToolUse: 'working', Notification: 'done', Stop: 'done' };
const oneLine = (s, n = 160) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const toolHint = i => oneLine(i && (i.command || i.file_path || i.pattern || i.url || i.description), 120);

function onHook(h) {
  const id = 'c' + String(h.session_id || '').replace(/[^0-9a-z]/gi, '').slice(0, 8).toLowerCase();
  if (id === 'c') return;
  if (h.hook_event_name === 'SessionEnd') { sessions.delete(id); return push(); }
  const state = HOOK_STATE[h.hook_event_name];
  if (!state) return;
  const cwd = h.cwd || '', now = Date.now();
  const s = sessions.get(id) || { id, agent: 'claude-code', title: '', msg: '', role: '', ctl: false };
  Object.assign(s, { cwd, repo: path.basename(cwd), space: path.basename(cwd), transcript: h.transcript_path, last: now });
  if (s.state !== state) { s.state = state; s.since = now; }
  if (h.prompt) s.title = oneLine(h.prompt);
  s.msg = h.tool_name ? oneLine(`${h.tool_name} ${toolHint(h.tool_input)}`)
    : oneLine(h.message) || (state === 'done' ? 'Finished, waiting for you' : '');
  sessions.set(id, s);
  push();
}
// A session that died without a SessionEnd hook leaves after 12h of silence.
setInterval(() => {
  for (const [id, s] of sessions) if (Date.now() - s.last > 12 * 3600e3) sessions.delete(id);
  push();
}, 600e3);

// ---- transcripts (Claude Code writes them under ~/.claude/projects) ---------------
const CLAUDE = path.join(os.homedir(), '.claude');
const PROJECTS = path.join(CLAUDE, 'projects').toLowerCase();

// Message parts of the last `bytes` of a transcript: [{who, part}], oldest first.
async function tailParts(file, bytes) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const { size } = await fh.stat(), len = Math.min(size, bytes);
    const { buffer } = await fh.read(Buffer.alloc(len), 0, len, size - len);
    const out = [];
    for (const line of buffer.toString('utf8').split('\n')) {
      let o; try { o = JSON.parse(line); } catch { continue; }
      const c = !o.isMeta && (o.type === 'user' || o.type === 'assistant') && o.message && o.message.content;
      for (const part of typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : []) out.push({ who: o.type, part });
    }
    return out;
  } finally { fh.close(); }
}

// The drawer's "screen" for a hook session or subagent, read only from ~/.claude/projects.
async function transcriptTail(file) {
  if (!file || !file.endsWith('.jsonl') || !path.resolve(file).toLowerCase().startsWith(PROJECTS))
    return { ok: false, out: 'No transcript yet.' };
  const out = [];
  for (const { who, part: p } of await tailParts(file, 256 << 10)) {
    if (p.type === 'text' && p.text.trim() && !p.text.startsWith('<')) out.push(`${who === 'user' ? 'You' : 'Claude'}: ${p.text.trim()}`);
    else if (p.type === 'tool_use') out.push(`  > ${p.name} ${toolHint(p.input)}`);
  }
  return { ok: true, out: out.slice(-60).join('\n\n') };
}

// ---- subagents: <session dir>/subagents/agent-<id>.meta.json (+ .jsonl) -----------
// A desk's session dir comes from its hook transcript_path, or for a herdr terminal from
// ~/.claude/sessions/<claude pid>.json plus the process tree (claude.exe → … → terminal pid).
const slug = cwd => cwd.replace(/[^a-zA-Z0-9]/g, '-');
const pidOwner = {}; // claude pid -> terminal address, or null when it isn't under one
let subTree = {}, subFiles = new Map(); // desk id -> [subagent rows]; subagent id -> its transcript

async function parents() {
  const r = process.platform === 'win32'
    ? await run('powershell', ['-NoProfile', '-c', 'Get-CimInstance Win32_Process | % { "$($_.ProcessId) $($_.ParentProcessId)" }'], 30000)
    : await run('ps', ['-A', '-o', 'pid=,ppid=']);
  return new Map(r.out.split('\n').map(l => l.trim().split(/\s+/).map(Number)));
}

async function sessionDirs() {
  const dirs = [...sessions.values()].filter(s => s.transcript).map(s => [s.id, s.transcript.replace(/\.jsonl$/, '')]);
  const termByPid = new Map([...terms.values()].filter(t => t.state === 'live').map(t => [t.pid, t.address]));
  if (!termByPid.size) return dirs;
  const files = await fs.promises.readdir(path.join(CLAUDE, 'sessions')).catch(() => []);
  const live = [];
  for (const f of files.filter(f => f.endsWith('.json'))) {
    try { live.push(JSON.parse(await fs.promises.readFile(path.join(CLAUDE, 'sessions', f), 'utf8'))); } catch {}
  }
  if (live.some(s => !(s.pid in pidOwner))) { // a new claude process: map it once
    const pp = await parents();
    for (const s of live) if (!(s.pid in pidOwner)) {
      let p = s.pid;
      for (let i = 0; i < 12 && p && !termByPid.has(p); i++) p = pp.get(p);
      pidOwner[s.pid] = termByPid.get(p) || null;
    }
  }
  for (const s of live) if (pidOwner[s.pid] && s.sessionId && s.cwd)
    dirs.push([pidOwner[s.pid], path.join(CLAUDE, 'projects', slug(s.cwd), s.sessionId)]);
  return dirs;
}

const SHOW_FINISHED = 10 * 60e3, STALE = 30 * 60e3;
async function scanSubs() {
  const tree = {}, files = new Map(), now = Date.now();
  for (const [owner, dir] of await sessionDirs()) {
    const sub = path.join(dir, 'subagents');
    for (const f of (await fs.promises.readdir(sub).catch(() => [])).filter(f => f.endsWith('.meta.json'))) {
      try {
        const meta = JSON.parse(await fs.promises.readFile(path.join(sub, f), 'utf8'));
        const agentId = f.slice(6, -10), log = path.join(sub, `agent-${agentId}.jsonl`);
        const st = await fs.promises.stat(log).catch(() => null);
        const age = now - (st ? st.mtimeMs : 0);
        if (meta.finished ? age > SHOW_FINISHED : age > STALE) continue; // long done, or its session died mid-run
        let msg = '';
        if (!meta.finished && st) {
          const tools = (await tailParts(log, 256 << 10)).filter(x => x.part.type === 'tool_use');
          const t = tools[tools.length - 1];
          if (t) msg = oneLine(`${t.part.name} ${toolHint(t.part.input)}`);
        }
        const id = owner + 's' + agentId.replace(/[^0-9a-z]/gi, '').slice(0, 10).toLowerCase();
        (tree[owner] ||= []).push({
          id, parent: owner, kind: meta.agentType || 'agent', depth: meta.spawnDepth || 1,
          state: meta.finished ? 'finished' : 'working', title: oneLine(meta.description), msg,
          since: meta.finished ? (st && st.mtimeMs) : (st && st.birthtimeMs),
        });
        files.set(id, log);
      } catch {}
    }
  }
  for (const l of Object.values(tree)) l.sort((a, b) => (a.since || 0) - (b.since || 0));
  subFiles = files;
  if (JSON.stringify(tree) !== JSON.stringify(subTree)) { subTree = tree; push(); }
}
(function loop() { scanSubs().catch(() => {}).finally(() => setTimeout(loop, 3000)); })();

// ---- agent controls: argv arrays (no shell), on an agent we already know --------
const ROLES = new Set(['cto', '']); // CEO is always you
async function assignRole(id, role) { // one CTO at a time, across herdr and hook sessions
  role = String(role || '');
  if (!ROLES.has(role)) return { ok: false, out: 'bad role' };
  const set = async (to, r) => {
    if (!terms.has(to)) { sessions.get(to).role = r; push(); return { ok: true, out: '' }; }
    const res = await run('hc', ['label', to, `office.role=${r}`]);
    refresh(to);
    return res;
  };
  if (role) for (const o of view()) if (o.id !== id && o.role === role) await set(o.id, '');
  return set(id, role);
}

const actions = {
  async show(t) {
    const l = t.labels || {};
    if (l['herdr.space']) await run('herdr-app', ['do', 'space.select', '--id', l['herdr.space']]);
    if (l['herdr.tab']) await run('herdr-app', ['do', 'tab.select', '--id', l['herdr.tab']]);
    return run('herdr-app', ['do', 'pane.focus', '--terminal', t.address]);
  },
  stop: (t) => run('hc', ['interrupt', t.address, '--timeout', '8']),
  // send waits for a person's unfinished draft, so don't hold the request open on it
  send(t, body) {
    const text = String(body.text || 'continue').slice(0, 20000);
    run('hc', ['send', t.address, text], 600000);
    return { ok: true, out: 'queued' };
  },
  screen: (t) => run('hc', ['read', t.address, '--lines', '200']),
  role: (t, body) => assignRole(t.address, body.role),
};
// Hook sessions have no terminal to drive: view only.
const hookActions = {
  screen: (s) => transcriptTail(s.transcript),
  role: (s, body) => assignRole(s.id, body.role),
};

const page = path.join(__dirname, 'office.html');
http.createServer((req, res) => {
  const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  // Only this machine's browser, on this page: no LAN, no other site driving the agents.
  if (!HOSTS.has(req.headers.host) || (req.headers.origin && !HOSTS.has(req.headers.origin.replace(/^https?:\/\//, ''))))
    return json(403, { ok: false, out: 'forbidden' });

  if (req.url === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    res.write(`data: ${JSON.stringify(view())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  const hook = req.url === '/hook';
  const m = hook ? [] : req.url.match(/^\/api\/([a-z][0-9a-z]+)\/(\w+)$/);
  if (m) {
    const t = hook || terms.get(m[1]) || sessions.get(m[1]) || (subFiles.has(m[1]) && { transcript: subFiles.get(m[1]) });
    const act = hook ? (_, h) => onHook(h)
      : terms.has(m[1]) ? actions[m[2]] : sessions.has(m[1]) ? hookActions[m[2]] : m[2] === 'screen' && hookActions.screen;
    if (req.method !== 'POST' || !/^application\/json/.test(req.headers['content-type'] || '')) return json(405, { ok: false, out: 'POST json only' });
    if (!t || !act) return json(404, { ok: false, out: 'unknown agent or action' });
    let body = '';
    req.on('data', d => { body += d; if (body.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      let r;
      try { r = await act(t, body ? JSON.parse(body) : {}); } catch (e) { r = e; }
      // Hooks always get an empty reply: a hook's stdout would land in Claude's context.
      if (hook) { res.writeHead(204); return res.end(); }
      if (r instanceof Error) json(500, { ok: false, out: r.message }); else json(200, r);
    });
    return;
  }

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  fs.createReadStream(page).pipe(res);
}).listen(PORT, '127.0.0.1', () => console.log(`agent office → http://localhost:${PORT}`));
