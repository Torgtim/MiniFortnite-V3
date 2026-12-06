// ============================================================
// match.js — one battle royale round: battle bus, gliding,
// storm circles, eliminations, victory, spectating.
//
// Online: the HOST runs this whole simulation for everyone.
// Clients only build the same island (same seed) and draw the
// snapshots the host sends (see net.js).
// ============================================================
MF.Match = (() => {
  const U = MF.U, C = MF.CFG;
  // Colours for real players (the host gets the classic yellow)
  const HUMAN_COLORS = ['#ffe066', '#ff9f43', '#66e0ff', '#c58cff', '#7dff8a', '#ff7aa8', '#ffffff', '#ffd1a1'];
  const IDLE_CMD = { mx: 0, my: 0, aim: 0, fire: false, interact: false };

  function newState() {
    MF.G = {
      time: 0, phase: 'menu',
      fighters: [], player: null, byId: new Map(),
      walls: new Map(), bullets: [], throwables: [], pads: [], noises: [],
      loot: [], chests: [], props: [], propGrid: new Map(), pois: [], houses: [], tiles: null,
      bus: null, storm: null, feed: [], winner: null, winnerTeam: null,
      duo: false, vans: [], cards: [], outTeams: new Set(),
      spectating: null, mode: 'fight',          // fight | build | edit (this device's player)
      ghost: null, buildSide: 0,
      seed: 0, isClient: false,                 // isClient: this device only mirrors the host
      netLog: { props: [], chests: [] },        // changes the host still has to send to clients
    };
  }
  newState();

  const fighterById = (id) => (id == null ? null : MF.G.byId.get(id) || null);
  function addFighter(f) { MF.G.fighters.push(f); MF.G.byId.set(f.id, f); return f; }

  // The island (terrain, houses, props, chests, loot, reboot vans).
  // Host and clients call this with the same seed → identical worlds.
  function buildWorld(seed, duo) {
    const G = MF.G;
    MF.Build.reset();
    U.withSeed(seed, () => {
      MF.World.generate(seed);
      if (duo) MF.Squad.setupVans(); else { G.vans = []; G.cards = []; }
    });
  }

  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  // Who plays in which team. Returns [{ human: rosterEntry | null, team }]
  //   roster:  real players [{ pid, name }]   (offline: just you)
  //   duo:     teams of 2
  //   duoMate: 'random' → real players are paired up randomly
  //            'bot'    → every real player gets a bot teammate
  //   bots:    false → no enemy bots (only real players)
  function planTeams({ roster, duo, duoMate, bots }) {
    const out = [];
    let team = 0;
    if (!duo) {
      roster.forEach((h) => out.push({ human: h, team: team++ }));
      if (bots) while (out.length < 1 + C.BOTS) out.push({ human: null, team: team++ });
      return out;
    }
    if (duoMate === 'random') {
      const hs = shuffle([...roster]);
      for (let i = 0; i < hs.length; i += 2) {
        out.push({ human: hs[i], team });
        if (hs[i + 1]) out.push({ human: hs[i + 1], team });
        else if (bots) out.push({ human: null, team });      // odd one out gets a bot teammate
        team++;
      }
    } else {
      // A bot teammate is what you asked for, so it comes even with enemy bots OFF
      roster.forEach((h) => { out.push({ human: h, team }); out.push({ human: null, team }); team++; });
    }
    if (bots) while (team < (C.DUO_BOTS + 1) / 2) { out.push({ human: null, team }); out.push({ human: null, team }); team++; }
    return out;
  }
  const teamCount = (opts) => new Set(planTeams(opts).map((s) => s.team)).size;

  // opts: { duo, duoMate, bots, roster: [{pid, name}], localPid, seed }
  function start(opts = {}) {
    newState();
    MF.F.reset();
    const G = MF.G;
    G.duo = !!opts.duo;
    G.seed = opts.seed != null ? opts.seed : (Math.random() * 1e9) | 0;
    buildWorld(G.seed, G.duo);

    const roster = opts.roster && opts.roster.length ? opts.roster : [{ pid: 'local', name: 'YOU' }];
    const slots = planTeams({ roster, duo: G.duo, duoMate: opts.duoMate || 'bot', bots: opts.bots !== false });
    const names = shuffle([...MF.BOT_NAMES]);
    let nh = 0, nb = 0;
    for (const s of slots) {
      if (s.human) {
        const f = addFighter(MF.F.create({ name: s.human.name, isBot: false, color: HUMAN_COLORS[roster.indexOf(s.human) % HUMAN_COLORS.length], team: s.team }));
        f.pid = s.human.pid; nh++;
      } else {
        const bot = addFighter(MF.F.create({ name: names[nb % names.length], isBot: true, color: MF.SKIN_COLORS[nb % MF.SKIN_COLORS.length], team: s.team }));
        MF.AI.init(bot); nb++;
      }
    }
    G.player = G.fighters.find((f) => f.pid === (opts.localPid || 'local')) || G.fighters[0];
    if (G.duo) MF.Squad.linkTeams();

    // Battle bus: across the island through (roughly) the middle
    const a = U.rand(Math.PI * 2), off = U.rand(-700, 700);
    const cx = C.WORLD / 2 + Math.cos(a + Math.PI / 2) * off, cy = C.WORLD / 2 + Math.sin(a + Math.PI / 2) * off;
    const L = C.WORLD * 0.62;
    G.bus = { x0: cx - Math.cos(a) * L, y0: cy - Math.sin(a) * L, x1: cx + Math.cos(a) * L, y1: cy + Math.sin(a) * L,
              t: 0, x: 0, y: 0, angle: a, len: L * 2, done: false };
    for (const f of G.fighters) { if (f.isBot) MF.AI.planDrop(f, G.bus); }
    if (G.duo) MF.AI.planTeamDrops();

    // Storm starts big; first circle is chosen right away
    G.storm = { phase: -1, timer: 0, shrinking: false,
                cx: C.WORLD / 2, cy: C.WORLD / 2, r: C.WORLD,
                fromX: 0, fromY: 0, fromR: 0, nx: C.WORLD / 2, ny: C.WORLD / 2, nr: C.WORLD, dps: 1 };
    nextCircle();
    G.storm.timer = MF.STORM[0].wait + 20;     // extra time for the bus ride
    G.phase = 'bus';
    G.mode = 'fight';
    MF.UI && MF.UI.onMatchStart();
  }

  // What a client needs to set up the same match (sent once by the host)
  function startInfo() {
    const G = MF.G;
    return {
      seed: G.seed, duo: G.duo, bus: { ...G.bus }, storm: { ...G.storm },
      roster: G.fighters.map((f) => [f.id, f.name, f.color, f.team, f.isBot ? 1 : 0, f.pid || null]),
    };
  }

  // Client side: build the same island and fighters, then wait for snapshots
  function clientStart(info, myPid) {
    newState();
    MF.F.reset();
    const G = MF.G;
    G.isClient = true;
    G.duo = !!info.duo; G.seed = info.seed;
    buildWorld(info.seed, G.duo);
    G.loot = [];                                 // the host sends every loot item
    for (const [id, name, color, team, isBot, pid] of info.roster) {
      const f = MF.F.create({ name, isBot: !!isBot, color, team });
      f.id = id; f.pid = pid;
      addFighter(f);
    }
    G.player = G.fighters.find((f) => f.pid === myPid) || null;
    if (G.duo) MF.Squad.linkTeams();
    G.bus = info.bus; G.storm = info.storm;
    G.phase = 'bus'; G.mode = 'fight';
    MF.UI && MF.UI.onMatchStart();
  }

  // ---------- tell a real player something (banner, death screen…) ----------
  // Runs the UI function right away for the player on this device, or
  // queues it for the phone of a remote player.
  function tell(f, fn, ...args) {
    if (!f || f.isBot) return;
    if (f === MF.G.player) { MF.UI && MF.UI[fn] && MF.UI[fn](...args); return; }
    if (f.pid && MF.Net) MF.Net.tellRemote(f, fn, args);
  }
  function tellAll(fn, ...args) { for (const f of MF.G.fighters) tell(f, fn, ...args); }

  // Floating damage numbers: shown to whoever is watching the attacker or the victim
  function dmgFx(attacker, victim, x, y, v, color) {
    const w = camTarget();
    if (MF.Render && (attacker === w || victim === w)) MF.Render.dmgNum(x, y, v, color);
    MF.Net && MF.Net.fx('dmg', [x, y, v, color], attacker ? attacker.id : 0, victim.id);
  }

  // Kill feed. `ids`/`teams` mark who it's about, so every player can
  // highlight the lines about themselves.
  function pushFeed(e) {
    const G = MF.G;
    e.t = G.time;
    e.ids = (e.ids || []).filter((x) => x != null);
    G.feed.unshift(e);
    G.feed.length = Math.min(G.feed.length, 6);
  }

  // ---------- storm ----------
  function nextCircle() {
    const s = MF.G.storm;
    s.phase++;
    const def = MF.STORM[Math.min(s.phase, MF.STORM.length - 1)];
    s.fromX = s.cx; s.fromY = s.cy; s.fromR = s.r;
    const room = Math.max(0, s.r - def.r);
    for (let i = 0; i < 30; i++) {
      const a = U.rand(Math.PI * 2), d = U.rand(room * 0.85);
      const x = U.clamp(s.cx + Math.cos(a) * d, 500, C.WORLD - 500), y = U.clamp(s.cy + Math.sin(a) * d, 500, C.WORLD - 500);
      s.nx = x; s.ny = y;
      if (MF.World.isLand(x, y)) break;
    }
    s.nr = def.r; s.dps = def.dps; s.timer = def.wait; s.shrinking = false;
  }

  function updateStorm(dt) {
    const s = MF.G.storm;
    if (s.phase < MF.STORM.length) updateCircle(s, dt);
    // damage (ticks once per second)
    s.tick = (s.tick || 0) + dt;
    if (s.tick >= 1) {
      s.tick -= 1;
      for (const f of MF.G.fighters) {
        if (f.alive && f.state !== 'bus' && f.state !== 'glide' && !inSafe(f.x, f.y, 0)) MF.F.hurt(f, s.dps, null, 'Storm');
      }
    }
  }

  function updateCircle(s, dt) {
    s.timer -= dt;
    const def = MF.STORM[s.phase];
    if (!s.shrinking && s.timer <= 0) {
      s.shrinking = true; s.timer = def.shrink;
      tellAll('banner', 'THE STORM IS SHRINKING!', '#c77dff');
    } else if (s.shrinking) {
      const k = 1 - Math.max(0, s.timer) / def.shrink;
      s.cx = U.lerp(s.fromX, s.nx, k); s.cy = U.lerp(s.fromY, s.ny, k); s.r = U.lerp(s.fromR, s.nr, k);
      if (s.timer <= 0) {
        if (s.phase < MF.STORM.length - 1) nextCircle();
        else { s.phase = MF.STORM.length; s.r = 0; }
      }
    }
  }

  function inSafe(x, y, pad = 0) {
    const s = MF.G.storm;
    return U.dist(x, y, s.cx, s.cy) <= s.r - pad;
  }
  function shouldRotate(f) {
    const s = MF.G.storm;
    const outsideNext = U.dist(f.x, f.y, s.nx, s.ny) > s.nr * 0.85;
    return outsideNext && (s.shrinking || s.timer < 25);
  }
  function safePoint(f) {
    const s = MF.G.storm;
    const r = Math.max(10, s.nr * 0.6);
    const a = U.rand(Math.PI * 2), d = U.rand(r);
    return { x: s.nx + Math.cos(a) * d, y: s.ny + Math.sin(a) * d };
  }

  // ---------- bus + glide ----------
  function updateBus(dt) {
    const b = MF.G.bus;
    if (b.done) return;
    b.t = Math.min(1, b.t + (C.BUS_SPEED * dt) / b.len);
    b.x = U.lerp(b.x0, b.x1, b.t); b.y = U.lerp(b.y0, b.y1, b.t);
    for (const f of MF.G.fighters) {
      if (f.state !== 'bus') continue;
      f.x = U.clamp(b.x, 20, C.WORLD - 20); f.y = U.clamp(b.y, 20, C.WORLD - 20);
      if (f.isBot) {
        const m = f.mate;
        if (m && !m.isBot) {
          // your teammate jumps right after you
          if (m.state !== 'bus') {
            if (f.brain.followJumpT == null) f.brain.followJumpT = MF.G.time + 0.35;
            if (MF.G.time >= f.brain.followJumpT) jump(f);
          }
        } else if (b.t >= f.brain.jumpAt) jump(f);
      }
    }
    if (b.t >= 1) {
      for (const f of MF.G.fighters) if (f.state === 'bus') jump(f);   // everyone out!
      b.done = true;
    }
  }

  function jump(f) {
    if (f.state !== 'bus') return;
    f.state = 'glide'; f.z = 1; f.glideT = 0;
    f.x = U.clamp(f.x, 60, C.WORLD - 60); f.y = U.clamp(f.y, 60, C.WORLD - 60);
    tell(f, 'onJump');
  }

  function updateGlide(f, dt, dir) {
    f.glideT += dt;
    f.z = Math.max(0, 1 - f.glideT / C.GLIDE_TIME);
    f.x = U.clamp(f.x + dir.x * C.GLIDE_SPEED * dt, 30, C.WORLD - 30);
    f.y = U.clamp(f.y + dir.y * C.GLIDE_SPEED * dt, 30, C.WORLD - 30);
    if (Math.hypot(dir.x, dir.y) > 0.1) f.aim = Math.atan2(dir.y, dir.x);
    if (f.z <= 0) { f.state = 'ground'; f.z = 0; MF.F.unstick(f); tell(f, 'onLand'); }
  }

  // ---------- eliminations ----------
  function kill(victim, killer, source) {
    if (!victim.alive) return;
    const G = MF.G;
    victim.alive = false; victim.state = 'dead';
    victim.use = null;
    victim.killedBy = killer && killer !== victim && killer.team !== victim.team ? killer : null;
    if (victim.killedBy) victim.killedBy.kills++;
    MF.F.dropAll(victim);
    MF.Render && MF.Render.burst(victim.x, victim.y, victim.color, 26, 260);
    const by = victim.killedBy ? victim.killedBy.name : (source === 'Storm' ? 'The Storm' : source === 'Bled out' ? 'bleeding out' : 'Fall');
    pushFeed({ text: victim.killedBy ? `${by} ⟶ ${victim.name}` : `${victim.name} was eliminated by ${by}`,
               weapon: source, ids: [victim.id, victim.killedBy && victim.killedBy.id], teams: [victim.team] });

    MF.Squad.onEliminated(victim);     // duo: drop reboot card, or wipe the knocked teammate

    tell(victim.killedBy, 'banner', `ELIMINATED ${victim.name.toUpperCase()}`, '#ffe23d');
    // duo: teammate is still in the game and can reboot you
    if (teamAlive(victim.team)) tell(victim, 'onPlayerWaiting', victim);
    if (!teamAlive(victim.team)) teamOut(victim.team);
    if (G.spectating && !G.spectating.alive) G.spectating = pickSpectate(victim.killedBy);

    const left = teamsAlive();
    if (left.length <= 1 && !G.winner) {
      G.winnerTeam = left.length ? left[0] : victim.team;
      const members = G.fighters.filter((f) => f.team === G.winnerTeam);
      members.forEach((f) => { f.placement = 1; });
      G.winner = members.find((f) => f.alive) || victim;
      tellAll('onWinner', G.winner, members);
    }
  }

  // A team is out when none of its members are alive (knocked counts as alive)
  function teamOut(team) {
    const G = MF.G;
    if (G.outTeams.has(team)) return;
    G.outTeams.add(team);
    const place = teamsAlive().length + 1;
    G.cards = G.cards.filter((c) => c.team !== team);
    for (const f of G.fighters) if (f.team === team) { f.placement = place; f.cards = []; }
    if (!G.winner) for (const f of G.fighters) if (f.team === team) tell(f, 'onPlayerDeath', f);
  }
  const teamAlive = (team) => MF.G.fighters.some((f) => f.team === team && f.alive);
  function teamsAlive() {
    const s = new Set();
    for (const f of MF.G.fighters) if (f.alive) s.add(f.team);
    return [...s];
  }
  const aliveCount = () => MF.G.fighters.reduce((n, f) => n + (f.alive ? 1 : 0), 0);

  // ---------- spectating ----------
  function pickSpectate(pref) {
    if (pref && pref.alive) return pref;
    const alive = MF.G.fighters.filter((f) => f.alive);
    return alive.length ? U.pick(alive) : null;
  }
  function spectate(pref) { MF.G.spectating = pickSpectate(pref); }
  function cycleSpectate(dir) {
    const alive = MF.G.fighters.filter((f) => f.alive && f !== MF.G.player);
    if (!alive.length) return;
    let i = alive.indexOf(MF.G.spectating);
    i = (i + dir + alive.length) % alive.length;
    MF.G.spectating = alive[i];
  }
  // Whose eyes is the camera looking through?
  function camTarget() {
    const G = MF.G;
    if (G.spectating) return G.spectating;
    return G.player;
  }

  // ---------- main update ----------
  function update(dt) {
    const G = MF.G;
    if (G.phase === 'menu') return;
    G.time += dt;
    updateBus(dt);
    if (G.bus.done || G.bus.t > 0.3) updateStorm(dt);

    // real players: this device's controls, or the last input a remote player sent
    for (const f of G.fighters) {
      if (f.isBot) continue;
      if (f === G.player) MF.Input.applyToPlayer(f, dt);
      else MF.Input.simulate(f, remoteCmd(f), dt);
    }

    for (const f of G.fighters) {
      if (!f.alive) continue;
      if (f.state === 'glide') {
        if (f.isBot) updateGlide(f, dt, MF.AI.glideDir(f));
        else updateGlide(f, dt, f === G.player ? MF.Input.moveVector() : cmdMove(f));
        continue;
      }
      if (f.isBot) MF.AI.update(f, dt);
      MF.F.update(f, dt);
    }
    MF.Build.update(dt);
    MF.Combat.updateBullets(dt);
    MF.Combat.updateThrowables(dt);
    MF.Items.updatePads(dt);
    MF.Squad.update(dt);
    if (G.noises.length > 40) G.noises = G.noises.filter((n) => G.time - n.t < 5);
  }

  // Last input from a remote player. If their phone goes quiet for a
  // second (bad signal, app in background) they stop instead of e.g.
  // firing forever.
  function remoteCmd(f) {
    return f.cmd && performance.now() - (f.cmdAt || 0) < 1000 ? f.cmd : IDLE_CMD;
  }
  // Steering input of a remote player (glider)
  function cmdMove(f) {
    const c = remoteCmd(f);
    const l = Math.hypot(c.mx, c.my);
    return l > 1 ? { x: c.mx / l, y: c.my / l } : { x: c.mx || 0, y: c.my || 0 };
  }

  return { start, clientStart, startInfo, teamCount, update, kill, inSafe, shouldRotate, safePoint, jump, aliveCount,
           teamsAlive, teamAlive, spectate, cycleSpectate, camTarget, newState, tell, tellAll, dmgFx, pushFeed,
           fighterById, addFighter, IDLE_CMD };
})();
