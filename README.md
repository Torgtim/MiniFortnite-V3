# Mini-Fortnite V3
Made by Claude for å test and a short AI contest

A mobile-first 2D battle royale made by **Spakkraft**. The game is built around Fortnite's core loop: drop from the battle bus, loot, build, edit, and outlast 24 smart bots before the storm closes in.

**Play:** https://torgtim.github.io/MiniFortnite-V3/

## Online (new)
The home screen is now built around playing with friends, phone to phone:
- **▶ START SERVER** turns your phone into the server. You get a **5-letter code**.
- **⇢ JOIN SERVER** lets friends type the code and join your lobby (up to 8 players).
- **■ STOP SERVER** closes the server. Players still in a match are taken over by bots. Players who joined see **LEAVE SERVER**.
- **SOLO / DUO: RANDOM / DUO: BOT** — DUO: RANDOM pairs real players at random; DUO: BOT gives every player a bot teammate.
- **BOTS: ON / OFF** — ON fills the match with bots (25 players / 13 duos). OFF = only real players.
- The host taps **START MATCH**. Playing alone? START SERVER → START MATCH with BOTS ON.

How it works: GitHub Pages can only host files, so the host's phone runs the real game (bots, bullets, storm) and sends
snapshots ~15×/s over WebRTC ([PeerJS](https://peerjs.com)). The free PeerJS cloud is only used to find each other.
Everyone builds the same island from a shared seed, and your own walking is predicted on your phone so it doesn't feel laggy.

Good to know:
- The host must keep the game open with the screen on, or the server stops.
- Some mobile networks block direct phone-to-phone links. If joining fails, try the same Wi-Fi.

## Features
- **SOLO or DUO.** Solo is 25 players. Duo is you plus a bot teammate against 12 bot duos.
  - **Knocked.** If you hit 0 HP while your teammate is still standing, you go down instead of dying. You crawl and bleed out unless your teammate **holds to revive** you.
  - **Reboot.** When you're eliminated you drop a **reboot card**. Your teammate picks it up and holds it at a **Reboot Van** (blue on the map) to bring you back with a pistol and some wood. The vans shut off after the 4th storm circle.
  - When the last standing member of a team goes down, the whole team is out.
  - Bot duos drop together, help each other in fights, revive each other and bring each other's cards to the vans. Your teammate follows you.
- **Battle Bus.** It flies across the island. Jump when you want, then glide to where you want to land.
- **Three modes in the corner bar.**
  - **FIGHT:** shoot your gun, or use the pickaxe (20 damage up close; it also harvests materials from trees, rocks, cars and *other players' builds*).
  - **BUILD:** tap a spot to show a wall preview, then tap it again (or press ✓) to build it. ↻ rotates the preview 90°. You choose between Wood, Brick and Metal.
  - **EDIT:** your walls show 2 lines that split them into 3 parts. Tap a part to remove it, and tap it again to put it back.
- **Six guns:** Assault Rifle, Pump Shotgun, SMG, Sniper, Pistol and Rocket Launcher, in 5 rarities.
- **Three mobility items:** Launch Pad, Grappler and Shockwave.
- **Six other items:** Bandages, Medkit, Mini Shield, Shield Potion, Grenade and Port-a-Fort.
- **Chests:** hold the button to open them.
- **Bot AI.** Bots have personalities (aggressive, cautious, builder). They loot, rotate with the storm and hunt you *and each other*. In a fight they pick the right gun for the range, strafe, wall up when they get shot, box up to heal, edit-peek out of their own walls and pickaxe through walls that block them.
- **Storm.** It moves through 6 circles, and the damage goes up each time.
- **Minimap.** Tap it to make it bigger.
- **⚙ Settings** (saved in your browser):
  - **Build mode:** Classic (tap to preview, tap again to build) or Instabuild (it builds the moment you tap).
  - **Minimap** on/off.
  - **Auto select material:** if you're out of the material you picked, it builds with one you have.
  - **Lifetime stats:** Victory Royales (solo/duo), eliminations, matches and top 5s.
  - **Key binds (PC only):** change any key, with a reset button.
- **Spectating.** When you die you can choose PLAY AGAIN or SPECTATE (you'll be watching a bot 🤣).

## Controls
| | Mobile | PC |
|---|---|---|
| Move | Left stick | WASD |
| Aim + shoot | Drag on the right side (tap for a quick auto-aim shot) | Mouse |
| Slots | Tap the hotbar (tap the active slot again to reload) | 1–5, mouse wheel, R to reload |
| Pickaxe | ⛏ button | F |
| Build / Edit | Mode bar | Q / G |
| Rotate / material | Build bar | R / Z X C |
| Open chest | Hold the button | Hold E |
| Jump from bus | JUMP! | Space |
| Map | Tap the minimap | M |
| Revive / reboot (duo) | Hold the blue button | Hold E |

## Code layout
Plain JavaScript with no build step. Every file adds one module to the shared `MF` namespace.

| File | What it does |
|---|---|
| `js/config.js` | All balancing numbers: weapons, items, materials, storm and loot tables |
| `js/util.js` | Math, noise and geometry helpers |
| `js/build.js` | Grid walls with 3 segments each; place, edit, damage and collision |
| `js/world.js` | Island generation, POIs, houses, props, chests and loot |
| `js/fighter.js` | Movement, inventory and damage, shared by the player and the bots |
| `js/combat.js` | Guns, bullets, explosions, pickaxe and throwables |
| `js/items.js` | Heals, shields, mobility items, launch pads, chests and pickups |
| `js/settings.js` | Settings screen, lifetime stats and key binds (localStorage) |
| `js/ai.js` | Bot brains (including duo: revive, reboot, regroup) |
| `js/squad.js` | Duo mode: teams, knocked, revive, reboot cards and Reboot Vans |
| `js/match.js` | Battle bus, gliding, storm, eliminations, victory and spectating |
| `js/actions.js` | One-off player actions (slot, build, edit, swap, jump), checked again on the host |
| `js/input.js` | Touch sticks, taps, keyboard and mouse → a command the host runs for every real player |
| `js/net.js` | Online: Start/Join/Stop server, lobby, host snapshots, client prediction + smoothing |
| `js/render.js` | Everything drawn on the canvas |
| `js/ui.js` | HUD, minimap, menus and the death/spectate screens |
| `js/main.js` | Boot and the game loop |

Console debug helpers: `MF.debug.skip(30)` fast-forwards 30 seconds, and `MF.debug.alive()` lists the fighters that are still alive.
