// ============================================================
// actions.js — one-off things a real player does (pick a slot,
// build a wall, edit, swap loot, jump from the bus…).
//
// Online, a client never changes the game itself: it sends the
// action to the host, and the host runs it here on that
// player's fighter. Every action is checked again on the host
// (range, materials, alive…) so a laggy tap can't break things.
// ============================================================
MF.Act = (() => {
  const U = MF.U, C = MF.CFG;
  const canAct = (f) => f && f.alive && !f.down;
  const slotOk = (i) => Number.isInteger(i) && i >= 0 && i < 5;

  const ACTIONS = {
    slot(f, i) { if (canAct(f) && slotOk(i)) MF.F.selectSlot(f, i); },
    pickaxe(f) { if (canAct(f)) MF.F.selectPickaxe(f); },
    reload(f) { if (canAct(f)) MF.Combat.startReload(f); },
    mat(f, m) { if (f && MF.MATERIALS[m]) f.buildMat = m; },
    jump(f) { if (f && f.alive && f.state === 'bus') MF.Match.jump(f); },

    swap(f, lootId) {
      if (!canAct(f) || f.state !== 'ground') return;
      const l = MF.G.loot.find((x) => x.id === lootId);
      if (l && U.dist(f.x, f.y, l.x, l.y) < 90) MF.Items.swap(f, l);
    },

    // Build a wall on edge (k, cx, cy) with material `mat`
    place(f, k, cx, cy, mat) {
      if (!canAct(f) || f.state !== 'ground' || !MF.MATERIALS[mat] || (k !== 'h' && k !== 'v')) return;
      const e = { k, cx: cx | 0, cy: cy | 0 };
      if (!MF.Build.canPlace(e) || f.mats[mat] < C.WALL_COST) return;
      const c = MF.Build.edgeCenter(e);
      if (U.dist(f.x, f.y, c.x, c.y) > C.BUILD_RANGE + 40) return;      // +40: allow for lag
      MF.Build.place(e, mat, f.id);
      f.mats[mat] -= C.WALL_COST;
    },

    // Edit segment i of the wall with this key (your own walls only)
    edit(f, key, i) {
      if (!canAct(f) || !Number.isInteger(i) || i < 0 || i > 2) return;
      const w = MF.G.walls.get(key);
      if (!w || w.owner !== f.id) return;
      const r = MF.Build.segRect(w, i);
      if (U.dist(f.x, f.y, r.x + r.w / 2, r.y + r.h / 2) > C.EDIT_RANGE + 40) return;
      MF.Build.toggleEdit(w, i);
    },
  };

  function run(f, name, args) {
    if (Object.prototype.hasOwnProperty.call(ACTIONS, name)) ACTIONS[name](f, ...(args || []));
  }

  return { run };
})();
