// VAPOR STRIKE — src/main.js

import './core/late.js';
import './core/boot.js';
import './core/math.js';
import './core/geometry.js';
import './world/nature.js';
import './render/renderer.js';
import './render/sky.js';
import './world/air.js';
import './world/haze.js';
import './world/ocean.js';
import './world/groundShadow.js';
import './entities/su57/shared.js';
import './entities/su57/liveries.js';
import './entities/su57/geometry.js';
import './entities/su57/stations.js';
import './entities/su57/materials.js';
import './entities/su57/factory.js';
import './player/player.js';
import './player/input.js';
import './player/flight.js';
import './player/jturn.js';
import './camera/camera.js';
import './cockpit/factory.js';
import './cockpit/pass.js';
import './render/lensFlare.js';
import './world/landArt.js';
import './world/land.js';
import './entities/su57/airframe.js';
import './entities/su57/skin.js';
import './world/world.js';
import './world/terrain.js';
import './world/shore.js';
import './world/seaArt.js';
import './world/waves.js';
import './world/cloudArt.js';
import './world/cloudNear.js';
import './world/clouds.js';
import './world/rivers.js';
import './world/carrier.js';
import './world/shipArt.js';
import './world/ship.js';
import './world/treeArt.js';
import './world/trees.js';
import './world/treeShadows.js';
import './world/meadow.js';
import './world/birds.js';
import './enemies/enemies.js';
import './enemies/waves.js';
import './enemies/boss.js';
import './enemies/bomber.js';
import './combat/lockon.js';
import './combat/missiles.js';
import './combat/guns.js';
import './combat/enemyWeapons.js';
import './combat/countermeasures.js';
import './combat/collisions.js';
import './fx/effects.js';
import './fx/soot.js';
import './fx/crash.js';
import './fx/burner.js';
import './fx/wake.js';
import './audio/bank.js';
import './audio/mix.js';
import './audio/sfx.js';
import './ui/hud.js';
import './ui/radar.js';
import './game/flow.js';
import './mp/net.js';
import './mp/remote.js';
import './mp/lobby.js';
import './mp/match.js';
import './mp/zone.js';
import './net/telemetry.js';
import './world/natureWarm.js';   // last: it warms what every module above created
import { G, SYSTEMS } from './core/boot.js';
import { camera, clock, renderer, scene } from './render/renderer.js';
import { SEA_GLINT, seaHeight } from './world/ocean.js';
import { INPUT } from './player/input.js';
import { NATURE, forestDensity } from './world/nature.js';
import { LF_EL, LF_OCC, _flFade, _flOccF, flareCloudCover, sunFlare } from './render/lensFlare.js';
import { CLD_N, ISL_N, ISL_VIS, TOD_KEYS, TOD_PERIOD, applyTod, cldDist, cldDraw, cldRecycle, cldW, cldX, cldY, cldZ, clouds, isl, islBuild, islCull, islRecycle, islRenderedY, islSlopeAt, islandHeightAt, islands } from './world/world.js';
import { TER_C, TER_CC, TER_CFLOOR, TER_LOW_AGL, TER_LOW_GRACE, TER_LOW_PTS, TER_LOW_SPD, TER_NI, TER_NO, TER_PEN_KILL, TER_PUSH, TER_R, TER_STAGE_STATS, TER_WARN, WARN_TER, _terOX, _terOZ, groundHeightAt, terBuild, terDrawnElev, terGorge, terMesh, terPosA, terRenderedY, terSlopeAt, terSolidAt, terSplitBC, terrainElev, terrainHeightAt } from './world/terrain.js';
import { CV_ACC, CV_AHEAD, CV_ARM_T, CV_CAT_X, CV_CAT_Z0, CV_CAT_Z1, CV_DECK_Y, CV_FLY_ALT, CV_FLY_PTS, CV_FLY_R, CV_ISL_TOP, CV_LAUNCH_ON, CV_RECY, CV_T1, CV_T2, CV_T3, CV_V_END, _catPhase, _catT, _cvArmT, _cvFlyDone, _cvSolid, carrier, catapultStart, cvAir, cvDepthAt, cvFlyby, cvHeightAt, cvMats, cvPark, cvPlace, cvPlaceAhead, cvPlaceUnder, cvResetRun, cvSetOnDeck, cvSnap, cvWakeStep } from './world/carrier.js';
import { BAR_A_FULL, BAR_W, E_MAX_ALIVE, faceQuat, healthBars, spawnEnemy } from './enemies/enemies.js';
import { nextWave, startWave, waveEnemyCount } from './enemies/waves.js';
import { BOSS_BONUS, BOSS_DIE_T, BOSS_SPAWN_DIST, BOSS_STANDOFF, BOSS_TURN, BOSS_TURRETS, BT_BURST, BT_FIRING_MAX, BT_RANGE, BT_SPOOL, HP_HP_0, HP_R, HP_SCORE, bossBreakup, bossChunks, bossFly, bossMats, bossTurretShot, bossTurrets, buildBossRig, despawnBoss, detachChunk, spawnBoss, stepBossChunks } from './enemies/boss.js';
import { LOCK_HARD_T, RET_PX, cycleLock, dropLock, reticle, screenScore } from './combat/lockon.js';
import { MSL_COOLDOWN, MSL_DMG, MSL_TURN, MSL_TURN_SOFT, detonateMissile, fireMissile, stepMissile } from './combat/missiles.js';
import { GUN_BEND_MAX, GUN_DMG, GUN_LAUNCH_BEND, GUN_MAX, GUN_RPS_1, bendToward, fireRound, gunAssist, gunClear, gunDraw, stepTracer, tracers } from './combat/guns.js';
import { EB_DMG, EB_MAX, EG_BURST, EG_SPOOL, EM_DMG, EM_LIFE, EM_SPOOL, EM_TURN, WARN_MSL, detonateEMissile, ebClear, ebDraw, enemyFireStep, enemyTracers, ewResetRun, fireEnemyRound, launchEMissile, pickDecoy, stepEBullet, stepEMissile } from './combat/enemyWeapons.js';
import { FLARE_N, FLARE_R, FLARE_TTL, FL_TOPUP, dropFlares, stepDecoy } from './combat/countermeasures.js';
import { registerProjectiles } from './combat/collisions.js';
import { FX, POP_LIFE, POP_MAX, VAP_GAP, VAP_LIFE, VAP_SEG, _pops, fxFire, fxSmoke, vapClear, vapCount, vapDraw, vapS, vapStep, vapT, vapTrail } from './fx/effects.js';
import { SFX, _axErrs } from './audio/sfx.js';
import { HUD, _warns } from './ui/hud.js';
import { RAD_ELEV, RAD_RANGE, drawRadar } from './ui/radar.js';
import { MP } from './mp/match.js';
import { Z as MP_ZONE, zoneAt } from './mp/zone.js';
import { OVER_LOCKOUT, SLOMO_HOLD, SLOMO_IN, SLOMO_OUT, SLOMO_SCALE, WAVE_BONUS, WAVE_GAP, addScore, damagePlayer, gameOver, killTarget, launchComplete, paintScreens, resetRun, screenClick, slowMo, startGame, togglePause } from './game/flow.js';

// ══════════════════════════════════════════════════════════════
// SECTION: SYSTEM REGISTRATION
// Registration is DISTRIBUTED — every system is registered in its own section, next to
// the state it drives, so a section is self-contained and nothing has to be kept in sync
// with a list here. This banner is therefore documentation, not code: it is the
// authoritative order table, including the post-camera band that §3's original table
// did not have a name for.
//
//   10   input          sample the stick                  (INPUT)
//   12   mpclock        match clock, countdown            (MULTIPLAYER, mp/match.js)
//   13   mpzone         shrinking zone: burn, wall, panel (MULTIPLAYER, mp/zone.js)
//   15   mpbot          dev autopilot (?mpbot=1)          (MULTIPLAYER, mp/match.js)
//   19   jturn          J-turn manoeuvre                  (J-TURN)
//   20   flight         player movement                   (FLIGHT)
//   22   mpremote       other jets replayed, spectator cam (MULTIPLAYER, mp/match.js)
//   25   launch         carrier catapult                  (CARRIER)
//   30   world          day→dusk grade, clouds, islands   (WORLD)
//   30.5 clouds         which clouds stand where, shades  (CLOUDS, nature layer)
//   31   sky            dome + sun ride the camera        (SKY & LIGHTING)
//   32   ocean          swell, normals, whitecaps         (OCEAN; WAVES with nature on)
//   32.5 ship           deck shadows, where she lies      (SHIP, nature layer)
//   33   groundshadow   the jet's blob shadow             (GROUND SHADOW)
//   34   terrain        proximity, PULL UP, low-alt bonus (TERRAIN)
//   34.5 shore          height map of the land for the sea (SHORE, nature layer)
//   35   rivers         canyon water sheet refill + flow  (RIVERS, nature layer)
//   36   trees          forest buckets refill + grow-in   (FORESTS, nature layer)
//   36.5 treeShadows    the trees' shadow map, when due   (TREE SHADOWS, nature layer)
//   36.6 meadow         the grass that stands up round us  (MEADOW, nature layer)
//   38   birds          start-screen gulls: fade, clock   (BIRDS, nature layer)
//   40   enemies        bandit AI + wave machine          (ENEMIES)
//   45   boss           bomber AI + turrets               (BOSS)
//   50   lockon         lock tracking + reticle           (LOCK-ON)
//   55   missiles       player missiles                   (PLAYER WEAPONS)
//   57   guns           guns + tracer ribbon              (PLAYER WEAPONS)
//   60   enemyweapons   enemy guns/missiles + threats     (ENEMY WEAPONS)
//   62   countermeasures flares                           (COUNTERMEASURES)
//   70   collisions     every hit test in the game        (COLLISIONS)
//   80   effects        particles, explosions, trails     (EFFECTS/FX)
//   81   vapor          wingtip vapour ribbon             (EFFECTS/FX)
//   82   crash          hurt jets smoke, wrecks fall, fires burn (CRASH, nature layer)
//   83   wake           a jet low over the sea: spray, a white track (WAKE, nature layer)
//   85   audio          lock beeps, warning tones, the old engine hum  (AUDIO/SFX)
//   86   mpsend         our jet's state to the arena      (MULTIPLAYER, mp/match.js)
//   ── the POST-CAMERA band. Everything here needs THIS frame's lens: a billboard
//      basis, a screen-space projection, or a lens-welded overlay. ──
//   90   camera         chase pose + FOV                  (CAMERA)
//   90.5 launchcam      catapult / menu camera            (CARRIER)
//   91   camshake       lens rattle on top of the pose    (EFFECTS/FX)
//   91.1 cloudDeal      who is a card, who is flown into: sort, draw the near ones  (CLOUDS, nature layer)
//   91.15 jetskin       the jets' skin: light, stick and wheels, own shadow  (JET SKIN, nature layer)
//   91.16 bomber        the bomber's skin: where its guns aim, own shadow     (BOMBER, nature layer)
//   91.2 soot           smoke and fire: move, sort, draw  (SOOT, nature layer)
//   91.3 burner         engine pipes and their flames     (BURNER, nature layer)
//   91.4 mix            what is heard from where: engines, passes, rockets (THE MIX; only with the real sounds)
//   91.5 flare          sun lens flare                    (ATMOSPHERE)
//   92   enemybars      billboarded health bars           (ENEMIES)
//   95   hud            HUD, radar, warnings              (HUD)
//   96   popups         DOM-projected score popups        (EFFECTS/FX)
//   96.3 mpui           name tags, banners, dev probe     (MULTIPLAYER, mp/match.js)
//   96.5 boresight      DOM-projected gun pipper          (CAMERA)
//   98   flow           waves, slow-mo, death, screens    (GAME FLOW)
//   99   devhud         FPS readout + adaptive resolution (GAME FLOW)
//   99.5 telemetry      session stats to the dashboard    (TELEMETRY)
//   99.9 naturewarm     one-frame shader warm-up at boot  (NATURE, world/natureWarm.js)
//
// The nature layer (30.5/32.5/34.5/35/36/36.5/36.6/38/82/83/91.1/91.15/91.16/91.2/91.3/99.9) is registered only when NATURE is on (?nature=0 leaves
// the table exactly as it was); every multiplayer system returns on its first line
// unless a lobby or match is open.
//
// The ATMOSPHERE section sits between CAMERA and WORLD in the file rather than at its
// update order, because its ground/cloud occlusion probes are the only thing in the file
// that reads WORLD's cloud arrays AND the terrain field, and it was authored alongside
// the camera it is welded to. Its registration order (91.5) is what matters at runtime.
// ══════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════
// SECTION: MAIN LOOP — do NOT add systems here, use registerSystem()
// ══════════════════════════════════════════════════════════════
function animate() {
  requestAnimationFrame(animate);
  const rdt = Math.min(clock.getDelta(), 0.05);   // clamp tab-switch spikes
  G.realTime += rdt;
  const dt = rdt * G.timeScale;
  G.time += dt; G.frame++;
  const playing = G.state === 'playing' || G.state === 'launch';
  for (const s of SYSTEMS) if (playing || s.always) s.update(dt, G.time, rdt);
  renderer.render(scene, camera);
}
animate();

window.__G = G;

// dev-only handles so the verify harness can introspect what G does not hold
if (G.dev) window.__DEV = {
  camera, renderer, scene, INPUT, SYSTEMS,
  // combat hooks: later steps verify lock-on / weapons against live enemies
  spawnEnemy, startWave, nextWave, killTarget, registerProjectiles, healthBars, faceQuat,
  waveEnemyCount, E_MAX_ALIVE, BAR_W, BAR_A_FULL, cvResetRun, ewResetRun, RET_PX,
  TER_LOW_GRACE, MSL_TURN_SOFT, resetRun, FL_TOPUP,
  cycleLock, dropLock, reticle, screenScore, LOCK_HARD_T,
  fireMissile, stepMissile, detonateMissile, FX, fxFire, fxSmoke, seaHeight,
  MSL_COOLDOWN, MSL_TURN, MSL_DMG,
  fireRound, stepTracer, gunAssist, gunDraw, gunClear, tracers, bendToward,
  GUN_MAX, GUN_DMG, GUN_RPS_1, GUN_BEND_MAX, GUN_LAUNCH_BEND,
  HUD, drawRadar, RAD_RANGE, RAD_ELEV,
  // terrain: the field itself, plus the handles a probe needs to compare the
  // rendered mesh against it and to read the latched warning
  terrainElev, terDrawnElev, terrainHeightAt, groundHeightAt, terGorge, terSolidAt, terBuild, terMesh,
  terOrigin: () => ({ x: _terOX, z: _terOZ }),
  terMeshHeight: (i, j) => terPosA[(j * (TER_NI + 1) + i) * 3 + 1],
  terGeoPos: () => terPosA,
  terStage: TER_STAGE_STATS,          // NATURE: how often a re-snap found its twin ready
  // the RENDERED surfaces + the shared forest slope (nature layer: trees, rivers)
  terRenderedY, terSlopeAt, terSplitBC, islRenderedY, islSlopeAt,
  NATURE, forestDensity,
  warnActive: (s) => _warns.indexOf(s) >= 0,
  TER_C, TER_CC, TER_NI, TER_NO, TER_R, TER_PEN_KILL, TER_WARN, TER_LOW_AGL, TER_PUSH,
  TER_LOW_SPD, TER_LOW_PTS, TER_CFLOOR, WARN_TER,
  // carrier: the deck, the catapult and the flyby bonus
  carrier, cvMats, cvAir, cvHeightAt, cvDepthAt, cvPlace, cvPlaceAhead, cvPlaceUnder,
  cvSetOnDeck, cvPark, cvSnap, catapultStart, launchComplete, cvFlyby, cvWakeStep,
  catPhase: () => _catPhase, catT: () => _catT, cvArmT: () => _cvArmT,
  cvFlyDone: () => _cvFlyDone, cvSolid: () => _cvSolid,
  CV_DECK_Y, CV_CAT_X, CV_CAT_Z0, CV_CAT_Z1, CV_ACC, CV_V_END, CV_T1, CV_T2, CV_T3,
  CV_FLY_R, CV_FLY_ALT, CV_FLY_PTS, CV_ARM_T, CV_AHEAD, CV_RECY, CV_ISL_TOP, CV_LAUNCH_ON,
  // atmosphere: the sun flare and the wingtip vapour
  sunFlare, flareFade: () => _flFade, flareOcc: () => _flOccF,
  flareCloudCover, cldX, cldY, cldZ,
  vapTrail, vapStep, vapClear, vapDraw, vapCount, vapT, vapS,
  VAP_LIFE, VAP_GAP, VAP_SEG, LF_EL, LF_OCC, SEA_GLINT,
  // world: grade + islands + clouds
  applyTod, islands, islandHeightAt, islRecycle, islCull, islBuild, isl, clouds,
  cldRecycle, cldDraw, cldDist, cldW, TOD_PERIOD, TOD_KEYS, ISL_N, CLD_N, ISL_VIS,
  // threats / countermeasures / audio
  fireEnemyRound, stepEBullet, ebDraw, ebClear, launchEMissile, stepEMissile,
  detonateEMissile, enemyFireStep, pickDecoy, dropFlares, stepDecoy,
  enemyTracers, SFX, axErrs: _axErrs,
  EB_DMG, EB_MAX, EG_SPOOL, EG_BURST, EM_TURN, EM_DMG, EM_SPOOL, EM_LIFE,
  FLARE_N, FLARE_R, FLARE_TTL, WARN_MSL,
  // game flow + juice
  startGame, gameOver, togglePause, screenClick, addScore, damagePlayer,
  slowMo, paintScreens, pops: _pops,
  SLOMO_SCALE, SLOMO_HOLD, SLOMO_IN, SLOMO_OUT, WAVE_GAP, WAVE_BONUS, OVER_LOCKOUT,
  POP_LIFE, POP_MAX,
  // boss bomber
  spawnBoss, despawnBoss, bossBreakup, bossFly, bossTurrets, bossTurretShot,
  bossChunks, detachChunk, stepBossChunks, buildBossRig, bossMats,
  BOSS_TURRETS, BOSS_DIE_T, BOSS_BONUS, BOSS_SPAWN_DIST, BOSS_STANDOFF, BOSS_TURN,
  HP_R, HP_HP_0, HP_SCORE, BT_SPOOL, BT_BURST, BT_FIRING_MAX, BT_RANGE,
  // multiplayer: the match state and the zone (this frame's circle + the plan maths)
  MP, mpZone: MP_ZONE, zoneAt,
};

