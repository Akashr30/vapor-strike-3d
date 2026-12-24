// VAPOR STRIKE — src/core/late.js
//
// Late-bound names. The game boots in one strict order: every module imports only from
// modules that evaluate BEFORE it, so startup — object creation, system registration,
// scene order — is exactly what it was as a single file. But some code calls into a
// service defined later (sound, effects, HUD, game flow). Importing those directly
// would make the later module evaluate first and reorder the whole boot.
//
// Instead, the defining module registers a getter here (plus a setter when another
// module assigns the name), and the calling code reads `late.NAME` at run time.
//
// A read before registration returns undefined. That is exactly what the single file
// gave for a `var` not yet assigned, and two startup checks rely on it on purpose:
// `late._terLive` and `late.HUD` ("is terrain / the HUD up yet?"). Anything that must
// be CALLABLE during startup cannot live here — it belongs in a module that loads
// first (see core/geometry.js, which the carrier needs while it builds its hull).
export const late = Object.create(null);

export function provide(accessors) {
  Object.defineProperties(late, Object.getOwnPropertyDescriptors(accessors));
}
