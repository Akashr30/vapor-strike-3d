# VAPOR STRIKE

Arcade 3D jet combat in the browser — a Sukhoi Su-57 against waves of bandits, a boss
bomber every 5th wave, carrier launch, terrain, cockpit view. Three.js, no other runtime
dependencies.

## Run it

- **Play:** double-click `index.html`. It is one self-contained file and works from `file://`.
- **Serve it** (needed for the team and the dashboard): `./serve.sh start` (this Mac only),
  `./serve.sh start --lan` (whole network), `./serve.sh open`, `./serve.sh stop`.
  Dashboard: `http://localhost:7777/dashboard` — host machine only.
- **Multiplayer** (2–3 pilots, same office network, last jet flying wins): the host runs
  `./serve.sh start --lan`; everyone opens the LAN address it prints and clicks
  **MULTIPLAYER** on the start screen. The button only appears on a served page that finds
  the arena server — never on the double-click file. Max players: `VAPOR_MP_MAX` (2–4, default 3).
  A shrinking zone closes in four stages (~3.5 min) so every match ends; for testing,
  `VAPOR_MP_ZONE_SCALE=0.25` time-compresses it (dev only, default 1).
- **Online, for anyone** (`cloud/`): live since 2026-12-25 at **https://vapor-strike.pages.dev** —
  the link to share. It also answers at https://vapor-strike.ad-bytes.workers.dev, but office
  networks tend to block `workers.dev`. Same page and same ROOMS behind both; the rooms
  live in the workers.dev Worker, so never delete that one. The same game on Cloudflare's free plan. The page is static
  hosting (never sleeps, unlimited); multiplayer is a room per code — one pilot creates a room
  and sends the invite link (`?room=CODE`). Publish with `npm run deploy` (Node 22.19+: `nvm use
  22`; the first time, `cd cloud && npx wrangler login`). **Never put `dashboard.py` on the
  internet or behind a tunnel:** it serves every file in this folder and takes anything arriving
  through a local proxy for the host machine, which opens the private dashboard to everyone.

## Git

This folder is its own PUBLIC repo: https://github.com/Akashr30/vapor-strike-3d (commits as Akashr30,
set repo-locally), and this file is in it: keep private and work details out. Commit messages are
one plain line, with no trailers. `dev.html` and `cloud/public/` are built, not committed;
`index.html` is committed, so rebuild before a commit.

## Change it

The source of truth is `src/`. **`index.html`, `dev.html` and `cloud/public/index.html` are
generated — never edit them by hand; the next build overwrites them.**

```
npm install        # once — installs esbuild, the only dev dependency
npm run build      # src/ → index.html (the double-click file) + dev.html + cloud/public/index.html
npm run check      # fails if a generated page is out of date with src/
npm test           # the public server's rules (cloud/room.test.mjs; no packages, < 1 s)
./serve.sh dev     # opens dev.html: the live src/ modules, no build needed while editing
```

`dev.html` only works over `http://` — browsers refuse to load module files from `file://`,
which is the whole reason `index.html` is bundled into one file.

## Layout

```
src/main.js               entry: imports every module in boot order, then the main loop
src/index.template.html   the page (CSS, HUD markup, importmap) the build wraps around the code
src/core/                 state (G), system registry, math, shared geometry, late.js
src/render/  src/world/   renderer, sky, lens flare · ocean, islands, terrain, carrier, shadow
src/world/nature.js       the NATURE switch (?nature=0) + shared maths: natHash/natNoise/natRng,
                          natQuiet (the Math.random guard), forestDensity (the biome rule)
src/world/rivers.js       nature: rivers along the whole gorge network to the sea, on the terrain's
                          own lattice (rvMesh = the per-vertex lattice record trees.js reads; the
                          GPU draws compacted copies of the wet cells, two sheets in turn, rebuilt
                          the frame after a snap); also fills the land mask ocean.js's surf + shallows read
src/world/trees.js        nature: forest stands, river-bank scrub/reeds, boulders — 9 instanced meshes
                          (far LITE versions cross-fade in), deterministic, bucketed round the camera,
                          every fade a function of distance in the shader (dither), so nothing pops
src/world/birds.js        nature: a few true-size gulls round the carrier on the START SCREEN only
                          (and through the stroke that leaves it, then a fade) — none in flight, none
                          on a crash relaunch; flown in the vertex shader on ship-local racetracks and
                          eights (a per-bird uniform table), hidden per gull where a park meets land
src/world/natureWarm.js   nature: one-frame shader warm-up at boot (imported LAST): a hidden stand-in
                          for every renderable + look-alikes for what is built on first use, so no
                          program or Metal pipeline is first compiled mid-flight
src/entities/su57/        the Su-57 model factory (also used for enemy jets)
src/player/  src/camera/  input, flight, J-turn · chase / cockpit / HUD camera
src/cockpit/              factory.js = interior art; pass.js = the second render pass
src/enemies/ src/combat/  enemies, waves, boss · lock-on, missiles, guns, flares, collisions
src/fx/ src/audio/ src/ui/ src/game/ src/net/   effects · sound · HUD, radar · flow · telemetry
src/mp/                   multiplayer client: net (socket, clock), remote (other jets, name
                          tags), lobby (screens), match (rules, spawn, death, spectating)
src/mp/zone.js            the shrinking zone (server-planned keyframes, wall mesh, HUD panel,
                          radar overlay, the burn); the plan itself is mp.py's zone_plan
cloud/                    the public server: room.js = all the rules of one room (plain JS, tested by
                          room.test.mjs), worker.js = the thin Cloudflare layer (page + /ws?room=CODE,
                          one Durable Object per room), door.js = who may open a socket (both
                          addresses), pages/ = the pages.dev address (its /ws passes sockets on to the
                          Worker's rooms), wrangler.jsonc = settings, public/ = the only folder
                          visitors can read
dashboard.py, serve.sh    local server, telemetry dashboard
mp.py                     the OFFICE arena server (WebSocket relay + referee), mounted by dashboard.py
tools/mp_bot.py           stand-in pilots for testing multiplayer without a second person
build.mjs                 the bundler step
```

## Rules that are easy to break

- **Boot order is load-bearing.** A module may only `import` from modules that load
  *earlier*, and the order is the import list in `src/main.js`. Importing from a later
  module makes it load first and reorders the whole startup (object creation, system
  registration, draw order). When earlier code needs a later module's name at run time,
  read it as `late.NAME` and have the defining module `provide()` it — see `src/core/late.js`.
  Anything that must be *callable during startup* has to live in an earlier module.
- **New module?** Add it to `src/main.js`'s import list at the position it should load.
- **Per-frame work** goes through `registerSystem(name, order, update)` using the order
  slots in `src/main.js`; never edit `animate()` to add a system.
- **Lockable things** (enemy jets, boss hardpoints) implement the one Targetable interface —
  that is why lock-on, radar and missiles need no special cases.
- The title is **"VAPOR STRIKE"**. No film titles, film characters or studio names may appear
  anywhere (trademark).
- **Session best score is a plain variable — never `localStorage`/`sessionStorage`.**
- **Core three only**, pinned `three@0.160.0` via the importmap. No `three/addons/*`.
  All textures are procedural `CanvasTexture`; no external assets.
- New features must be **opt-in**, with the default path left exactly as it was.
- **Multiplayer must stay out of single-player's way.** Everything in `src/mp/` waits behind
  `MP.on` (lobby open) or `G.mode === 'mp'` (match on), and the only hooks in other files
  test `G.mode` first: `gameOver` → `late.mpOnDeath`, `fireMissile` → `late.mpFireMissile`,
  `togglePause` (no pausing a shared world), island recycling (frozen: islands are solid, so
  every player must have the same ones, placed from the match seed — spread over the
  countdown's first frames as one seeded stream, so it is the same world however frames fall), and the end of
  `drawRadar` → `late.mpRadarOverlay` (undefined unless a match is on). Re-check with the
  replay comparison below after touching any of them.
- **The NATURE layer** (snow, strata, finer mountains and islands, rivers, forests, start-screen gulls) is
  **on by default**; `?nature=0` is the classic look — exactly the old pixels and the old
  state (the replay's `exact` mode checks it). Rules for every nature module:
  - **Visual only.** Nothing solid, lockable or on radar; never feed `groundHeightAt`,
    `terrainElev`, `terrainHeightAt`, `islandHeightAt`, collisions or any `G` gameplay state.
    With nature on only the LOOK changes (the replay's `state` mode checks it).
  - **Never call `Math.random()`**, and never change how or when existing code calls it — use
    `natHash` / `natNoise` / `natRng`. three r160 draws Math.random 4× for the uuid of every
    Object3D / Material / BufferGeometry / Texture, so **build THREE objects only at boot and
    only inside `natQuiet(fn, seed)`** (nature.js); nothing THREE is created after boot.
  - Gate on `NATURE`; when it is off create, add and change nothing.
  - **Stand on the RENDERED ground**, never the height field: `terRenderedY(x, z)` (terrain.js:
    the drawn ring, stitch, rim fade and the per-quad diagonal `terSplitBC`) and
    `islRenderedY(n, x, z)` (world.js: the island's real vertex buffer). Anything laid on
    the terrain lattice (rivers.js) splits its quads with `terSplitBC` and reads its bed
    from `terPosA`. The mesh layout (cells, spokes, rings) is free to change because of this.
    `terPosA` is the CPU copy of the rings AS DRAWN: with nature on the GPU has two copies
    (terrain.js TERRAIN STAGING — the next re-snap's rings are built and uploaded ahead,
    a piece a frame, and swapped in), so never read the terrain mesh's own attributes.
    (With nature on an island also draws a visual beach APRON past its rim — islandHeightAt()
    still says open sea there — so islRenderedY() can be >0 where the field is 0.)
  - **Uploads:** send only what changed (update ranges), and keep a frame's uploads small —
    on the Metal GPU a few hundred KB in one frame stalls it for tens of ms. A new material
    or a new kind of hidden/lazily-built object must be covered by `natureWarm.js` (its
    proxies pick up everything in the scene at boot; add a LOOKS entry for anything built
    later), or its first draw freezes the game for 200–450 ms.
  - **One slope for the biome rule:** `forestDensity` always gets `terSlopeAt(x, z)` on the
    mainland and `islSlopeAt(n, x, z)` on an island — the ground painter and the tree planter
    both, so stands stand on forest floor.
- **One game, two servers.** mp.py (office: one arena) and cloud/room.js (public: rooms) speak the
  same messages; a rule changed in one belongs in the other (known gap: room.js calls it a draw when
  the last two go down within 0.7 s, mp.py still crowns the faster connection). What only the public copy does hangs
  on ONE flag, `PUBLIC` (core/boot.js), set by a `<meta>` that build.mjs puts in
  `cloud/public/index.html` alone: rooms, no telemetry, no `?mpbot`/`?mpprobe`, the phone notice.
  - **Its host counts messages, not bytes** (100,000 a day free, possibly 20× that): a client packs
    two snapshots + its gun hits into one `st` ten times a second and pings every 8 s. Think twice
    before adding a message, or a file the page asks for that does not exist (each miss counts).
  - **Trust nothing a client sends** there: size, rate, ranges, speed, trigger + range + rate of
    fire are checked, gun damage is computed by the server, and it keeps its own hull count. The
    limits in room.js mirror constants in combat/ and remote.js — change them together.
- **Other jets are replayed, not simulated** (mp/remote.js): each has its own `delay` behind real
  time that follows how late its snapshots arrive, and coasts from the NEWEST snapshot when starved.
- **Who decides damage** (so two screens never disagree): guns — the shooter reports a hit,
  the target applies it; missiles — the target's own game flies the real one (the shooter's
  is a harmless display copy), so flares and the J-turn work as in single-player; death —
  the victim reports it and the server picks the winner; the zone — the server plans it once
  at match start (seeded keyframes), every client evaluates the same plan at `serverNow()`,
  and each victim burns its own hull. Protocol: the docstring in `mp.py`.

## Verifying a change

Headless Chrome can render WebGL with software rendering:
`--headless=new --use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader`.
It writes its output and then often fails to exit, so stop it once the output is written.
Errors land in the page's `#__errlog` element. Dev flags stage scenes for screenshots:
`?dev=1&autostart=1&wave=N&spawn=N&lock=2&view=cockpit|hud&tod=1&threat=1&stick=r,p&boost=1&jt=0.5`.
The one wall-clock read in the game is the cockpit tactical display's blink (`performance.now()`).
Pin it when comparing pixels between runs.
Terrain/nature scenes: `&ter=canyon|ridge|coast` (put the jet there), `&isl=700` (an island
ahead), `&nature=0` (classic look). With `?dev=1`, `window.__TREES`, `__RV` (rivers) and
`__BIRDS` (the gulls: `at(i, t)` = the shader's path, `seek(t)` stages a moment, `keep()` the land mask), `__LAND` (the land shader's cloud-shadow / snow uniforms; `shore(n)` = island n's
per-spoke beach / rock-coast weights) and `__SHORE` (the sea's land mask) expose the nature
state (`__WARM`: the warm-up stand-ins; `__DEV.terStage`: re-snaps that found the staged
terrain twin ready / partly sent / missed), and `__DEV` carries `terRenderedY`, `islRenderedY`,
`terSplitBC`, `terSlopeAt`, `islSlopeAt`, `forestDensity` for ground-contact probes.

**Single-player regression check:** a replay harness (scratch, not in the repo) seeds
`Math.random`, freezes the frame loop and steps every system at a fixed dt through scripted
sorties, recording game state + a canvas fingerprint; the old file and the new build must
match exactly. The multiplayer work was verified this way (7 sorties, identical).

**Trying the public version locally:** `cd cloud && npx wrangler dev` runs the real thing on this
Mac (`--var ZONE_SCALE:0.1` for quick matches); on localhost its page still honours `?mpbot=1`.
The second address: `cd cloud/pages && npx wrangler pages dev --do ROOMS=MatchRoom@vapor-strike`
beside it (the local tool ignores that binding in the settings file; the real upload does not).

**Multiplayer testing without people:** `python3 tools/mp_bot.py --name DUMMY` joins and
flies a circle around the current zone centre and burns outside it like a pilot, so a
bots-only match ends when the zone closes (`--attack --target NAME` makes it report hits
and missiles at you, `--rejoin` keeps it playing round after round, `--room CODE [--host … --secure]` joins the public server). Test flags for a headless game client:
`?mp=1&name=ACE` (open the lobby and join), `&mpready=1` (ready up), `&mpbot=1` (autopilot:
chase and shoot the nearest pilot), `&mpprobe=1` (post state to `/api/mp?probe` every second; its `zone` field is the circle the
client drew, and the server stores its own answer for the same instant beside it).

The original single-file version is kept at `.backup/index.single-file.html` (gitignored).
