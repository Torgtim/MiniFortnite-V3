// ============================================================
// input.js — mobile first: left stick moves, right stick aims +
// shoots (tap = quick auto-aim shot). Taps place / edit builds.
// PC: WASD, mouse aim + click, keys for modes (see menu).
// ============================================================
MF.Input = (() => {
  const U = MF.U, C = MF.CFG;
  const STICK_R = 60, MOVE_DEAD = 10, AIM_FIRE = 26;

  const keys = {};
  const mouse = { x: 0, y: 0, down: false, used: false };
  const touches = new Map();     // pointerId -> touch info
  let moveStick = null, aimStick = null;
  let interactHeld = false, tapFireT = 0, pcRot = 0;
  let canvas;
  const KB = (action) => MF.Settings.keyOf(action);     // key bound to an action (Settings → key binds)

  function init(cv) {
    canvas = cv;
    cv.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', (e) => { const k = e.key.toLowerCase(); keys[k] = false; if (k === KB('interact')) interactHeld = false; });
    window.addEventListener('wheel', (e) => {
      const P = MF.G.player; if (!P || MF.G.phase === 'menu') return;
      const i = ((P.pickaxe ? 0 : P.active) + (e.deltaY > 0 ? 1 : 4)) % 5;
      act('slot', i);
    }, { passive: true });
  }

  // ---------- pointer ----------
  function onDown(e) {
    if (MF.G.phase === 'menu') return;
    e.preventDefault();
    if (e.pointerType === 'mouse') {
      document.body.classList.add('pc'); mouse.used = true;
      mouse.x = e.clientX; mouse.y = e.clientY;
      if (e.button !== 0) return;
      mouse.down = true;
      const w = MF.Render.screenToWorld(e.clientX, e.clientY);
      if (MF.G.mode === 'build') placeGhost();
      else if (MF.G.mode === 'edit') editAt(w.x, w.y);
      return;
    }
    document.body.classList.remove('pc');
    const left = e.clientX < window.innerWidth * 0.5;
    const t = { id: e.pointerId, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, t0: performance.now(), kind: null, left };
    if (!left && MF.G.mode === 'fight' && !aimStick && isPlaying()) { t.kind = 'aim'; aimStick = t; }
    touches.set(e.pointerId, t);
  }

  function onMove(e) {
    if (e.pointerType === 'mouse') { mouse.x = e.clientX; mouse.y = e.clientY; return; }
    const t = touches.get(e.pointerId);
    if (!t) return;
    t.x = e.clientX; t.y = e.clientY;
    if (!t.kind && t.left && Math.hypot(t.x - t.sx, t.y - t.sy) > MOVE_DEAD && !moveStick) { t.kind = 'move'; moveStick = t; }
  }

  function onUp(e) {
    if (e.pointerType === 'mouse') { mouse.down = false; return; }
    const t = touches.get(e.pointerId);
    if (!t) return;
    touches.delete(e.pointerId);
    const moved = Math.hypot(t.x - t.sx, t.y - t.sy), dur = performance.now() - t.t0;
    if (t === moveStick) moveStick = null;
    if (t === aimStick) {
      aimStick = null;
      if (moved < 14 && dur < 260) quickShot();
      return;
    }
    if (!t.kind && moved < 14 && dur < 400) tap(t.sx, t.sy);
  }

  const isPlaying = () => MF.G.phase !== 'menu' && MF.G.player && MF.G.player.alive && !MF.G.player.down && !MF.G.spectating;

  function tap(sx, sy) {
    if (!isPlaying()) return;
    const w = MF.Render.screenToWorld(sx, sy);
    if (MF.G.mode === 'build') buildTap(w.x, w.y);
    else if (MF.G.mode === 'edit') editAt(w.x, w.y);
  }

  // Tap on the right side in fight mode: snap to the closest enemy you can see and shoot
  function quickShot() {
    const P = MF.G.player;
    let best = null, bd = 700;
    for (const o of MF.G.fighters) {
      if (!MF.F.isEnemy(P, o) || !MF.F.isTargetable(o) || o.state === 'glide') continue;
      const d = U.dist(P.x, P.y, o.x, o.y) + (o.down ? 150 : 0);
      if (d < bd && !MF.Build.ray(P.x, P.y, o.x, o.y)) { bd = d; best = o; }
    }
    if (best) P.aim = Math.atan2(best.y - P.y, best.x - P.x);
    tapFireT = 0.12;
  }

  // ---------- keyboard ----------
  function onKey(e) {
    const k = e.key.toLowerCase();
    keys[k] = true;
    const acts = MF.Settings.actionsFor(k);
    const has = (a) => acts.includes(a);
    if (has('up') || has('down') || has('left') || has('right') || k.startsWith('arrow')) document.body.classList.add('pc');
    const G = MF.G, P = G.player;
    if (G.phase === 'menu' || !P) return;
    if (k === ' ') e.preventDefault();
    if (has('jump') && P.state === 'bus') act('jump');
    if (has('map')) MF.UI.toggleMap();
    if (!P.alive) return;
    if (has('interact')) interactHeld = true;
    if (P.down) return;
    for (let i = 1; i <= 5; i++) if (has('slot' + i)) { act('slot', i - 1); setMode('fight'); }
    if (has('pickaxe')) { act('pickaxe'); setMode('fight'); }
    if (has('build')) setMode(G.mode === 'build' ? 'fight' : 'build');
    if (has('edit')) setMode(G.mode === 'edit' ? 'fight' : 'edit');
    if (G.mode === 'build' && has('rotate')) rotate();
    else if (has('reload')) act('reload');
    if (has('wood')) setMat('wood');
    if (has('brick')) setMat('brick');
    if (has('metal')) setMat('metal');
  }

  // ---------- modes / building ----------
  function setMode(m) {
    MF.G.mode = m;
    if (m !== 'build') MF.G.ghost = null;
    pcRot = 0;
    MF.UI.refreshMode();
  }
  function setMat(m) { MF.G.player.buildMat = m; act('mat', m); MF.UI.refreshMode(); }

  function buildTap(wx, wy) {
    const e = MF.Build.edgeFromPoint(wx, wy);
    const g = MF.G.ghost;
    if (MF.Settings.get('buildMode') === 'insta') { MF.G.ghost = e; placeGhost(); return; }   // Instabuild: one tap
    if (g && g.k === e.k && g.cx === e.cx && g.cy === e.cy) { placeGhost(); return; }
    MF.G.ghost = e;
  }
  function rotate() {
    const g = MF.G.ghost;
    if (mouse.used && document.body.classList.contains('pc')) { pcRot = (pcRot + 1) % 4; return; }
    if (!g) return;
    MF.G.ghost = MF.Build.edgeOf(g.cell[0], g.cell[1], (g.side + 1) % 4);
  }

  // Why a ghost can't be placed (null = OK)
  function ghostProblem(g) {
    const P = MF.G.player;
    if (!g) return 'none';
    const c = MF.Build.edgeCenter(g);
    if (U.dist(P.x, P.y, c.x, c.y) > C.BUILD_RANGE) return 'TOO FAR';
    if (!MF.Build.canPlace(g)) return 'BLOCKED';
    if (!matFor(P)) return 'NO ' + MF.MATERIALS[P.buildMat].name.toUpperCase();
    return null;
  }
  // Material that will actually be used: the chosen one, or (auto material) another one you have enough of
  function matFor(P) {
    if (P.mats[P.buildMat] >= C.WALL_COST) return P.buildMat;
    if (!MF.Settings.get('autoMat')) return null;
    return MF.MAT_ORDER.find((m) => P.mats[m] >= C.WALL_COST) || null;
  }
  function placeGhost() {
    const P = MF.G.player, g = MF.G.ghost;
    if (!isPlaying() || P.state !== 'ground') return false;
    const why = ghostProblem(g);
    if (why) { if (why !== 'none') MF.UI.toast(why); return false; }
    const mat = matFor(P);
    if (mat !== P.buildMat) { setMat(mat); MF.UI.toast('SWITCHED TO ' + MF.MATERIALS[mat].name.toUpperCase()); }
    act('place', g.k, g.cx, g.cy, mat);           // the host builds it (and takes the materials)
    return true;
  }
  function editAt(wx, wy) {
    const P = MF.G.player;
    if (U.dist(P.x, P.y, wx, wy) > C.EDIT_RANGE) { MF.UI.toast('TOO FAR'); return; }
    const hit = MF.Build.nearestOwnSeg(wx, wy, P.id, 34);
    if (!hit) return;
    const solid = hit.w.segs.filter((x) => x.state === 'solid').length;
    if (hit.w.segs[hit.i].state === 'solid' && solid <= 1) { MF.UI.toast('KEEP ONE PIECE'); return; }
    act('edit', hit.w.key, hit.i);
  }

  // ---------- per frame ----------
  function moveVector() {
    let x = 0, y = 0;
    if (moveStick) {
      const dx = moveStick.x - moveStick.sx, dy = moveStick.y - moveStick.sy;
      const d = Math.hypot(dx, dy);
      const m = Math.min(1, d / STICK_R);
      if (d > 4) { x = dx / d * m; y = dy / d * m; }
    }
    if (keys[KB('up')] || keys.arrowup) y -= 1;
    if (keys[KB('down')] || keys.arrowdown) y += 1;
    if (keys[KB('left')] || keys.arrowleft) x -= 1;
    if (keys[KB('right')] || keys.arrowright) x += 1;
    const l = Math.hypot(x, y);
    if (l > 1) { x /= l; y /= l; }
    return { x, y };
  }

  // This device's controls → a command { mx, my, aim, fire, interact }.
  // The same command format comes from remote players over the network.
  function localCmd(P, pc) {
    const mv = moveVector();
    let aim = P.aim, fire = false;
    if (pc && mouse.used) {
      const w = MF.Render.screenToWorld(mouse.x, mouse.y);
      aim = Math.atan2(w.y - P.y, w.x - P.x);
      fire = mouse.down;
    }
    if (aimStick) {
      const dx = aimStick.x - aimStick.sx, dy = aimStick.y - aimStick.sy;
      const d = Math.hypot(dx, dy);
      if (d > 8) aim = Math.atan2(dy, dx);
      if (d > AIM_FIRE) fire = true;
    } else if (!pc && Math.hypot(mv.x, mv.y) > 0.2) {
      aim = Math.atan2(mv.y, mv.x);
    }
    if (tapFireT > 0) fire = true;
    return { mx: mv.x, my: mv.y, aim, fire: fire && MF.G.mode === 'fight', interact: interactHeld };
  }

  // Called every frame for the player on THIS device
  function applyToPlayer(P, dt) {
    if (!P || !P.alive || MF.G.phase === 'menu') return;
    tapFireT = Math.max(0, tapFireT - dt);
    const pc = document.body.classList.contains('pc');

    // PC build ghost follows the mouse
    if (pc && MF.G.mode === 'build' && P.state === 'ground') {
      const w = MF.Render.screenToWorld(mouse.x, mouse.y);
      const e = MF.Build.edgeFromPoint(w.x, w.y);
      MF.G.ghost = pcRot ? MF.Build.edgeOf(e.cell[0], e.cell[1], (e.side + pcRot) % 4) : e;
    }

    const cmd = localCmd(P, pc);
    P.cmd = cmd;
    if (MF.G.isClient) predict(P, cmd, dt);    // online client: move right away, the host does the rest
    else simulate(P, cmd, dt);
  }

  // Run one frame of a real player's command (host / offline).
  // Used for the player on this device AND for remote players.
  function simulate(P, cmd, dt) {
    if (!P || !P.alive || MF.G.phase === 'menu') return;
    if (P.state !== 'ground') { P.swapLoot = null; return; }

    // duo: holding interact next to a knocked teammate / at a Reboot Van
    const busy = MF.Squad.holdInteract(P, cmd.interact, dt);

    // move
    const ox = P.x, oy = P.y;
    if (cmd.pos && P !== MF.G.player) {
      // a remote player already moved on their phone: follow (walls still block)
      const dx = cmd.pos[0] - P.x, dy = cmd.pos[1] - P.y;
      if (!busy && Math.hypot(dx, dy) < 260) MF.F.move(P, dx, dy);
    } else {
      const sp = busy ? 0 : MF.F.speedOf(P);
      MF.F.move(P, cmd.mx * sp * dt, cmd.my * sp * dt);
    }
    P.vx = (P.x - ox) / dt; P.vy = (P.y - oy) / dt;

    // aim + act
    if (typeof cmd.aim === 'number' && isFinite(cmd.aim)) P.aim = cmd.aim;
    if (cmd.fire && !P.down && !busy) {
      const s = MF.F.activeSlot(P);
      if (P.pickaxe || !s) MF.Combat.swing(P);
      else if (s.type === 'weapon') MF.Combat.fire(P);
      else MF.Items.useActive(P);
    }

    // chests + loot
    MF.Items.holdOpen(P, cmd.interact && !busy, dt);
    P.swapLoot = MF.Items.autoPickup(P);
    MF.Items.update(P, dt);
  }

  // Online client: walk straight away on this phone (no lag feel) and
  // tell the host where we are. Shooting, loot etc. happen on the host.
  function predict(P, cmd, dt) {
    if (P.state !== 'ground') { cmd.pos = null; return; }
    const o = cmd.interact ? MF.Squad.option(P) : null;
    const busy = !!o && o.kind !== 'info';
    if (!busy) {
      const sp = MF.F.speedOf(P);
      MF.F.move(P, cmd.mx * sp * dt, cmd.my * sp * dt);
    }
    P.aim = cmd.aim;
    cmd.pos = [Math.round(P.x * 10) / 10, Math.round(P.y * 10) / 10];
  }

  // Send an action to whoever runs the game (this device, or the host)
  const act = (name, ...args) => MF.Net.act(name, ...args);

  function setInteract(v) { interactHeld = v; }
  const sticks = () => ({ move: moveStick, aim: aimStick, R: STICK_R });

  return { init, moveVector, applyToPlayer, simulate, act, setMode, setMat, rotate, placeGhost, ghostProblem, setInteract, sticks,
           releaseAll() { touches.clear(); moveStick = aimStick = null; mouse.down = false; interactHeld = false; } };
})();
