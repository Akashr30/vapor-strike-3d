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
                          natQuiet (the Math.random guard), forestDensity (the biome rule), forestGlade (the
                          clearings in it: planter and painter both, or far canopy is drawn on bare ground)
src/world/haze.js         nature: skyAt(direction), the sky dome's colour as one GLSL function, and distance haze
                          made of it: far things fade into the sky BEHIND them, not into one flat colour
src/world/landArt.js      nature: the land's three tiling sheets (stone, soil, canopy), painted by the GPU at
                          boot, and natBake() = draw into a texture now and again after a lost context
src/world/land.js         nature: what all land looks like: natGround() paints a vertex (soil, rock, sand,
                          snow, forest), landMaterial() turns that into a surface per pixel, SUN_GLSL =
                          what blocks the sun (hills, clouds, trees), shared with the trees
src/world/shore.js        nature: a height map of the DRAWN land, seen from above, which waves.js reads: where the
                          water ends, clear shallows, surf, calm water at the beach, the land mirrored in it
src/world/seaArt.js       nature: the two tiling wave sheets (wind sea, chop), worked out by the GPU at boot
src/world/waves.js        nature: the sea: five layers of those sheets on the game's own swell, the sky, the
                          sun, the land and the ship mirrored in it, foam, surf, the ship's wash and wake.
                          ocean.js keeps the classic sea, seaHeight() and what both share (seaShore)
src/world/cloudArt.js     nature: five clouds grown from balls at boot, lit, and photographed from 10 sides x 4
                          heights into one sheet (sunlight, skylight, depth, thickness); the lit blocks are kept
src/world/cloudNear.js    nature: the clouds you can fly into: a near one is no card but its lit block, and every ray
                          of the eye marches through it, at half the screen's fineness
src/world/clouds.js       nature: which clouds stand where (they belong to places, hashed), one card each that
                          blends the four nearest photographs (the near ones go to cloudNear.js), and the
                          shadows they lay on land and sea
src/world/rivers.js       nature: rivers along the whole gorge network to the sea, on the terrain's
                          own lattice (rvMesh = the per-vertex lattice record trees.js reads; the
                          GPU draws compacted copies of the wet cells, two sheets in turn, rebuilt
                          the frame after a snap)
src/world/shipArt.js      nature: the carrier's shape (one vertex list, built from code) and its deck paint
src/world/ship.js         nature: what she is made of, exact shadows on the deck, and telling the sea where she
                          lies. carrier.js still owns her place, what is solid, and the catapult
src/world/treeArt.js      nature: the tree models (leaf cards on a real skeleton) and the far trees: every
                          model photographed from 8 sides x 4 heights into an atlas at boot
src/world/trees.js        nature: where forests, scrub, reeds and boulders stand, and drawing them. Every
                          tree has a far card in ONE mesh; those within ~210 units are in their model's
                          mesh too. Deterministic, bucketed round the camera, every fade a function of
                          distance in the shader, so nothing pops
src/world/treeShadows.js  nature: the shadows trees cast on land and on each other: one small depth map,
                          two boxes, redrawn only when the view, the trees or the sun have moved
src/world/birds.js        nature: a few true-size gulls round the carrier on the START SCREEN only
                          (and through the stroke that leaves it, then a fade) — none in flight, none
                          on a crash relaunch; flown in the vertex shader on ship-local racetracks and
                          eights (a per-bird uniform table), hidden per gull where a park meets land
src/world/natureWarm.js   nature: one-frame shader warm-up at boot (imported LAST): a hidden stand-in
                          for every renderable + look-alikes for what is built on first use, so no
                          program or Metal pipeline is first compiled mid-flight; all programs are
                          handed to the driver at once first (renderer.compile), side by side
src/entities/su57/        the Su-57 model factory (also used for enemy jets)
src/player/  src/camera/  input, flight, J-turn · chase / cockpit / HUD camera
src/cockpit/              factory.js = interior art; pass.js = the second render pass
src/enemies/ src/combat/  enemies, waves, boss · lock-on, missiles, guns, flares, collisions
src/fx/ src/audio/ src/ui/ src/game/ src/net/   effects · sound · HUD, radar · flow · telemetry
src/fx/soot.js            nature: fire, smoke, white water, dirt and scraps: one kind of puff that lives through all of it
                          (flame, soot, worn away), lit like the clouds, sorted far to near, two draws (behind
                          the clouds, before them), and hidden by a near cloud pixel by pixel. The table SOOT holds every kind
src/fx/crash.js           nature: what being hit does to a jet: smoke when hurt; a fireball and a burning, tumbling
                          wreck when killed (the bandit's own airframe cut into four pieces at boot); a splash
                          or a fire where it falls. The bomber's parts and rivals in multiplayer too
src/fx/burner.js          nature: the engines, every jet's: a nozzle that is really deep (one flat lid; each pixel follows the
                          eye's ray in) and the flame, a volume: short on dry thrust, long with bright diamonds on the burner
src/fx/wake.js            nature: a jet low over the sea: two walls of spray in a V behind it, white churned water between
                          them, and the cone of fog round the player's jet as it breaks Mach 1 down there
src/mp/                   multiplayer client: net (socket, clock), remote (other jets, name
                          tags), lobby (screens), match (rules, spawn, death, spectating)
src/mp/zone.js            the shrinking zone (server-planned keyframes, wall mesh, HUD panel,
                          radar overlay, the burn); the plan itself is mp.py's zone_plan
cloud/                    the public server: room.js = all the rules of one room (plain JS, tested by
                          room.test.mjs), worker.js = the thin Cloudflare layer (page + /ws?room=CODE,
                          one Durable Object per room), door.js = who may open a socket (both
                          addresses), pages/ = the pages.dev address (its /ws passes sockets on to the
                          Worker's rooms), wrangler.jsonc = settings, preview.jpg = the picture a chat
                          or a post shows with the link (a frame of the game with the title on it;
                          build.mjs copies it), public/ = the only folder visitors can read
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
- **The take-off plays to its end** (carrier.js): no click and no flying key may cut it short, only ENTER does.
  Its state is `'launch'`, which most systems treat as live, so whatever the pilot sets off (guns, missiles,
  flares) must test `G.state === 'playing'`, or it goes off on the deck.
- **Rounds 1 and 2 are easy on purpose** (enemies.js, `EASY`: one number per round, 1 = keeps its distance and takes
  turns, 0 = all out, from round 8). It is about how the bandits FLY; guns, missiles, speed and numbers grow on their
  own. Tune the list, not the rules: at 0 they are exactly the old ones, random draws included.
- **The speed on the dial is a picture of speed, not the speed** (`hudKmh`, hud.js): the jet flies 90 to 165 units a
  second, the dial says 800 km/h to Mach 1.5, and never under 700 in the air. HUD, cockpit and telemetry all ask
  that one function. Nothing may fly by it; the cone in wake.js waits for its Mach 1 (`MACH1`).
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
- **The NATURE layer** (sea, clouds, the carrier's look, rock, snow, beaches, rivers, forests and their shadows, fire, smoke and crashes,
  engine flames, spray behind a low jet, start-screen gulls) is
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
    (With nature on the drawn coast differs from the fields on purpose: an island has a
    foreshore past its rim where islandHeightAt() still says open sea, and the mainland
    slopes through the waterline (terDrawnElev) where terrainElev has a step.)
  - **The shore** (terrain.js "THE FORESHORE", shore.js, waves.js) glitches as soon as one of these slips:
    - One formula in two places: `terDrawnElev()` (the mesh, the river, the islands) and
      `terShoreGLSL()` (the sea's height map, per texel). Change both, then compare them
      (`__DEV.terDrawnElev` against `__SHORE.at(x, z)[2]`: 0.2 apart on average is normal).
    - The bed only ever falls (`TER_BEACH`): any bump in it is a sandbar with its own ring of foam.
    - The waterline is a curve in that map, not where two meshes cut each other. So near land the
      water is drawn a little in front of its true depth (`seaLift`, `seaPull`: the sea, `ride()` and
      the river alike), and its own alpha ends it.
    - The swell dies away with depth (`seaCalm`), or its troughs lay the sea bed bare.
    - A river cuts down through the beach (`terCut`), and rivers.js fills the cut.
    - An island that touches the mainland is fitted to it and painted like it there (`islMain`), so the
      first islands are built after the terrain: `islBuildAll()`, called by shore.js.
  - **The sea is see-through near land** with nature on: `transparent`, renderOrder -5, blended
    over the real sand by depth. Anything flat that lies on it (wake, jet shadow) must go
    through `seaShore.ride(material, lift, land)` or waves cut holes in it. The bed deeper than
    12.5 units is never painted (land.js): keep the water opaque from 11 units down.
    Round the carrier the swell is lower (`seaSwell`), in waves.js and in `ride` alike.
  - **Open water must stay lighter than a jet's shaded side** (`opD` / `opL` in world.js): that side is about 5 to 10
    of 100 on screen, the water 17 to 25. It was as dark as the jets once, worst at dusk, and bandits vanished in it.
    Shallows, wash and crests are shares of `opL` (else the shallows turn darker than the open sea at dusk).
  - **The classic sea, clouds and ship are still built** with nature on, then not drawn (their
    `Math.random` draws and state must stay the same): `cldMat.visible = false`, `cvMats.*.visible
    = false`. `cldDraw()` still moves and recycles the classic clouds; what is drawn (and what
    the sun's flare asks for) is `cldSky`, filled by clouds.js.
  - **A near cloud is the block its card has photographs of** (cloudNear.js), so the change-over (`CN_IN` … `CN_OUT`,
    740 to 880 units) does not show. Change density, small billows or colouring (`CLOUD_COL`) in both, or it will.
    - Nothing in it may turn with the camera: a card that turned to the eye is what made clouds swim about you
      as you flew in. Everything is pinned to the cloud (`oPlace`).
    - Where two clouds overlap, their light may mix, their places never (`own`): it shows as thin lines.
    - Of two that run into each other the order is `egg()`'s key, not the distance to their middles.
    - What else is in the sky has to ask it: smoke (`uMist`), the sun's flare (`cldSky.veil`).
    - clouds.js hands the near ones out after every camera system (`cloudDeal`, 91.1): a frame-old camera shakes them.
  - **Anything that fades with distance needs `HAZE_U`** among its uniforms: three's fog is replaced by
    `skyAt()`. A material with its own `onBeforeCompile` or a ShaderMaterial must add it itself, or
    it fades to black. `skyAt()` is already a colour on screen: mix it in after the tone map.
  - **Crashes are only a look** (fx/crash.js). The game's own wreck (enemies.js `stepWreck`) still lives out its
    3.4 s, unseen, and effects.js still counts out every classic puff (`_mute`: they are just not born): their
    `Math.random` draws belong to the game. The modules before it reach it as `late.burst`, `burnTrail`, `jetHit`,
    `crashJet`, `crashClear`, which are undefined with nature off. `o.burn` on a smoke-trail emitter means
    "on fire", not "a rocket". Never call `su57Materials('enemy', …)` at boot: the first bandit must fill that
    cache itself, or the random stream shifts.
  - **Smoke is dark GREY, never black** (black was tried, and turned down). Measure it on a picture: by day the
    middle of fresh smoke is about 70 of 255; at 40 it still looked black. As it spreads it widens, lightens
    and goes see-through (do not let `wear` shrink it: a trail breaks into beads), and it goes to wisps before
    the lens (`uNear`). Mind the budget, 1500 puffs: from 80% full on, every other one is left out.
    A puff's card is wider than the puff (1.15): cut off at the circle, its billows made a trail look like a stack of coins.
  - **"Nothing here" can look like a height.** `islRenderedY` says -1 where the island is not, `cvHeightAt` says 0 beside
    the ship, and a trough of the swell is lower than both: half of all wrecks once burned on open water because of it.
    Ask `landY()` and `waterY()` (crash.js): the ground as drawn, and the sea as drawn (it lies down toward a beach).
  - **White water takes its sunlight from `wetSun()`** (soot.js), or in the evening a splash is as orange as a fire.
  - **The burner's heat and its brightness are two numbers** (burner.js, `t0` and `glow`): one dial for both turns the
    engine pink. The jets' old exhaust discs are still there, black, behind the lid (materials.js, `glow`).
  - **The ship's shape keeps to carrier.js's measures** (deck height, the island's solid box). Do not raise
    a blast deflector behind the jet: it would stand between the launch camera and the jet.
  - **The blue rim light is the jets' own** (it separates their facets). On bare stone land.js turns
    it down (`sunLitLoop`'s second argument), or low sun paints flat rock with blue stripes.
  - **Sunlight is a factor on the key light only** (`sunLitLoop`), never on a colour, and land
    and trees use the same one, so a wood darkens together with its ground. In natGround's
    output snow and sand share a channel (sand is negative).
  - **A baked texture is redrawn after a lost graphics context**: create it with `natBake()`.
    Give a scene that only bakes `matrixWorldAutoUpdate = false` when it sets matrices by hand.
  - **What a frame costs:** the land's shader is the biggest part, then the near trees. Near trees are
    drawn before the ground (renderOrder -0.5), so what they hide is never painted; clouds shade the
    land per vertex; snow and rock bedding are worked out only where they can show. A cloud round the
    eye costs about 2 ms (M1 Pro): the march strides through clear air (`vol().w`). Compare two
    builds side by side, a few frames each in turn: one after the other, a busy machine decides.
  - **A first visit compiles every shader**, and that is most of its loading time. Do not call one
    long GLSL function several times in a shader (the land sheets did, five times: 1.5 s; now it is
    a height map, then a second small pass). Hand the programs of a bake to the driver together
    (`natCompile()`), before the first is used: it builds them side by side. Measure with a constant changed in each shader:
    drivers cache compiled programs, so a second run on the same machine tells nothing.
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
On a Mac use `--use-angle=metal --ignore-gpu-blocklist` instead: the real GPU, and far faster (the
nature layer takes over a minute to start in software).
Errors land in the page's `#__errlog` element. Dev flags stage scenes for screenshots:
`?dev=1&autostart=1&wave=N&spawn=N&lock=2&view=cockpit|hud&tod=1&threat=1&stick=r,p&boost=1&jt=0.5`.
The one wall-clock read in the game is the cockpit tactical display's blink (`performance.now()`).
Pin it when comparing pixels between runs.
Terrain/nature scenes: `&ter=canyon|ridge|coast` (put the jet there), `&isl=700` (an island
ahead), `&nature=0` (classic look). With `?dev=1`, `window.__TREES`, `__RV` (rivers) and
`__BIRDS` (the gulls: `at(i, t)` = the shader's path, `seek(t)` stages a moment, `keep()` the land mask), `__LAND` (the land shader's sun / snow uniforms; `shore(n)` = island n's
per-spoke beach / rock-coast weights), `__SHORE` (`at(x, z)` = the sea's height map read back: height, land 0..1, height between -14 and 8),
`__TREEART` (the tree textures and models), `__SHADE` (the shadow boxes), `__SEA`, `__CLOUDS`, `__CLOUDNEAR` and
`__SHIP` (their uniforms and meshes), `__SMOKE` (`n()` = puffs alive), `__CRASH` (`wreck()`, `sites`, `launch`, `impact`, `burst`), `__BURNER` and
`__WAKE` (their uniforms and meshes) expose the nature state (`__WARM`: the warm-up stand-ins; `__DEV.terStage`: re-snaps that found the staged
terrain twin ready / partly sent / missed), and `__DEV` carries `terRenderedY`, `islRenderedY`,
`terSplitBC`, `terSlopeAt`, `islSlopeAt`, `forestDensity`, `terDrawnElev` for ground-contact probes.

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
