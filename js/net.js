// ============================================================
// net.js — online play, peer-to-peer (WebRTC via PeerJS).
//
// START SERVER: this phone becomes the HOST. It gets a 5-letter
//   code, runs the real game (bots, bullets, storm…) and sends a
//   snapshot ~15 times a second to everyone who joined.
// JOIN SERVER: type the code. Your phone builds the same island
//   (same seed), sends your controls to the host ~20 times a second
//   and draws what the host sends back. Walking is predicted on your
//   own phone so it never feels laggy.
// STOP SERVER: the host closes the server. Players still in a match
//   are taken over by bots so the host's match can continue.
//
// GitHub Pages only serves files, so there is no real server: the
// free PeerJS cloud is only used to find each other, after that the
// phones talk directly.
// ============================================================
MF.Net = (() => {
  const U = MF.U, C = MF.CFG;
  const PREFIX = 'mf3v3-';                 // PeerJS id = PREFIX + code
  const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const MAX_PLAYERS = 8;
  const SNAP_HZ = 15, CMD_HZ = 20;
  const MAX_BUFFER = 512 * 1024;           // skip a snapshot when a phone can't keep up
  const FX_RANGE = 1400;                   // only send effects near a player

  let role = 'off';                        // off | host | client
  let peer = null, code = '', status = '', error = '';
  let onChange = () => {};
  let myName = 'PLAYER';
  try { myName = localStorage.getItem('mf3_name') || ('PLAYER' + Math.floor(Math.random() * 90 + 10)); } catch (e) {}

  // host
  const clients = new Map();               // pid -> { pid, name, conn, inMatch, fighter, cache, events }
  let pidSeq = 0, snapT = 0;
  let opts = { team: 'solo', bots: true }; // team: solo | duo-random | duo-bot
  try { Object.assign(opts, JSON.parse(localStorage.getItem('mf3_netopts') || '{}')); } catch (e) {}

  // client
  let hostConn = null, myPid = null, cmdT = 0, lobby = null, leaving = false;

  const r1 = (v) => Math.round(v * 10) / 10;
  const r2 = (v) => Math.round(v * 100) / 100;
  const changed = () => { try { onChange(); } catch (e) { console.error(e); } };
  const cleanName = (s) => String(s || '').replace(/[^\p{L}\p{N} _\-]/gu, '').trim().slice(0, 12).toUpperCase() || 'PLAYER';
  const inMatch = () => MF.G.phase !== 'menu';

  // ============================================================
  // lobby / connection
  // ============================================================
  function makeCode() { let s = ''; for (let i = 0; i < 5; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]; return s; }
  const peerAvailable = () => typeof window.Peer === 'function';

  function startServer() {
    if (role !== 'off') return;
    role = 'host'; error = ''; code = makeCode(); clients.clear();
    status = 'Starting server…';
    changed();
    if (!peerAvailable()) { status = 'Offline: could not load PeerJS. You can still play with bots.'; changed(); return; }
    openHostPeer();
  }

  function openHostPeer() {
    peer = new window.Peer(PREFIX + code, { debug: 0 });
    peer.on('open', () => { status = 'Server is running — share the code!'; changed(); });
    peer.on('connection', onClientConn);
    peer.on('disconnected', () => { if (role === 'host' && peer && !peer.destroyed) try { peer.reconnect(); } catch (e) {} });
    peer.on('error', (e) => {
      if (role !== 'host') return;
      if (e.type === 'unavailable-id') { try { peer.destroy(); } catch (x) {} code = makeCode(); openHostPeer(); return; }
      if (e.type === 'peer-unavailable') return;
      status = 'Server problem: ' + (e.type || e.message) + '. You can still play with bots.';
      changed();
    });
  }

  function stopServer() {
    if (role === 'client') return leave();
    if (role !== 'host') return;
    for (const c of [...clients.values()]) { safeSend(c.conn, { t: 'bye' }); dropClient(c, 'stopped'); }
    clients.clear();
    try { peer && peer.destroy(); } catch (e) {}
    peer = null; role = 'off'; code = ''; status = '';
    changed();
  }

  function joinServer(raw) {
    if (role !== 'off') return;
    const c = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (c.length !== 5) { error = 'The code has 5 letters'; changed(); return; }
    if (!peerAvailable()) { error = 'Could not load PeerJS — check your internet'; changed(); return; }
    role = 'client'; code = c; error = ''; lobby = null; myPid = null; leaving = false;
    status = 'Connecting to ' + c + '…';
    changed();
    peer = new window.Peer({ debug: 0 });
    peer.on('open', () => {
      hostConn = peer.connect(PREFIX + c, { reliable: true, serialization: 'json' });
      hostConn.on('open', () => { status = 'Connected — saying hi…'; changed(); hostConn.send({ t: 'hello', name: myName }); });
      hostConn.on('data', onClientData);
      hostConn.on('close', () => lostHost('The connection to the host was lost'));
      hostConn.on('error', () => lostHost('The connection to the host was lost'));
    });
    peer.on('error', (e) => {
      if (role !== 'client') return;
      lostHost(e.type === 'peer-unavailable' ? `No server with code ${c}` : 'Could not connect (' + (e.type || 'error') + ')');
    });
    // a connection that never opens (strict mobile networks block direct links)
    setTimeout(() => { if (role === 'client' && !myPid && code === c) lostHost("Couldn't reach the host. Try the same Wi-Fi, or a different network."); }, 15000);
  }

  function leave() {
    if (role !== 'client') return;
    leaving = true;
    safeSend(hostConn, { t: 'bye' });
    closeClient();
    status = ''; changed();
    if (inMatch()) MF.UI.toMenu(true);
  }

  function closeClient() {
    const p = peer;
    role = 'off'; hostConn = null; myPid = null; lobby = null; peer = null; code = '';
    setTimeout(() => { try { p && p.destroy(); } catch (e) {} }, 100);
  }

  function lostHost(msg) {
    if (role !== 'client' || leaving) return;
    closeClient();
    error = msg; status = '';
    changed();
    if (inMatch()) { MF.UI.toMenu(true); MF.UI.toast(msg.toUpperCase()); }
  }

  function safeSend(conn, msg) { try { if (conn && conn.open) conn.send(msg); } catch (e) {} }

  // ---------- host: incoming players ----------
  function onClientConn(conn) {
    conn.on('data', (m) => onHostData(conn, m));
    conn.on('close', () => { const c = clients.get(conn.pid); if (c) dropClient(c, 'left'); });
    conn.on('error', () => { const c = clients.get(conn.pid); if (c) dropClient(c, 'left'); });
  }

  function onHostData(conn, m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'hello') {
      if (conn.pid) return;
      if (clients.size + 1 >= MAX_PLAYERS) { safeSend(conn, { t: 'full' }); setTimeout(() => conn.close(), 300); return; }
      const pid = 'p' + (++pidSeq);
      conn.pid = pid;
      clients.set(pid, { pid, name: cleanName(m.name), conn, inMatch: false, fighter: null, cache: null, events: [] });
      safeSend(conn, { t: 'welcome', pid });
      broadcastLobby();
      return;
    }
    const c = clients.get(conn.pid);
    if (!c) return;
    if (m.t === 'bye') { dropClient(c, 'left'); try { conn.close(); } catch (e) {} return; }
    const f = c.inMatch ? c.fighter : null;
    if (!f || f.isBot || MF.G.phase === 'menu') return;
    if (m.t === 'c') { f.cmd = cleanCmd(m.c); f.cmdAt = performance.now(); }
    else if (m.t === 'a' && typeof m.n === 'string' && Array.isArray(m.a)) MF.Act.run(f, m.n, m.a);
  }

  function cleanCmd(c) {
    c = c || {};
    const num = (v, a, b) => (typeof v === 'number' && isFinite(v) ? U.clamp(v, a, b) : 0);
    const pos = Array.isArray(c.pos) && c.pos.length === 2 && c.pos.every((v) => typeof v === 'number' && isFinite(v)) ? c.pos : null;
    return { mx: num(c.mx, -1, 1), my: num(c.my, -1, 1), aim: num(c.aim, -10, 10), fire: !!c.fire, interact: !!c.interact, pos };
  }

  // A player left (or the server stopped): a bot takes over their fighter
  function dropClient(c, why) {
    if (!clients.has(c.pid)) return;
    clients.delete(c.pid);
    const f = c.fighter, G = MF.G;
    if (c.inMatch && f && !f.isBot && G.fighters.includes(f) && G.phase !== 'menu') {
      f.isBot = true; f.cmd = null;
      MF.AI.init(f);
      if (f.state === 'bus') MF.AI.planDrop(f, G.bus);
      if (f.alive) MF.Match.pushFeed({ text: `${f.name} ${why === 'stopped' ? 'was disconnected' : 'left'} — a bot took over`, weapon: '', teams: [f.team] });
    }
    try { c.conn.close(); } catch (e) {}
    broadcastLobby();
  }

  function lobbyInfo() {
    return {
      players: [{ name: myName, host: true }, ...[...clients.values()].map((c) => ({ name: c.name, playing: c.inMatch && inMatch() }))],
      opts: { ...opts }, playing: inMatch(),
    };
  }
  function broadcastLobby() {
    const info = lobbyInfo();
    for (const c of clients.values()) safeSend(c.conn, { t: 'lobby', ...info });
    changed();
  }

  function setOpts(o) {
    if (role === 'client') return;
    Object.assign(opts, o);
    try { localStorage.setItem('mf3_netopts', JSON.stringify(opts)); } catch (e) {}
    if (role === 'host') broadcastLobby(); else changed();
  }
  function setName(n) {
    myName = cleanName(n);
    try { localStorage.setItem('mf3_name', myName); } catch (e) {}
    if (role === 'host') broadcastLobby();
  }

  // ---------- host: start a match for everyone ----------
  // Returns an error text, or null when the match started
  function startMatch() {
    if (role === 'client') return 'ONLY THE HOST CAN START';
    const roster = [{ pid: 'host', name: myName }];
    for (const c of clients.values()) roster.push({ pid: c.pid, name: c.name });
    const mo = { duo: opts.team !== 'solo', duoMate: opts.team === 'duo-random' ? 'random' : 'bot', bots: !!opts.bots, roster, localPid: 'host' };
    if (MF.Match.teamCount(mo) < 2) return 'NEED 2 TEAMS — TURN BOTS ON OR WAIT FOR PLAYERS';
    MF.UI.startGame(mo);
    const info = MF.Match.startInfo();
    for (const c of clients.values()) {
      c.inMatch = true;
      c.fighter = MF.G.fighters.find((f) => f.pid === c.pid) || null;
      c.cache = newCache();
      c.events = [];
      safeSend(c.conn, { t: 'start', info, you: c.pid });
    }
    snapT = 1;                     // first snapshot right away
    broadcastLobby();
    return null;
  }

  // The host went back to the menu: the match is over for everyone
  function endMatch() {
    if (role !== 'host') return;
    for (const c of clients.values()) { c.inMatch = false; c.fighter = null; safeSend(c.conn, { t: 'end' }); }
    broadcastLobby();
  }

  // ============================================================
  // host → clients: snapshots
  // ============================================================
  const wallSig = (w) => w.mat + w.owner + w.segs.map((s) => Math.round(s.hp) + s.state[0]).join(',');
  function newCache() {
    const walls = new Map();
    for (const w of MF.G.walls.values()) walls.set(w.key, wallSig(w));     // the client built these walls itself
    return { walls, loot: new Set(), props: 0, chests: 0, inv: new Map(), feed: '', out: '' };
  }

  // Everything about a fighter that changes during a match
  function fighterState(f) {
    const ids = (a) => (a && a.length ? a.map((x) => x.id) : 0);
    return [
      f.id, r1(f.x), r1(f.y), r2(f.aim), r1(f.hp), r1(f.shield),
      (f.alive ? 1 : 0) | (f.down ? 2 : 0), f.state, r2(f.z), r1(f.downHp), r2(f.reviveProg),
      f.reviveBy ? f.reviveBy.id : 0, f.kills, f.placement, f.killedBy ? f.killedBy.id : 0, f.knockedBy ? f.knockedBy.id : 0,
      r2(f.swingT), r2(f.reloadT), f.use ? [f.use.slot, f.use.id, r2(f.use.t), f.use.dur] : 0,
      r2(f.openProg), f.openChest ? f.openChest.ci : -1, ids(f.cards), r2(f.hurtFlash), r1(f.lastHurtT),
    ];
  }
  const invOf = (f) => [f.slots, f.mats, f.active, f.pickaxe ? 1 : 0, f.buildMat];
  const wallData = (w) => [w.key, w.k, w.cx, w.cy, w.mat, w.owner, w.id, w.segs.map((s) => [r1(s.hp), r1(s.max), s.state]), r2(w.buildT), w.buildDur, r1(w.hitT)];

  function buildSnap(c) {
    const G = MF.G, ca = c.cache;
    const s = { t: 's', tm: r2(G.time), ph: G.phase };
    s.bus = [r2(G.bus.t * 1000) / 1000, r1(G.bus.x), r1(G.bus.y), G.bus.done ? 1 : 0];
    const st = G.storm;
    s.st = [st.phase, r2(st.timer), st.shrinking ? 1 : 0, r1(st.cx), r1(st.cy), r1(st.r), r1(st.nx), r1(st.ny), r1(st.nr), st.dps];
    s.f = G.fighters.map(fighterState);

    // inventories (only when they changed)
    const inv = [];
    for (const f of G.fighters) {
      const d = invOf(f), sig = JSON.stringify(d);
      if (ca.inv.get(f.id) !== sig) { ca.inv.set(f.id, sig); inv.push([f.id, ...d]); }
    }
    if (inv.length) s.inv = inv;

    // walls (new / changed / gone)
    const w = [];
    for (const wall of G.walls.values()) {
      const sig = wallSig(wall);
      if (ca.walls.get(wall.key) !== sig) { ca.walls.set(wall.key, sig); w.push(wallData(wall)); }
    }
    for (const key of ca.walls.keys()) if (!G.walls.has(key)) { ca.walls.delete(key); w.push([key, 0]); }
    if (w.length) s.w = w;

    // loot on the ground
    const now = new Set(), add = [];
    for (const l of G.loot) {
      now.add(l.id);
      if (!ca.loot.has(l.id)) { ca.loot.add(l.id); add.push([l.id, r1(l.x), r1(l.y), l.inst, r1(l.t)]); }
    }
    const gone = [];
    for (const id of ca.loot) if (!now.has(id)) { ca.loot.delete(id); gone.push(id); }
    if (add.length) s.la = add;
    if (gone.length) s.lr = gone;

    // trees / rocks / cars that got hit, chests that got opened
    const pl = G.netLog.props, cl = G.netLog.chests;
    if (ca.props < pl.length) { s.p = pl.slice(ca.props).map((p) => [p.pid, r1(p.hp)]); ca.props = pl.length; }
    if (ca.chests < cl.length) { s.c = cl.slice(ca.chests); ca.chests = cl.length; }

    // fast moving things: always the full list
    s.b = G.bullets.map((b) => [r1(b.x), r1(b.y), r1(b.vx), r1(b.vy), b.color, b.rocket ? 1 : 0]);
    s.th = G.throwables.map((t) => [t.type, r1(t.x), r1(t.y), r2(t.fuse)]);
    s.pd = G.pads.map((p) => [r1(p.x), r1(p.y), p.r, r2(p.t)]);
    if (G.duo) {
      s.cards = G.cards.map((k) => [r1(k.x), r1(k.y), k.f.id, k.team, r1(k.expires), r1(k.t)]);
      s.vans = G.vans.map((v) => [r1(v.cd), r2(v.prog), v.by ? v.by.id : 0]);
    }
    const fs = JSON.stringify(G.feed);
    if (fs !== ca.feed) { ca.feed = fs; s.feed = G.feed; }
    const os = [...G.outTeams].join(',');
    if (os !== ca.out) { ca.out = os; s.out = [...G.outTeams]; }
    s.win = [G.winner ? G.winner.id : 0, G.winnerTeam];
    s.sw = c.fighter && c.fighter.swapLoot ? c.fighter.swapLoot.id : 0;
    if (c.events.length) { s.ev = c.events; c.events = []; }
    return s;
  }

  function hostUpdate(dt) {
    if (role !== 'host' || !clients.size || !inMatch()) return;
    snapT += dt;
    if (snapT < 1 / SNAP_HZ) return;
    snapT = 0;
    for (const c of clients.values()) {
      if (!c.inMatch || !c.conn.open) continue;
      const dc = c.conn.dataChannel;
      if (dc && dc.bufferedAmount > MAX_BUFFER) continue;
      safeSend(c.conn, buildSnap(c));
    }
  }

  // ---------- events for one player (banners, death screen, hitmarker…) ----------
  // Fighters are sent as {$f: id}; the client turns them back into its own objects
  function ser(v) {
    if (Array.isArray(v)) return v.map(ser);
    if (v && typeof v === 'object' && 'team' in v && 'hp' in v && 'id' in v) return { $f: v.id };
    return v;
  }
  function tellRemote(f, fn, args) {
    if (role !== 'host') return;
    for (const c of clients.values()) if (c.inMatch && c.fighter === f) c.events.push({ u: fn, a: ser(args) });
  }

  // Visual effects: sent to players close enough to see them
  function fx(kind, args, aId, fId) {
    if (role !== 'host' || !clients.size || !inMatch()) return;
    for (const c of clients.values()) {
      if (!c.inMatch) continue;
      const me = c.fighter;
      if (kind === 'dmg') {
        // damage numbers: only for your own hits / hits on you (or while spectating)
        if (me && me.alive && me.id !== aId && me.id !== fId) continue;
      } else if (me && me.alive && me.state !== 'bus' && U.dist(me.x, me.y, args[0], args[1]) > FX_RANGE) continue;
      c.events.push({ x: kind, a: kind === 'dmg' ? [...args.map((v) => (typeof v === 'number' ? r1(v) : v)), aId, fId] : args.map((v) => (typeof v === 'number' ? r1(v) : v)) });
    }
  }

  // Wrap the renderer's effect calls so the host also sends them to clients
  let fxDepth = 0;
  function wrapRender() {
    for (const name of ['burst', 'flash', 'explosion', 'shockwave']) {
      const orig = MF.Render[name];
      MF.Render[name] = (...a) => {
        fxDepth++;
        try { orig(...a); } finally { fxDepth--; }
        if (fxDepth === 0 && role === 'host') fx(name, a);   // explosion() calls burst(): send it once
      };
    }
  }

  // ============================================================
  // client: apply what the host sends
  // ============================================================
  function onClientData(m) {
    if (!m || typeof m !== 'object' || role !== 'client') return;
    switch (m.t) {
      case 'welcome': myPid = m.pid; status = 'Connected!'; changed(); break;
      case 'full': lostHost('That server is full'); break;
      case 'lobby': lobby = m; status = m.playing && !inMatch() ? 'A match is running — you join the next one' : 'In the lobby — waiting for the host'; changed(); break;
      case 'start': startClientMatch(m.info); break;
      case 's': if (inMatch() && MF.G.isClient) applySnap(m); break;
      case 'end': if (inMatch()) MF.UI.toMenu(true); break;
      case 'bye': lostHost('The host stopped the server'); break;
    }
  }

  function startClientMatch(info) {
    MF.UI.startClientGame(info, myPid);
    const G = MF.G;
    G.propById = new Map(G.props.map((p) => [p.pid, p]));
    cmdT = 0;
  }

  const BOOL_DOWN = 2;
  function applySnap(s) {
    const G = MF.G, P = G.player, byId = MF.Match.fighterById;
    G.time = s.tm;
    G.phase = s.ph;
    const b = G.bus;
    b.t = s.bus[0]; b.x = s.bus[1]; b.y = s.bus[2]; b.done = !!s.bus[3];
    const st = G.storm;
    [st.phase, st.timer, st.shrinking, st.cx, st.cy, st.r, st.nx, st.ny, st.nr, st.dps] = s.st;
    st.shrinking = !!st.shrinking;

    for (const a of s.f) {
      const f = byId(a[0]);
      if (!f) continue;
      const [, x, y, aim, hp, shield, flags, state, z, downHp, reviveProg, reviveBy, kills, placement, killedBy, knockedBy,
             swingT, reloadT, use, openProg, openCi, cards, hurtFlash, lastHurtT] = a;
      const wasState = f.state, off = U.dist(f.x, f.y, x, y);
      if (f === P && state === 'ground' && wasState === 'ground' && f.alive) {
        // trust our own walking; only fix big differences (pushed by a wall, launch pad…)
        if (off >= 120) { f.x = x; f.y = y; }
      } else if (!f.netSeen || off > 300 || state !== wasState) {
        f.x = x; f.y = y;                  // teleport (bus, reboot, landing); otherwise clientUpdate glides there
      }
      f.tx = x; f.ty = y; f.netSeen = true;
      if (!(f === P && state === 'ground')) f.aim = aim;
      f.hp = hp; f.shield = shield; f.alive = !!(flags & 1); f.down = !!(flags & BOOL_DOWN);
      f.state = state; f.z = z; f.downHp = downHp; f.reviveProg = reviveProg; f.reviveBy = byId(reviveBy);
      f.kills = kills; f.placement = placement; f.killedBy = byId(killedBy); f.knockedBy = byId(knockedBy);
      f.swingT = swingT; f.reloadT = reloadT;
      f.use = use ? { slot: use[0], id: use[1], t: use[2], dur: use[3] } : null;
      f.openProg = openProg; f.openChest = openCi >= 0 ? G.chests[openCi] : null;
      f.cards = cards ? cards.map(byId).filter(Boolean) : [];
      f.hurtFlash = hurtFlash; f.lastHurtT = lastHurtT;
    }

    if (s.inv) for (const [id, slots, mats, active, pickaxe, buildMat] of s.inv) {
      const f = byId(id);
      if (!f) continue;
      f.slots = slots; f.mats = mats; f.active = active; f.pickaxe = !!pickaxe;
      if (f !== P) f.buildMat = buildMat;          // your own material choice stays yours
    }

    if (s.w) for (const d of s.w) {
      if (d[1] === 0) { G.walls.delete(d[0]); continue; }
      const [key, k, cx, cy, mat, owner, id, segs, buildT, buildDur, hitT] = d;
      G.walls.set(key, { id, k, cx, cy, key, mat, owner, hitT, buildT, buildDur,
                         segs: segs.map(([hp, max, state]) => ({ hp, max, state })) });
    }

    if (s.la) for (const [id, x, y, inst, t] of s.la) G.loot.push({ id, x, y, inst, t });
    if (s.lr) { const gone = new Set(s.lr); G.loot = G.loot.filter((l) => !gone.has(l.id)); }

    if (s.p) for (const [pid, hp] of s.p) {
      const p = G.propById.get(pid);
      if (!p || p.dead) continue;
      p.hp = hp; p.hitT = G.time;
      if (hp <= 0) MF.World.removeProp(p);
    }
    if (s.c) for (const ci of s.c) if (G.chests[ci]) G.chests[ci].opened = true;

    G.bullets = s.b.map(([x, y, vx, vy, color, rocket]) => ({ x, y, px: x - vx * 0.016, py: y - vy * 0.016, vx, vy, color, rocket: !!rocket }));
    G.throwables = s.th.map(([type, x, y, fuse]) => ({ type, x, y, fuse }));
    G.pads = s.pd.map(([x, y, r, t]) => ({ x, y, r, t }));
    if (s.cards) G.cards = s.cards.map(([x, y, fid, team, expires, t]) => ({ x, y, f: byId(fid), team, expires, t })).filter((k) => k.f);
    if (s.vans) s.vans.forEach(([cd, prog, by], i) => { const v = G.vans[i]; if (v) { v.cd = cd; v.prog = prog; v.by = byId(by); } });
    if (s.feed) G.feed = s.feed;
    if (s.out) G.outTeams = new Set(s.out);
    G.winner = byId(s.win[0]); G.winnerTeam = s.win[1];
    if (P) P.swapLoot = s.sw ? G.loot.find((l) => l.id === s.sw) || null : null;

    if (s.ev) for (const e of s.ev) runEvent(e);
  }

  function des(v) {
    if (Array.isArray(v)) return v.map(des);
    if (v && typeof v === 'object' && '$f' in v) return MF.Match.fighterById(v.$f);
    return v;
  }
  const UI_EVENTS = new Set(['banner', 'toast', 'onJump', 'onLand', 'onPlayerDeath', 'onPlayerWaiting', 'onRebooted',
                             'onWinner', 'onKnocked', 'hitmarker', 'pickupText']);
  function runEvent(e) {
    try {
      if (e.u && UI_EVENTS.has(e.u)) { MF.UI[e.u](...des(e.a)); return; }
      if (e.x === 'dmg') {
        const [x, y, v, color, aId, fId] = e.a, w = MF.Match.camTarget();
        if (w && (w.id === aId || w.id === fId)) MF.Render.dmgNum(x, y, v, color);
        return;
      }
      if (e.x && ['burst', 'flash', 'explosion', 'shockwave'].includes(e.x)) MF.Render[e.x](...e.a);
    } catch (err) { console.error('net event', e, err); }
  }

  // Every frame on a client (instead of Match.update)
  function clientUpdate(dt) {
    const G = MF.G, P = G.player;
    if (G.phase === 'menu') return;
    G.time += dt;

    // your controls: walk now, send them to the host
    if (P) {
      MF.Input.applyToPlayer(P, dt);
      cmdT += dt;
      if (cmdT >= 1 / CMD_HZ && P.cmd) { cmdT = 0; safeSend(hostConn, { t: 'c', c: P.cmd }); }
    }

    // smooth everyone else between snapshots
    const k = Math.min(1, dt * 14);
    for (const f of G.fighters) {
      if (f.tx == null) continue;
      if (f === P && f.state === 'ground' && f.alive) continue;
      f.x += (f.tx - f.x) * k; f.y += (f.ty - f.y) * k;
    }
    for (const f of G.fighters) { f.hurtFlash = Math.max(0, f.hurtFlash - dt); f.swingT = Math.max(0, f.swingT - dt); }

    // keep fast things moving until the next snapshot
    const b = G.bus;
    if (b && !b.done) { b.t = Math.min(1, b.t + (C.BUS_SPEED * dt) / b.len); b.x = U.lerp(b.x0, b.x1, b.t); b.y = U.lerp(b.y0, b.y1, b.t); }
    for (const bl of G.bullets) { bl.px = bl.x; bl.py = bl.y; bl.x += bl.vx * dt; bl.y += bl.vy * dt; }
    for (const p of G.pads) p.t += dt;
    if (G.storm) G.storm.timer -= dt;

    if (G.spectating && !G.spectating.alive) {
      const alive = G.fighters.filter((f) => f.alive && f !== P);
      G.spectating = alive.length ? U.pick(alive) : null;
    }
  }

  // ============================================================
  // actions from this device's player
  // ============================================================
  const INSTANT = new Set(['slot', 'pickaxe', 'mat']);   // also apply locally so the hotbar reacts at once
  function act(name, ...args) {
    const P = MF.G.player;
    if (!P) return;
    if (MF.G.isClient) {
      safeSend(hostConn, { t: 'a', n: name, a: args });
      if (INSTANT.has(name)) MF.Act.run(P, name, args);
      return;
    }
    MF.Act.run(P, name, args);
  }

  function init(cb) { onChange = cb || onChange; wrapRender(); }

  return {
    init, startServer, stopServer, joinServer, leave, startMatch, endMatch, setOpts, setName,
    hostUpdate, clientUpdate, tellRemote, fx, act,
    get role() { return role; }, get code() { return code; }, get status() { return status; },
    get error() { return error; }, get name() { return myName; }, get opts() { return role === 'client' && lobby ? lobby.opts : opts; },
    get players() { return role === 'host' ? lobbyInfo().players : lobby ? lobby.players : []; },
    clearError() { error = ''; },
  };
})();
