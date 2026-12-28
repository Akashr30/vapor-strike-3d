// VAPOR STRIKE — src/cockpit/factory.js

import * as THREE from 'three';

// >>> COCKPIT FACTORY START
/*
 * CONTRACT — createCockpit() returns:
 *   group     THREE.Group in metres: eye at the origin, looking down -Z, +Y up.
 *             Keep every surface >= 0.05 m from the eye (the pass's near plane is 0.02).
 *   mfdL/mfdR { canvas, ctx, tex } live screens; the pass redraws them ~12x a second
 *   caution   THREE.Mesh with a MeshStandardMaterial; the pass drives its emissive
 *   drawPFD(ctx, w, h, d)   primary flight display      (left screen)
 *   drawTSD(ctx, w, h, d)   tactical situation display  (right screen)
 * d: bank, pitch (rad; bank > 0 = right wing down, pitch > 0 = nose up), heading (rad,
 *    compass: 0 = north, clockwise), spd (km/h), mach, alt (ft), boost/hull/msl/jt (0..1),
 *    flares, maxFlares, wave, incoming (count), lockId (-1 none), lockHard (bool),
 *    range (display radius in world units), nTargets, targets[] — POOLED, read only the
 *    first nTargets: { x right, z ahead, y up (world units, jet-relative), id, kind }.
 * Draw functions must not allocate per call beyond what canvas 2D itself does.
 */
// Final (art-director pick): designer 3's interior, with a framed HUD combiner (additive
// glass so it never dims the view), a larger untonemapped caution lens, screens trimmed
// to clear the frame bottom, and larger instrument type.
// Su-57 front office. Layout is solved in SCREEN terms first (u = x/depth, v = -y/depth,
// both in the 76°-vertical cockpit lens) so the two displays land between the fixed
// HTML HUD boxes at every aspect from 4:3 to 16:9, then projected onto a single tilted
// panel plane. Everything opaque is ONE merged mesh with ONE material whose maps are a
// painted atlas (albedo / ORM+bump / backlit legends); the rest is two live screens,
// their cover glass, the caution lamp, the HUD combiner and the gold canopy: 7 draws.
function createCockpit() {
  const g = new THREE.Group();
  const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

  // ── the panel plane: tilted back only 8°, so the displays stay true rectangles ──
  const TILT = 8 * Math.PI / 180, SA = Math.sin(TILT), CA = Math.cos(TILT);
  const P0 = V3(0, -0.386, -0.66);
  const NX = V3(1, 0, 0), NT = V3(0, CA, -SA), NN = V3(0, SA, CA);
  const onP = (px, py, h) => P0.clone().addScaledVector(NX, px)
    .addScaledVector(NT, py).addScaledVector(NN, h || 0);
  const nP0 = NN.dot(P0);
  /** screen (u right, v down, both tan-space) → panel-plane coords {px, py} */
  const pl = (u, v) => {
    const r = V3(u, -v, -1); r.multiplyScalar(nP0 / NN.dot(r)); r.sub(P0);
    return { px: r.x, py: r.dot(NT) };
  };
  const PYT = pl(0, 0.415).py;             // panel top edge, tucked under the coaming lip
  const PYB = pl(0, 1.15).py;              // below the bottom of any frame, A/B FOV too
  // display active areas: inner edge clear of the centre HTML box, outer edge clear of
  // the 4:3 corner boxes, top just under the lip, bottom on the frame edge
  const MV0 = 0.455, MV1 = 0.737, MU0 = 0.302, MU1 = 0.586;
  const MX0 = pl(MU0, MV0).px, MX1 = pl(MU1, MV1).px;
  const MY1 = pl(0, MV0).py, MY0 = pl(0, MV1).py;
  const BZ = 0.021, BZB = 0.026, BH = 0.013, SH = 0.0085;   // bezel width/height, screen depth

  // ── painted atlas: rows 0..287 = the panel face in plane coords, below = swatches ──
  const AW = 1024, AH = 512, PW = 0.86, PS = AW / (2 * PW), PY1 = 0.16;
  const cvA = document.createElement('canvas'), cvO = document.createElement('canvas'),
    cvE = document.createElement('canvas');
  for (const cv of [cvA, cvO, cvE]) { cv.width = AW; cv.height = AH; }
  const A = cvA.getContext('2d'), O = cvO.getContext('2d'), E = cvE.getContext('2d');
  const cX = (px) => (px + PW) * PS, cY = (py) => (PY1 - py) * PS;
  const uvP = (p) => {                     // planar projection of a 3D point onto the face
    const q = p.clone().sub(P0);
    return [cX(q.x) / AW, 1 - cY(q.dot(NT)) / AH];
  };
  // swatch cells: 8 x 2 grid of 128 x 88 under the 48-row coaming strip
  const cell = (i) => ({ x: (i % 8) * 128 + 6, y: 336 + Math.floor(i / 8) * 88 + 6, w: 116, h: 76 });
  const uvCell = (i, fu, fv) => { const c = cell(i); return [(c.x + fu * c.w) / AW, 1 - (c.y + (1 - fv) * c.h) / AH]; };
  const SW = { FRAME: 0, BEZEL: 1, HUD: 2, LENS: 3, WALL: 4, SILL: 5, BLOCK: 6, DARK: 7, ALU: 8, KNOB: 9 };
  // ORM channels: R = height (bump), G = roughness, B = metalness
  const orm = (h, r, m) => `rgb(${Math.round(h * 255)},${Math.round(r * 255)},${Math.round(m * 255)})`;

  // grain: one noise tile, stamped with low alpha into albedo and roughness
  const nz = document.createElement('canvas'); nz.width = nz.height = 128;
  { const nc = nz.getContext('2d'), id = nc.createImageData(128, 128);
    let s = 1234567;
    for (let i = 0; i < id.data.length; i += 4) {
      s = (s * 16807) % 2147483647; const v = (s & 255);
      id.data[i] = id.data[i + 1] = id.data[i + 2] = v; id.data[i + 3] = 255;
    }
    nc.putImageData(id, 0, 0); }
  const mot = document.createElement('canvas'); mot.width = mot.height = 256;
  { const mc = mot.getContext('2d'); mc.imageSmoothingEnabled = true;
    mc.drawImage(nz, 0, 0, 16, 16, 0, 0, 256, 256); mc.globalAlpha = 0.5;
    mc.drawImage(nz, 16, 16, 32, 32, 0, 0, 256, 256); }
  const grain = (ctx, x, y, w, h, a) => {
    ctx.save(); ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = a; ctx.fillStyle = ctx.createPattern(mot, 'repeat'); ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = a * 0.22; ctx.fillStyle = ctx.createPattern(nz, 'repeat'); ctx.fillRect(x, y, w, h);
    ctx.restore();
  };

  // --- base fills ---
  A.fillStyle = '#566067'; A.fillRect(0, 0, AW, 288);
  O.fillStyle = orm(0.5, 0.74, 0.05); O.fillRect(0, 0, AW, 288);
  E.fillStyle = '#000'; E.fillRect(0, 0, AW, AH);
  // coaming strip (rows 288..335): matte anti-glare top, soft leather lip, dark underside
  { const y0 = 288;
    const lg = A.createLinearGradient(0, y0, 0, y0 + 48);
    lg.addColorStop(0, '#2a2f33'); lg.addColorStop(0.42, '#2c3135');
    lg.addColorStop(0.50, '#454c52'); lg.addColorStop(0.62, '#3c4247');
    lg.addColorStop(0.72, '#23272a'); lg.addColorStop(1, '#1d2023');
    A.fillStyle = lg; A.fillRect(0, y0, AW, 48);
    O.fillStyle = orm(0.5, 0.93, 0.0); O.fillRect(0, y0, AW, 48);
    O.fillStyle = orm(0.5, 0.62, 0.05); O.fillRect(0, y0 + 20, AW, 14);
    // stitched seam along the top of the lip roll
    A.strokeStyle = '#4a5156'; A.lineWidth = 1; A.setLineDash([3, 3]);
    A.beginPath(); A.moveTo(0, y0 + 22.5); A.lineTo(AW, y0 + 22.5); A.stroke(); A.setLineDash([]);
    O.fillStyle = orm(0.38, 0.9, 0); O.fillRect(0, y0 + 21, AW, 3);
    grain(A, 0, y0, AW, 48, 0.2);
  }
  // swatches
  const swatch = (i, alb, h, r, m) => {
    const c = cell(i);
    A.fillStyle = alb; A.fillRect(c.x - 6, c.y - 6, c.w + 12, c.h + 12);
    O.fillStyle = orm(h, r, m); O.fillRect(c.x - 6, c.y - 6, c.w + 12, c.h + 12);
    return c;
  };
  swatch(SW.FRAME, '#59626a', 0.5, 0.48, 0.12);
  swatch(SW.BEZEL, '#31383d', 0.5, 0.55, 0.1);
  { const c = swatch(SW.WALL, '#465057', 0.5, 0.82, 0.05);
    for (let i = 0; i < 6; i++) {
      const y = c.y + 6 + i * 12;
      A.fillStyle = 'rgba(0,0,0,0.35)'; A.fillRect(c.x - 6, y, c.w + 12, 1.5);
      A.fillStyle = 'rgba(255,255,255,0.08)'; A.fillRect(c.x - 6, y + 2, c.w + 12, 1);
    }
    A.fillStyle = '#2a3035'; A.fillRect(c.x + 20, c.y + 44, 40, 18); A.fillRect(c.x + 70, c.y + 40, 26, 24); }
  swatch(SW.SILL, '#454d53', 0.5, 0.55, 0.1);
  swatch(SW.BLOCK, '#3d454b', 0.5, 0.6, 0.1);
  swatch(SW.DARK, '#1c2023', 0.5, 0.5, 0.1);
  swatch(SW.ALU, '#9aa2a9', 0.5, 0.34, 0.3);
  swatch(SW.KNOB, '#1d2124', 0.5, 0.42, 0.15);
  { // HUD rear face: machined housing, recessed dark glass window with a green
    // standby glow, corner fasteners. Only the top ~55% clears the coaming lip.
    const c = swatch(SW.HUD, '#4a5258', 0.5, 0.42, 0.15);
    const hg = A.createLinearGradient(0, c.y, 0, c.y + c.h);
    hg.addColorStop(0, '#5d666d'); hg.addColorStop(0.5, '#3e464c'); hg.addColorStop(1, '#2b3136');
    A.fillStyle = hg; A.fillRect(c.x - 6, c.y - 6, c.w + 12, c.h + 12);
    A.fillStyle = 'rgba(255,255,255,0.35)'; A.fillRect(c.x - 6, c.y - 2, c.w + 12, 1.5);
    const wx = c.x + 14, ww = c.w - 28, wy = c.y + 7, wh = 24;
    const wg = A.createLinearGradient(0, wy, 0, wy + wh);
    wg.addColorStop(0, '#1b2a2a'); wg.addColorStop(0.45, '#070b0c'); wg.addColorStop(1, '#0d1314');
    A.fillStyle = wg; A.fillRect(wx, wy, ww, wh);
    A.strokeStyle = '#15191c'; A.lineWidth = 2; A.strokeRect(wx - 1, wy - 1, ww + 2, wh + 2);
    O.fillStyle = orm(0.3, 0.08, 0.0); O.fillRect(wx, wy, ww, wh);
    E.fillStyle = 'rgba(70,255,150,0.75)'; E.fillRect(wx + 8, wy + 13, ww - 16, 2.5);
    E.fillStyle = 'rgba(70,255,150,0.18)'; E.fillRect(wx + 4, wy + 9, ww - 8, 10);
    for (const kx of [c.x + 6, c.x + c.w - 6]) {
      A.fillStyle = '#1a1e21'; A.beginPath(); A.arc(kx, wy + 12, 5, 0, 7); A.fill();
      A.fillStyle = '#8a939a'; A.fillRect(kx - 0.75, wy + 7, 1.5, 5);
    }
    grain(A, c.x - 6, c.y - 6, c.w + 12, c.h + 12, 0.12);
  }
  { const c = swatch(SW.LENS, '#0a1612', 0.5, 0.08, 0.0);
    E.fillStyle = 'rgba(40,140,90,0.35)'; E.fillRect(c.x - 6, c.y - 6, c.w + 12, c.h + 12); }
  grain(A, 0, 336, AW, 176, 0.1);

  // --- the face itself ---
  const fx = (px) => cX(px), fy = (py) => cY(py);
  const seam = (x0, y0, x1, y1) => {       // recessed panel joint: dark groove, lit lower lip
    A.strokeStyle = '#121619'; A.lineWidth = 2; A.strokeRect(x0, y0, x1 - x0, y1 - y0);
    A.strokeStyle = 'rgba(150,165,175,0.22)'; A.lineWidth = 1;
    A.beginPath(); A.moveTo(x0 + 2, y1 + 1.5); A.lineTo(x1 + 1.5, y1 + 1.5); A.lineTo(x1 + 1.5, y0 + 2); A.stroke();
    O.strokeStyle = orm(0.15, 0.9, 0.1); O.lineWidth = 2; O.strokeRect(x0, y0, x1 - x0, y1 - y0);
  };
  const screw = (x, y) => {
    A.fillStyle = '#596168'; A.beginPath(); A.arc(x, y, 3, 0, 7); A.fill();
    A.strokeStyle = '#1a1e21'; A.lineWidth = 1.2; A.beginPath(); A.moveTo(x - 2.2, y); A.lineTo(x + 2.2, y); A.stroke();
    O.fillStyle = orm(0.85, 0.35, 0.3); O.beginPath(); O.arc(x, y, 3, 0, 7); O.fill();
  };
  const screws4 = (x0, y0, x1, y1, k) => {
    screw(x0 + k, y0 + k); screw(x1 - k, y0 + k); screw(x0 + k, y1 - k); screw(x1 - k, y1 - k);
  };
  const stencil = (t, x, y, sz, al) => {     // painted legend (white), optionally backlit
    A.fillStyle = '#c3cbcf'; A.font = `bold ${sz}px sans-serif`; A.textAlign = 'center';
    A.textBaseline = 'middle'; A.fillText(t, x, y);
    if (al) {
      E.fillStyle = `rgba(190,240,210,${al})`; E.font = `bold ${sz}px sans-serif`;
      E.textAlign = 'center'; E.textBaseline = 'middle'; E.fillText(t, x, y);
    }
  };
  grain(A, 0, 0, AW, 288, 0.13);
  { const ao = A.createLinearGradient(0, cY(PYT), 0, cY(PYT) + 34);
    ao.addColorStop(0, 'rgba(0,0,0,0.75)'); ao.addColorStop(1, 'rgba(0,0,0,0)');
    A.fillStyle = ao; A.fillRect(0, cY(PYT), AW, 34);
    const vg = A.createLinearGradient(0, 0, AW, 0);            // falls off toward the walls
    vg.addColorStop(0, 'rgba(0,0,0,0.45)'); vg.addColorStop(0.2, 'rgba(0,0,0,0)');
    vg.addColorStop(0.8, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.45)');
    A.fillStyle = vg; A.fillRect(0, 0, AW, 288); }
  const aoRect = (x0, y0, x1, y1, blur) => {
    A.save(); A.shadowColor = 'rgba(0,0,0,0.85)'; A.shadowBlur = blur; A.shadowOffsetY = blur * 0.45;
    A.fillStyle = '#20262a'; A.fillRect(x0, y0, x1 - x0, y1 - y0); A.restore();
  };
  // sub-panel joints
  const yTop = fy(PYT) + 2, yBot = 287;
  const xL0 = fx(-MX1 - BZ - 0.035), xL1 = fx(-MX0 + BZ + 0.012);
  const xR0 = fx(MX0 - BZ - 0.012), xR1 = fx(MX1 + BZ + 0.035);
  seam(fx(-0.84), yTop, xL0 - 6, yBot);
  seam(xL0, yTop, xL1, yBot);
  seam(xR0, yTop, xR1, yBot);
  seam(xR1 + 6, yTop, fx(0.84), yBot);
  seam(xL1 + 6, yTop, xR0 - 6, yBot);
  screws4(xL0, yTop, xL1, yBot, 7); screws4(xR0, yTop, xR1, yBot, 7);
  screws4(xL1 + 6, yTop, xR0 - 6, yBot, 7);
  // outboard panels (wide screens): guarded toggles, small standby dial, quiet legends
  for (const s of [-1, 1]) {
    const ox = fx(s * 0.525), oy = fy(0.012);
    A.fillStyle = '#3f474d'; A.fillRect(ox - 52, oy - 22, 104, 50);
    A.strokeStyle = 'rgba(0,0,0,0.6)'; A.lineWidth = 1.5; A.strokeRect(ox - 52, oy - 22, 104, 50);
    screws4(ox - 52, oy - 22, ox + 52, oy + 28, 4);
    for (let i = 0; i < 3; i++) {
      const x = ox + (i - 1) * 24;
      A.fillStyle = '#1b1f22'; A.fillRect(x - 7, oy - 6, 14, 14);
      A.fillStyle = '#9aa3aa'; A.beginPath(); A.arc(x, oy + 1, 3.2, 0, 7); A.fill();
      O.fillStyle = orm(0.9, 0.35, 0.25); O.beginPath(); O.arc(x, oy + 1, 3.2, 0, 7); O.fill();
      stencil(s < 0 ? ['L', 'APU', 'R'][i] : ['POS', 'FLD', 'CON'][i], x, oy + 16, 6, 0.4);
    }
    stencil(s < 0 ? 'ENGINE START' : 'EXT / INT LTS', ox, oy - 14, 6, 0.45);
    // standby dial
    const gx = fx(s * 0.525), gy = fy(-0.088);
    A.fillStyle = '#2a3035'; A.beginPath(); A.arc(gx, gy, 24, 0, 7); A.fill();
    A.fillStyle = '#0b0e10'; A.beginPath(); A.arc(gx, gy, 19, 0, 7); A.fill();
    A.strokeStyle = '#c9d1d5'; A.lineWidth = 1;
    for (let k = 0; k < 12; k++) {
      const an = k / 12 * Math.PI * 2, r0 = k % 3 === 0 ? 13 : 15.5;
      A.beginPath(); A.moveTo(gx + Math.sin(an) * r0, gy - Math.cos(an) * r0);
      A.lineTo(gx + Math.sin(an) * 18, gy - Math.cos(an) * 18); A.stroke();
    }
    E.strokeStyle = 'rgba(190,240,210,0.5)'; E.lineWidth = 1;
    E.beginPath(); E.arc(gx, gy, 16.5, 0, 7); E.stroke();
    A.strokeStyle = '#f2f4f5'; A.lineWidth = 1.6;
    A.beginPath(); A.moveTo(gx, gy); A.lineTo(gx + (s < 0 ? 10 : -6), gy - (s < 0 ? 9 : 12)); A.stroke();
    stencil(s < 0 ? 'FUEL' : 'OXY', gx, gy + 31, 6, 0.4);
  }
  // display bays: a soft spill of screen light on the bezel, legends round each OSB
  const osbs = [];                         // [px, py, w, h] in plane coords, built below
  for (const s of [-1, 1]) {
    const x0 = s < 0 ? -MX1 : MX0, x1 = s < 0 ? -MX0 : MX1;
    const ex0 = fx(x0 - BZ), ex1 = fx(x1 + BZ), ey0 = fy(MY1 + BZ), ey1 = fy(MY0 - BZB);
    aoRect(ex0, ey0, ex1, ey1, 12);
    // bezel face (the raised ring is projected onto this same paint)
    const bg = A.createLinearGradient(0, ey0, 0, ey1);
    bg.addColorStop(0, '#454d53'); bg.addColorStop(1, '#30373c');
    A.fillStyle = bg; A.fillRect(ex0, ey0, ex1 - ex0, ey1 - ey0);
    O.fillStyle = orm(0.5, 0.5, 0.2); O.fillRect(ex0, ey0, ex1 - ex0, ey1 - ey0);
    A.strokeStyle = 'rgba(170,185,195,0.35)'; A.lineWidth = 1.5;
    A.strokeRect(ex0 + 1, ey0 + 1, ex1 - ex0 - 2, ey1 - ey0 - 2);
    // screen-glow spill onto the inner bezel lip
    const ix0 = fx(x0), ix1 = fx(x1), iy0 = fy(MY1), iy1 = fy(MY0);
    E.save(); E.shadowColor = 'rgba(90,170,255,0.55)'; E.shadowBlur = 10;
    E.strokeStyle = 'rgba(60,120,190,0.35)'; E.lineWidth = 3;
    E.strokeRect(ix0 - 1, iy0 - 1, ix1 - ix0 + 2, iy1 - iy0 + 2); E.restore();
    // OSBs: 5 across top and bottom, 4 down each side
    const bw = 0.016, bh = 0.0095, nTop = 5, nSide = 4;
    for (let i = 0; i < nTop; i++) {
      const px = x0 + (x1 - x0) * (i + 0.5) / nTop;
      osbs.push([px, MY1 + BZ * 0.5, bw, bh], [px, MY0 - BZB * 0.55, bw, bh]);
    }
    for (let i = 0; i < nSide; i++) {
      const py = MY0 + (MY1 - MY0) * (i + 0.5) / nSide;
      osbs.push([x0 - BZ * 0.5, py, bh, bw], [x1 + BZ * 0.5, py, bh, bw]);
    }
    // corner rockers: BRT / CON
    osbs.push([x0 - BZ * 0.5, MY1 + BZ * 0.5, 0.009, 0.009], [x1 + BZ * 0.5, MY1 + BZ * 0.5, 0.009, 0.009]);
    // caption plate under the display
    stencil(s < 0 ? 'MFI  1' : 'MFI  2', (ex0 + ex1) / 2, ey1 + 9, 9, 0.45);
  }
  for (const o of osbs) {                  // button caps + a backlit tick on each
    const x = fx(o[0]), y = fy(o[1]), w = o[2] * PS, h = o[3] * PS;
    A.fillStyle = '#454c52'; A.fillRect(x - w / 2, y - h / 2, w, h);
    A.fillStyle = 'rgba(255,255,255,0.18)'; A.fillRect(x - w / 2, y - h / 2, w, 1.5);
    O.fillStyle = orm(0.7, 0.45, 0.2); O.fillRect(x - w / 2, y - h / 2, w, h);
    E.fillStyle = 'rgba(185,245,205,0.85)';
    if (w > h) E.fillRect(x - w * 0.28, y - 0.8, w * 0.56, 1.6); else E.fillRect(x - 0.8, y - h * 0.28, 1.6, h * 0.56);
  }
  // UFCP: lamp seat, two-line LCD, keypad. Layout in atlas px below the block's top
  // edge, shared with the 3D caps further down so paint and geometry agree.
  const UX = 0.092, UYT = PYT - 0.010, UH = 0.020;
  const U_LAMP = 13, U_LCD = 27, U_LCDH = 24, U_KEY = 66, U_KDX = 21, U_KDY = 17, U_KW = 15, U_KH = 12;
  { const x0 = fx(-UX), x1 = fx(UX), y0 = fy(UYT), y1 = 287;
    aoRect(x0, y0, x1, y1 + 20, 14);
    const ug = A.createLinearGradient(0, y0, 0, y1);
    ug.addColorStop(0, '#4a5258'); ug.addColorStop(1, '#3a4146');
    A.fillStyle = ug; A.fillRect(x0, y0, x1 - x0, y1 - y0);
    A.strokeStyle = 'rgba(170,185,195,0.3)'; A.lineWidth = 1.5; A.strokeRect(x0 + 1, y0 + 1, x1 - x0 - 2, y1 - y0 - 2);
    O.fillStyle = orm(0.5, 0.55, 0.12); O.fillRect(x0, y0, x1 - x0, y1 - y0);
    screws4(x0, y0, x1, y1, 5);
    const cxm = (x0 + x1) / 2;
    // lamp seat (the caution lens itself is a separate mesh)
    A.fillStyle = '#0a0c0d'; A.fillRect(cxm - 26, y0 + U_LAMP - 8.5, 52, 17);
    stencil('MASTER', cxm - 41, y0 + U_LAMP - 3, 6, 0.45); stencil('CAUTION', cxm - 41, y0 + U_LAMP + 4, 6, 0.45);
    stencil('FIRE', cxm + 41, y0 + U_LAMP - 3, 6, 0.45); stencil('TEST', cxm + 41, y0 + U_LAMP + 4, 6, 0.45);
    // LCD: two lines of green on near-black, slight backlight bleed
    const ly = y0 + U_LCD;
    A.fillStyle = '#060d08'; A.fillRect(cxm - 44, ly, 88, U_LCDH);
    A.strokeStyle = '#3b4247'; A.lineWidth = 2; A.strokeRect(cxm - 45, ly - 1, 90, U_LCDH + 2);
    E.fillStyle = 'rgba(40,110,50,0.30)'; E.fillRect(cxm - 44, ly, 88, U_LCDH);
    E.fillStyle = 'rgb(105,205,90)'; E.font = 'bold 8px monospace'; E.textAlign = 'left'; E.textBaseline = 'middle';
    E.fillText('UHF 243.000 CH1', cxm - 40, ly + 7); E.fillText('IFF 4721  TCN 32X', cxm - 40, ly + 17);
    A.fillStyle = 'rgb(70,140,60)'; A.font = 'bold 8px monospace'; A.textAlign = 'left'; A.textBaseline = 'middle';
    A.fillText('UHF 243.000 CH1', cxm - 40, ly + 7); A.fillText('IFF 4721  TCN 32X', cxm - 40, ly + 17);
    // keypad 3 x 4
    const keys = '123456789*0#';
    for (let i = 0; i < 12; i++) {
      const kx = cxm + ((i % 3) - 1) * U_KDX, ky = y0 + U_KEY + Math.floor(i / 3) * U_KDY;
      A.fillStyle = '#454c52'; A.fillRect(kx - U_KW / 2, ky - U_KH / 2, U_KW, U_KH);
      A.fillStyle = 'rgba(255,255,255,0.18)'; A.fillRect(kx - U_KW / 2, ky - U_KH / 2, U_KW, 1.2);
      O.fillStyle = orm(0.75, 0.45, 0.15); O.fillRect(kx - U_KW / 2, ky - U_KH / 2, U_KW, U_KH);
      E.fillStyle = 'rgba(200,250,215,0.38)'; E.font = 'bold 8px sans-serif'; E.textAlign = 'center';
      E.fillText(keys[i], kx, ky + 0.5);
      A.fillStyle = '#aab3b8'; A.font = 'bold 8px sans-serif'; A.textAlign = 'center'; A.textBaseline = 'middle';
      A.fillText(keys[i], kx, ky + 0.5);
    }
    for (const s of [-1, 1]) {             // rocker columns beside the keypad
      for (let i = 0; i < 4; i++) {
        const kx = cxm + s * 37, ky = y0 + U_KEY + i * U_KDY;
        A.fillStyle = '#373e43'; A.fillRect(kx - 8, ky - 5, 16, 10);
        O.fillStyle = orm(0.7, 0.45, 0.15); O.fillRect(kx - 8, ky - 5, 16, 10);
        E.fillStyle = 'rgba(190,245,210,0.6)'; E.fillRect(kx - 5, ky - 0.6, 10, 1.2);
      }
    }
  }
  const mkTex = (cv, srgb) => {
    const t = new THREE.CanvasTexture(cv);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8; return t;
  };
  const texA = mkTex(cvA, true), texO = mkTex(cvO, false), texE = mkTex(cvE, true);

  // ── geometry builder: one non-indexed buffer, normals agreeing with winding ──
  const BP = [], BN = [], BU = [];
  const _e1 = V3(0, 0, 0), _e2 = V3(0, 0, 0), _fn = V3(0, 0, 0);
  const tri = (a, b, c, ua, ub, uc, na, nb, nc) => {
    _e1.subVectors(b, a); _e2.subVectors(c, a); _fn.crossVectors(_e1, _e2).normalize();
    const vs = [a, b, c], us = [ua, ub, uc], ns = [na, nb, nc];
    for (let k = 0; k < 3; k++) {
      let n = ns[k] || _fn;
      const flip = n.dot(_fn) < 0 ? -1 : 1;
      BP.push(vs[k].x, vs[k].y, vs[k].z);
      BN.push(n.x * flip, n.y * flip, n.z * flip);
      BU.push(us[k][0], us[k][1]);
    }
  };
  const quad = (a, b, c, d, uvf) => {        // a b c d around the rim; flat normal
    tri(a, b, c, uvf(a, 0, 0), uvf(b, 1, 0), uvf(c, 1, 1));
    tri(a, c, d, uvf(a, 0, 0), uvf(c, 1, 1), uvf(d, 0, 1));
  };
  const projUV = (p) => uvP(p);
  const cellUV = (i) => (p, fu, fv) => uvCell(i, fu, fv);
  /** sweep: S[i][j] sections × profile, smooth normals, uv(i, j) */
  const sweep = (S, uvf) => {
    const ni = S.length, nj = S[0].length, Nrm = [];
    for (let i = 0; i < ni; i++) {
      Nrm.push([]);
      for (let j = 0; j < nj; j++) {
        const a = S[Math.min(i + 1, ni - 1)][j].clone().sub(S[Math.max(i - 1, 0)][j]);
        const b = S[i][Math.min(j + 1, nj - 1)].clone().sub(S[i][Math.max(j - 1, 0)]);
        Nrm[i].push(a.cross(b).normalize());
      }
    }
    for (let i = 0; i < ni - 1; i++) for (let j = 0; j < nj - 1; j++) {
      const a = S[i][j], b = S[i + 1][j], c = S[i + 1][j + 1], d = S[i][j + 1];
      tri(a, b, c, uvf(i, j), uvf(i + 1, j), uvf(i + 1, j + 1), Nrm[i][j], Nrm[i + 1][j], Nrm[i + 1][j + 1]);
      tri(a, c, d, uvf(i, j), uvf(i + 1, j + 1), uvf(i, j + 1), Nrm[i][j], Nrm[i + 1][j + 1], Nrm[i][j + 1]);
    }
  };
  /** add a stock geometry through a matrix; uv from planar projection or a swatch */
  const _m = new THREE.Matrix4(), _nm = new THREE.Matrix3();
  const addGeo = (geo, mat, uvMode) => {
    const gg = geo.index ? geo.toNonIndexed() : geo;
    gg.applyMatrix4(mat);
    const p = gg.attributes.position, n = gg.attributes.normal, u = gg.attributes.uv;
    for (let k = 0; k < p.count; k++) {
      BP.push(p.getX(k), p.getY(k), p.getZ(k)); BN.push(n.getX(k), n.getY(k), n.getZ(k));
      if (uvMode === 'proj') { const q = projUV(V3(p.getX(k), p.getY(k), p.getZ(k))); BU.push(q[0], q[1]); }
      else { const q = uvCell(uvMode, u.getX(k), u.getY(k)); BU.push(q[0], q[1]); }
    }
  };
  const onPanelMat = (px, py, h) => _m.makeBasis(NX, NT, NN).setPosition(onP(px, py, h));
  /** box sitting on the panel plane: centre px,py, size w × hgt, standing d proud of base */
  const pBox = (px, py, w, hgt, base, d, uvMode) => {
    addGeo(new THREE.BoxGeometry(w, hgt, d), onPanelMat(px, py, base + d / 2), uvMode);
  };
  /** thin strip between two points, its narrow edge toward the eye */
  const strip = (a, b, w0, w1, depth, sw) => {
    const dir = b.clone().sub(a).normalize(), mid = a.clone().add(b).multiplyScalar(0.5);
    const wd = dir.clone().cross(mid.clone().normalize()).normalize();
    const dd = wd.clone().cross(dir).normalize();
    if (dd.dot(mid) < 0) dd.negate();       // depth runs away from the eye
    const S = [];
    for (const [p, w] of [[a, w0], [b, w1]]) {
      S.push([
        p.clone().addScaledVector(wd, -w / 2).addScaledVector(dd, depth),
        p.clone().addScaledVector(wd, -w / 2),
        p.clone().addScaledVector(wd, w / 2),
        p.clone().addScaledVector(wd, w / 2).addScaledVector(dd, depth),
      ]);
    }
    sweep(S, (i, j) => uvCell(sw, i, j / 3));
  };

  // ── coaming: one sweep across the cockpit; top recedes along the sight line ──
  const COAM = 0.62, LR = 0.014;
  const lipZ = (x) => -0.600 + 0.17 * x * x, lipY = (x) => -0.236 - 0.075 * x * x;
  const PT = onP(0, PYT, 0);
  const coam = [];
  const NSEC = 41;
  for (let i = 0; i < NSEC; i++) {
    const t = i / (NSEC - 1), x = -COAM + 2 * COAM * t;
    const yL = lipY(x), zL = lipZ(x), yc = yL - LR, zc = zL - LR;
    const lt = V3(x, yL, zL - LR), far = lt.clone().multiplyScalar(1.45); far.y -= 0.012;
    const sec = [far, lt.clone().multiplyScalar(1.2).add(V3(0, -0.002, 0))];
    for (let k = 0; k <= 8; k++) {
      const ph = Math.PI * k / 8;
      sec.push(V3(x, yc + LR * Math.cos(ph), zc + LR * Math.sin(ph)));
    }
    sec.push(V3(x, yL - 2 * LR - 0.004, zc - 0.03), V3(x, PT.y, PT.z));
    coam.push(sec);
  }
  { const nj = coam[0].length;
    // v rows of the coaming strip: top 0..0.42, lip roll 0.42..0.72, underside beyond
    const vRow = (j) => j <= 1 ? j * 0.2 : j <= 10 ? 0.42 + (j - 2) / 8 * 0.3 : (j === 11 ? 0.8 : 0.98);
    sweep(coam, (i, j) => [i / (NSEC - 1), 1 - (288 + 1 + vRow(j) * 46) / AH]);
    void nj;
  }

  // ── panel face, side walls, sills ──
  quad(onP(-COAM, PYB), onP(COAM, PYB), onP(COAM, PYT), onP(-COAM, PYT), projUV);
  for (const s of [-1, 1]) {
    const x = s * COAM, zE = lipZ(COAM), yE = lipY(COAM);
    // the rail: the coaming's padded roll turned through 90° to run aft along the sill
    const zs = [zE - 0.004, -0.44, -0.24, 0.0, 0.35], S = [];
    for (const z of zs) {
      const yc = yE - LR + (z - zE) * 0.025, xc = s * (COAM + LR - 0.006);
      const sec = [V3(s * (COAM + 0.10), yc + LR - 0.006, z)];
      for (let k = 0; k <= 8; k++) {
        const ph = Math.PI * k / 8;
        sec.push(V3(xc - s * LR * Math.sin(ph), yc + LR * Math.cos(ph), z));
      }
      sec.push(V3(xc + s * 0.004, yc - LR - 0.035, z));
      S.push(sec);
    }
    const vS = (j) => j === 0 ? 0.2 : j <= 9 ? 0.42 + (j - 1) / 8 * 0.3 : 0.9;
    sweep(S, (i, j) => [0.15 + 0.7 * i / (zs.length - 1), 1 - (288 + 1 + vS(j) * 46) / AH]);
    // side wall under the rail, closing the tub down past the bottom of the frame
    const ys = yE - 2 * LR - 0.03;
    const wa = V3(x, -0.95, -0.85), wb = V3(x, -0.95, 0.35), wc = V3(x, ys + 0.009, 0.35),
      we = V3(x, ys, zE), wd = V3(x, -0.43, -0.85);
    const wu = (p) => uvCell(SW.WALL, (p.z + 0.85) / 1.2, (p.y + 0.95) / 0.7);
    tri(wa, wb, wc, wu(wa), wu(wb), wu(wc)); tri(wa, wc, we, wu(wa), wu(wc), wu(we));
    tri(wa, we, wd, wu(wa), wu(we), wu(wd));
  }

  // ── display bezels: raised rings, inner reveals, OSBs ──
  for (const s of [-1, 1]) {
    const x0 = s < 0 ? -MX1 : MX0, x1 = s < 0 ? -MX0 : MX1;
    const o = [x0 - BZ, MY0 - BZB, x1 + BZ, MY1 + BZ], n = [x0, MY0, x1, MY1];
    const P = (x, y, h) => onP(x, y, h);
    // front ring
    quad(P(o[0], o[1], BH), P(o[2], o[1], BH), P(n[2], n[1], BH), P(n[0], n[1], BH), projUV);
    quad(P(n[0], n[3], BH), P(n[2], n[3], BH), P(o[2], o[3], BH), P(o[0], o[3], BH), projUV);
    quad(P(o[0], o[1], BH), P(n[0], n[1], BH), P(n[0], n[3], BH), P(o[0], o[3], BH), projUV);
    quad(P(n[2], n[1], BH), P(o[2], o[1], BH), P(o[2], o[3], BH), P(n[2], n[3], BH), projUV);
    // outer walls
    const cu = cellUV(SW.BEZEL);
    quad(P(o[0], o[3], 0), P(o[2], o[3], 0), P(o[2], o[3], BH), P(o[0], o[3], BH), cu);
    quad(P(o[0], o[1], 0), P(o[0], o[3], 0), P(o[0], o[3], BH), P(o[0], o[1], BH), cu);
    quad(P(o[2], o[1], 0), P(o[2], o[3], 0), P(o[2], o[3], BH), P(o[2], o[1], BH), cu);
    // inner reveals down to the glass
    const cd = cellUV(SW.DARK);
    quad(P(n[0], n[3], SH), P(n[2], n[3], SH), P(n[2], n[3], BH), P(n[0], n[3], BH), cd);
    quad(P(n[0], n[1], SH), P(n[2], n[1], SH), P(n[2], n[1], BH), P(n[0], n[1], BH), cd);
    quad(P(n[0], n[1], SH), P(n[0], n[3], SH), P(n[0], n[3], BH), P(n[0], n[1], BH), cd);
    quad(P(n[2], n[1], SH), P(n[2], n[3], SH), P(n[2], n[3], BH), P(n[2], n[1], BH), cd);
  }
  for (const o of osbs) pBox(o[0], o[1], o[2], o[3], BH, 0.0045, 'proj');
  // UFCP block
  { const x0 = -UX, x1 = UX, y0 = PYB, y1 = UYT;
    quad(onP(x0, y0, UH), onP(x1, y0, UH), onP(x1, y1, UH), onP(x0, y1, UH), projUV);
    const cu = cellUV(SW.BLOCK);
    quad(onP(x0, y1, 0), onP(x1, y1, 0), onP(x1, y1, UH), onP(x0, y1, UH), cu);
    quad(onP(x0, y0, 0), onP(x0, y1, 0), onP(x0, y1, UH), onP(x0, y0, UH), cu);
    quad(onP(x1, y0, 0), onP(x1, y1, 0), onP(x1, y1, UH), onP(x1, y0, UH), cu);
  }
  // keypad keys as real caps (planar paint carries the numerals)
  for (let i = 0; i < 12; i++) {
    const kx = ((i % 3) - 1) * U_KDX / PS, ky = UYT - (U_KEY + Math.floor(i / 3) * U_KDY) / PS;
    pBox(kx, ky, U_KW / PS, U_KH / PS, UH, 0.0035, 'proj');
  }

  // ── HUD: projector housing on the coaming, single wide combiner, hair-thin frame ──
  const HZ = -0.632, HW = 0.118, HYT = -0.2275, HYB = -0.262;
  { const cu = cellUV(SW.HUD);
    // rear face, a lit chamfer, and the top running forward along the sight line
    const r0 = V3(-HW, HYB, HZ), r1 = V3(HW, HYB, HZ), r2 = V3(HW, HYT - 0.006, HZ), r3 = V3(-HW, HYT - 0.006, HZ);
    quad(r0, r1, r2, r3, cu);
    const c2 = V3(HW - 0.004, HYT, HZ - 0.008), c3 = V3(-HW + 0.004, HYT, HZ - 0.008);
    quad(r3, r2, c2, c3, cellUV(SW.ALU));
    const t2 = V3(HW - 0.01, -0.292, -0.80), t3 = V3(-HW + 0.01, -0.292, -0.80);
    quad(c3, c2, t2, t3, cellUV(SW.DARK));
  }
  // combiner geometry: base on the housing, leaning back toward the pilot
  const CB = { y: -0.232, z: -0.648, hw: 0.104 }, CT = { y: -0.080, z: -0.606, hw: 0.124 };
  for (const s of [-1, 1]) {
    strip(V3(s * (CB.hw + 0.002), CB.y - 0.01, CB.z), V3(s * (CT.hw + 0.002), CT.y, CT.z), 0.0042, 0.0034, 0.006, SW.FRAME);
  }
  strip(V3(-(CT.hw + 0.004), CT.y + 0.0015, CT.z), V3(CT.hw + 0.004, CT.y + 0.0015, CT.z), 0.0032, 0.0032, 0.005, SW.ALU);

  // ── windscreen posts: thin, rising from the coaming corners and leaning outward ──
  const BOW = false;
  const postTop = (s) => V3(s * 0.64, 0.24, -0.33);
  for (const s of [-1, 1]) {
    // base sits on the sight line just under the lip, so the post rises from behind it
    const base = V3(s * 0.56, -0.362, -0.80);
    strip(base, postTop(s), 0.0088, 0.0072, 0.010, SW.FRAME);
  }
  if (BOW) {                                 // the arch just brushes the top of the frame
    const a = postTop(-1), b = postTop(1), apex = V3(0, 0.318, -0.425);
    const ctrl = apex.clone().multiplyScalar(2).sub(a.clone().add(b).multiplyScalar(0.5));
    const NB = 16, pts = [];
    for (let i = 0; i <= NB; i++) {
      const t = i / NB, it = 1 - t;
      pts.push(V3(0, 0, 0).addScaledVector(a, it * it).addScaledVector(ctrl, 2 * it * t).addScaledVector(b, t * t));
    }
    for (let i = 0; i < NB; i++) strip(pts[i], pts[i + 1], 0.0075, 0.0075, 0.03, SW.FRAME);
  }

  // ── the merged body ──
  const bodyGeo = new THREE.BufferGeometry();
  bodyGeo.setAttribute('position', new THREE.Float32BufferAttribute(BP, 3));
  bodyGeo.setAttribute('normal', new THREE.Float32BufferAttribute(BN, 3));
  bodyGeo.setAttribute('uv', new THREE.Float32BufferAttribute(BU, 2));
  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: texA, roughness: 1, metalness: 1, roughnessMap: texO, metalnessMap: texO,
    bumpMap: texO, bumpScale: 1.2, emissive: 0xffffff, emissiveMap: texE, emissiveIntensity: 1.0,
    side: THREE.DoubleSide,
  });
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  g.add(body);

  // flood light tucked under the coaming lip: the panel reads at dusk and gets a gradient
  // Sky fill: the pass's hemisphere light treats the panel as a vertical wall (half sky,
  // half ground), but under a bubble canopy the panel sees mostly sky from above and
  // behind. A directional twin of that hemisphere, mirrored every frame (so it still
  // fades at dusk), lights it from there. Direction lives in the group: translation-free.
  const skyFill = new THREE.DirectionalLight(0xffffff, 0);
  skyFill.position.set(0, 0.85, 0.55); skyFill.target.position.set(0, 0, 0);
  g.add(skyFill, skyFill.target);
  const FILL_GAIN = 0.95;
  body.onBeforeRender = (r, scene) => {
    const ch = scene.children;
    for (let i = 0; i < ch.length; i++) {
      const o = ch[i];
      if (o.isHemisphereLight) { skyFill.color.copy(o.color); skyFill.intensity = o.intensity * FILL_GAIN; break; }
    }
  };
  const flood = new THREE.PointLight(0xfff0dc, 0.010, 0, 2);
  flood.position.set(0, -0.272, -0.625);
  g.add(flood);

  // ── live screens ──
  const MS = 512;
  const mkScreen = (s) => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = MS;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, MS, MS);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    const x0 = s < 0 ? -MX1 : MX0, x1 = s < 0 ? -MX0 : MX1;
    const geo = new THREE.PlaneGeometry(x1 - x0, MY1 - MY0);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
    mesh.matrixAutoUpdate = false;
    mesh.matrix.makeBasis(NX, NT, NN).setPosition(onP((x0 + x1) / 2, (MY0 + MY1) / 2, SH));
    g.add(mesh);
    return { canvas, ctx, tex };
  };
  const mfdL = mkScreen(-1), mfdR = mkScreen(1);
  // cover glass: additive, so it only ever adds a real sun glint and a faint sheen
  { const sh = document.createElement('canvas'); sh.width = sh.height = 64;
    const sc = sh.getContext('2d'), gr = sc.createLinearGradient(0, 0, 64, 64);
    gr.addColorStop(0, '#2a3036'); gr.addColorStop(0.35, '#0b0d10'); gr.addColorStop(0.5, '#1a1e22');
    gr.addColorStop(0.62, '#050607'); gr.addColorStop(1, '#000');
    sc.fillStyle = gr; sc.fillRect(0, 0, 64, 64);
    const st = mkTex(sh, true);
    const pos = [], uv = [];
    for (const s of [-1, 1]) {
      const x0 = s < 0 ? -MX1 : MX0, x1 = s < 0 ? -MX0 : MX1;
      const q = [onP(x0, MY0, SH + 0.0012), onP(x1, MY0, SH + 0.0012), onP(x1, MY1, SH + 0.0012), onP(x0, MY1, SH + 0.0012)];
      for (const k of [0, 1, 2, 0, 2, 3]) { pos.push(q[k].x, q[k].y, q[k].z); uv.push(k === 1 || k === 2 ? 1 : 0, k >= 2 ? 1 : 0); }
    }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    gg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    gg.computeVertexNormals();
    const glass = new THREE.Mesh(gg, new THREE.MeshStandardMaterial({
      color: 0x000000, roughness: 0.14, metalness: 0.0, emissive: 0xffffff, emissiveMap: st,
      emissiveIntensity: 0.35, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    glass.renderOrder = 2;
    g.add(glass);
  }

  // ── master caution lens: a dark lens whose legend lights (pass drives the emissive).
  // Separate day-paint and backlight maps, and no tone mapping, so the lit state is a
  // saturated red / amber that pops against the grey panel instead of a beige glow.
  const lens = (bg, ink, rim) => {
    const cv = document.createElement('canvas'); cv.width = 160; cv.height = 52;
    const c = cv.getContext('2d');
    c.fillStyle = bg; c.fillRect(0, 0, 160, 52);
    c.fillStyle = ink; c.font = 'bold 30px Arial, Helvetica, sans-serif'; c.textAlign = 'center';
    c.textBaseline = 'middle'; c.fillText('WARNING', 80, 28);
    c.strokeStyle = rim; c.lineWidth = 5; c.strokeRect(2.5, 2.5, 155, 47);
    return mkTex(cv, true);
  };
  const caution = new THREE.Mesh(new THREE.BoxGeometry(46 / PS, 15 / PS, 0.006),
    new THREE.MeshStandardMaterial({ color: 0xffffff, map: lens('#0a0505', '#24110f', '#000'),
      emissive: 0x000000, emissiveMap: lens('#3a3a3a', '#ffffff', '#000'),
      emissiveIntensity: 0, roughness: 0.25, metalness: 0.0, toneMapped: false }));
  caution.matrixAutoUpdate = false;
  caution.matrix.makeBasis(NX, NT, NN).setPosition(onP(0, UYT - U_LAMP / PS, UH + 0.003));
  g.add(caution);

  // ── combiner glass: barely-there green-gold veil, rims catch the light ──
  { const pos = [], col = [], FU = [0, 0.06, 0.25, 0.5, 0.75, 0.94, 1], FV = [0, 0.3, 0.6, 0.9, 0.963, 0.965, 1];
    const at = (fu, fv) => {
      const hw = CB.hw + (CT.hw - CB.hw) * fv;
      return V3((fu * 2 - 1) * hw, CB.y + (CT.y - CB.y) * fv, CB.z + (CT.z - CB.z) * fv);
    };
    const al = (fu, fv) => {
      const e = Math.max(Math.abs(fu * 2 - 1), Math.abs(fv * 2 - 1));
      return (fv >= 0.964 ? 0.55 : 0.05 + 0.10 * e * e * e * e);
    };
    for (let i = 0; i < FU.length - 1; i++) for (let j = 0; j < FV.length - 1; j++) {
      const c = [[FU[i], FV[j]], [FU[i + 1], FV[j]], [FU[i + 1], FV[j + 1]], [FU[i], FV[j + 1]]];
      for (const k of [0, 1, 2, 0, 2, 3]) {
        const p = at(c[k][0], c[k][1]); pos.push(p.x, p.y, p.z); col.push(1, 1, 1, al(c[k][0], c[k][1]));
      }
    }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    gg.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
    gg.computeVertexNormals();
    const m = new THREE.Mesh(gg, new THREE.MeshStandardMaterial({
      color: 0xb4f2d4, roughness: 0.06, metalness: 0.1, vertexColors: true, transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    m.renderOrder = 3; g.add(m);
  }

  // ── canopy: Su-57 gold film, almost clear ahead, warming toward the rims ──
  { const R = 2.2, geo = new THREE.SphereGeometry(R, 40, 20, Math.PI, Math.PI, 0.08, 1.98);
    const p = geo.attributes.position, col = new Float32Array(p.count * 4);
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k) / R, y = p.getY(k) / R, z = p.getZ(k) / R;
      const off = Math.acos(Math.min(1, Math.max(-1, -z)));          // angle off the boresight
      const f = Math.min(1, Math.max(0, (off - 0.30) / 1.05));
      const a = 0.006 + 0.19 * f * f * (3 - 2 * f) + 0.03 * Math.max(0, y);
      col[k * 4] = col[k * 4 + 1] = col[k * 4 + 2] = 1; col[k * 4 + 3] = a;
      void x;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 4));
    const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      color: 0xd9a645, roughness: 0.2, metalness: 0.0, vertexColors: true, transparent: true,
      depthWrite: false, side: THREE.BackSide }));
    m.renderOrder = 1; g.add(m);
  }

  // ════════════════════════ instruments ════════════════════════
  // Drawn in a fixed 512 space. Everything that is an object (gradients, dash arrays)
  // is built once here; the per-call code only issues canvas commands.
  const MONO = 'Menlo, Consolas, "DejaVu Sans Mono", monospace';
  const F_XL = 'bold 40px ' + MONO, F_L = 'bold 36px ' + MONO, F_M = 'bold 28px ' + MONO,
    F_S = 'bold 24px ' + MONO, F_XS = 'bold 23px ' + MONO;
  const D2R = Math.PI / 180, R2D = 180 / Math.PI;
  const DASH = [10, 7], NODASH = [];
  const pc = document.createElement('canvas').getContext('2d');
  const gSky = pc.createLinearGradient(0, -520, 0, 0);
  gSky.addColorStop(0, '#062a66'); gSky.addColorStop(0.7, '#1d63b8'); gSky.addColorStop(1, '#4f9be0');
  const gGnd = pc.createLinearGradient(0, 0, 0, 520);
  gGnd.addColorStop(0, '#8a5520'); gGnd.addColorStop(0.35, '#5e3812'); gGnd.addColorStop(1, '#2e1a08');
  const gTSD = pc.createRadialGradient(256, 392, 10, 256, 392, 420);
  gTSD.addColorStop(0, '#0a1a24'); gTSD.addColorStop(1, '#02060a');
  const gVig = pc.createRadialGradient(256, 256, 170, 256, 256, 380);
  gVig.addColorStop(0, 'rgba(0,0,0,0)'); gVig.addColorStop(1, 'rgba(0,0,0,0.42)');
  const RANGES = [0.125, 0.25, 0.5, 1, 2, 4];
  let rIdx = 3;                              // auto-range, with hysteresis between steps
  const CARD = ['N', '03', '06', 'E', '12', '15', 'S', '21', '24', 'W', '30', '33'];
  const pad3 = (n) => (n < 10 ? '00' : n < 100 ? '0' : '') + n;

  function frame(c, w) { c.setTransform(w / 512, 0, 0, w / 512, 0, 0); c.lineCap = 'butt'; c.lineJoin = 'miter'; }
  function pill(c, x, y, w, h, label, f, on, col) {
    c.fillStyle = on ? col : '#1a222a'; c.fillRect(x, y, w, h);
    if (f > 0 && f < 1) { c.fillStyle = col; c.globalAlpha = 0.45; c.fillRect(x, y, w * f, h); c.globalAlpha = 1; }
    c.strokeStyle = on ? col : '#55606a'; c.lineWidth = 2; c.strokeRect(x + 1, y + 1, w - 2, h - 2);
    c.fillStyle = on ? '#04080c' : '#c8d2da'; c.font = F_S; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(label, x + w / 2, y + h / 2 + 1);
  }

  function drawPFD(c, w, h, d) {
    frame(c, w);
    const cx = 256, cy = 262, PPD = 7.0;
    const pd = d.pitch * R2D;
    // ── attitude: full-bleed sky/ground, rotated by the TRUE bank ──
    c.save();
    c.beginPath(); c.rect(0, 48, 512, 404); c.clip();
    c.translate(cx, cy); c.rotate(-d.bank); c.translate(0, pd * PPD);
    c.fillStyle = gSky; c.fillRect(-700, -1500, 1400, 1500);
    c.fillStyle = gGnd; c.fillRect(-700, 0, 1400, 1500);
    c.fillStyle = '#ffffff'; c.fillRect(-700, -2, 1400, 4);
    c.strokeStyle = '#ffffff'; c.fillStyle = '#ffffff'; c.lineWidth = 3;
    c.font = F_XS; c.textBaseline = 'middle';
    const p0 = Math.round(pd / 5) * 5;
    for (let k = -5; k <= 5; k++) {
      const deg = p0 + k * 5;
      if (deg === 0 || deg < -90 || deg > 90) continue;
      const y = -deg * PPD, major = deg % 10 === 0, hw = major ? 60 : 28;
      c.beginPath();
      if (deg < 0 && major) {                       // dive bars dashed, like the real thing
        c.setLineDash(DASH); c.moveTo(-hw, y); c.lineTo(-16, y); c.moveTo(16, y); c.lineTo(hw, y);
      } else { c.moveTo(-hw, y); c.lineTo(hw, y); }
      c.stroke(); c.setLineDash(NODASH);
      if (major) {
        const t = String(deg < 0 ? -deg : deg);
        c.textAlign = 'right'; c.fillText(t, -hw - 6, y);
        c.textAlign = 'left'; c.fillText(t, hw + 6, y);
      }
    }
    c.restore();
    // ── bank scale (fixed) and sky pointer (rotates with the horizon) ──
    const RB = 150;
    c.strokeStyle = '#ffffff'; c.lineWidth = 3;
    c.beginPath(); c.arc(cx, cy, RB, -Math.PI / 2 - 60 * D2R, -Math.PI / 2 + 60 * D2R); c.stroke();
    for (let k = -6; k <= 6; k++) {
      const a = k * 10;
      if (a !== 0 && Math.abs(a) !== 10 && Math.abs(a) !== 20 && Math.abs(a) !== 30 && Math.abs(a) !== 60) continue;
      const len = (Math.abs(a) === 30 || Math.abs(a) === 60) ? 20 : 11;
      const s = Math.sin(a * D2R), co = -Math.cos(a * D2R);
      c.beginPath(); c.moveTo(cx + s * RB, cy + co * RB); c.lineTo(cx + s * (RB + len), cy + co * (RB + len)); c.stroke();
    }
    for (let a = -45; a <= 45; a += 90) {
      const s = Math.sin(a * D2R), co = -Math.cos(a * D2R);
      c.beginPath(); c.arc(cx + s * (RB + 8), cy + co * (RB + 8), 3.5, 0, 7); c.fillStyle = '#fff'; c.fill();
    }
    c.fillStyle = '#ffffff';                         // zero index
    c.beginPath(); c.moveTo(cx, cy - RB - 2); c.lineTo(cx - 10, cy - RB - 18); c.lineTo(cx + 10, cy - RB - 18); c.closePath(); c.fill();
    c.save(); c.translate(cx, cy); c.rotate(-d.bank);
    c.fillStyle = '#ffd400'; c.strokeStyle = '#000'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(0, -RB + 3); c.lineTo(-12, -RB + 22); c.lineTo(12, -RB + 22); c.closePath(); c.fill(); c.stroke();
    c.restore();
    // ── own-ship symbol ──
    c.fillStyle = '#ffd400'; c.strokeStyle = '#000000'; c.lineWidth = 2.5;
    c.beginPath(); c.moveTo(cx - 118, cy - 5); c.lineTo(cx - 44, cy - 5); c.lineTo(cx - 44, cy + 20);
    c.lineTo(cx - 54, cy + 20); c.lineTo(cx - 54, cy + 5); c.lineTo(cx - 118, cy + 5); c.closePath(); c.fill(); c.stroke();
    c.beginPath(); c.moveTo(cx + 118, cy - 5); c.lineTo(cx + 44, cy - 5); c.lineTo(cx + 44, cy + 20);
    c.lineTo(cx + 54, cy + 20); c.lineTo(cx + 54, cy + 5); c.lineTo(cx + 118, cy + 5); c.closePath(); c.fill(); c.stroke();
    c.fillRect(cx - 6, cy - 6, 12, 12); c.strokeRect(cx - 6, cy - 6, 12, 12);
    // bank readout under the index
    const bd = Math.round(Math.abs(d.bank) * R2D);
    c.fillStyle = 'rgba(0,0,0,0.55)'; c.fillRect(cx - 44, 58, 88, 32);
    c.fillStyle = '#ffffff'; c.font = F_S; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(bd < 1 ? 'WL' : (d.bank > 0 ? 'R ' : 'L ') + bd, cx, 75);

    // ── speed tape (left) ──
    const TW = 98, KPX = 0.8;
    c.fillStyle = 'rgba(4,10,18,0.62)'; c.fillRect(0, 48, TW, 404);
    c.save(); c.beginPath(); c.rect(0, 48, TW, 404); c.clip();
    c.strokeStyle = '#e8eef2'; c.fillStyle = '#e8eef2'; c.lineWidth = 3; c.font = F_XS;
    c.textAlign = 'right'; c.textBaseline = 'middle';
    const s0 = Math.floor((d.spd - 260) / 20) * 20;
    for (let v = s0; v <= d.spd + 260; v += 20) {
      if (v < 0) continue;
      const y = cy - (v - d.spd) * KPX, major = v % 100 === 0;
      c.beginPath(); c.moveTo(TW, y); c.lineTo(TW - (major ? 18 : 10), y); c.stroke();
      if (major) c.fillText(String(v), TW - 22, y);
    }
    c.restore();
    c.fillStyle = '#000'; c.strokeStyle = d.boost > 0.05 ? '#ff9a1f' : '#ffffff'; c.lineWidth = 3;
    c.beginPath(); c.moveTo(2, cy - 25); c.lineTo(TW - 6, cy - 25); c.lineTo(TW - 6, cy - 10); c.lineTo(TW + 6, cy);
    c.lineTo(TW - 6, cy + 10); c.lineTo(TW - 6, cy + 25); c.lineTo(2, cy + 25); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#ffffff'; c.font = d.spd >= 1000 ? F_M : F_L; c.textAlign = 'right'; c.fillText(String(d.spd), TW - 10, cy + 2);
    c.fillStyle = 'rgba(4,10,18,0.92)'; c.fillRect(0, 48, TW, 32); c.fillRect(0, 424, TW, 28);
    c.fillStyle = '#9fdcff'; c.font = F_XS; c.textAlign = 'center'; c.fillText('KM/H', TW / 2, 440);
    c.fillStyle = d.mach >= 1 ? '#ffb347' : '#9fdcff'; c.fillText('M ' + d.mach.toFixed(2), TW / 2, 65);

    // ── altitude tape (right) ──
    const AX = 512 - TW - 4, FPX = 0.2;
    c.fillStyle = 'rgba(4,10,18,0.62)'; c.fillRect(AX, 48, 512 - AX, 404);
    c.save(); c.beginPath(); c.rect(AX, 48, 512 - AX, 404); c.clip();
    c.strokeStyle = '#e8eef2'; c.fillStyle = '#e8eef2'; c.lineWidth = 3; c.font = F_XS;
    c.textAlign = 'left'; c.textBaseline = 'middle';
    const a0 = Math.floor((d.alt - 1100) / 100) * 100;
    for (let v = a0; v <= d.alt + 1100; v += 100) {
      if (v < 0) continue;
      const y = cy - (v - d.alt) * FPX, major = v % 500 === 0;
      c.beginPath(); c.moveTo(AX, y); c.lineTo(AX + (major ? 18 : 10), y); c.stroke();
      if (major) c.fillText(String(v), AX + 22, y);
    }
    // ground: hatched below zero
    const gy = cy + d.alt * FPX;
    if (gy < 452) { c.fillStyle = 'rgba(160,90,30,0.55)'; c.fillRect(AX, gy, 512 - AX, 452 - gy); }
    c.restore();
    c.fillStyle = '#000'; c.strokeStyle = '#ffffff'; c.lineWidth = 3;
    c.beginPath(); c.moveTo(510, cy - 25); c.lineTo(AX + 6, cy - 25); c.lineTo(AX + 6, cy - 10); c.lineTo(AX - 6, cy);
    c.lineTo(AX + 6, cy + 10); c.lineTo(AX + 6, cy + 25); c.lineTo(510, cy + 25); c.closePath(); c.fill(); c.stroke();
    c.fillStyle = '#ffffff'; c.font = d.alt >= 10000 ? F_M : F_L; c.textAlign = 'right';
    c.fillText(String(d.alt), 504, cy + 2);
    c.fillStyle = '#9fdcff'; c.font = F_XS; c.textAlign = 'center'; c.fillText('FT', AX + (512 - AX) / 2, 440);

    // ── heading tape (bottom) ──
    const HY = 452, hd = d.heading * R2D, HPX = 4.2;
    c.fillStyle = '#060b12'; c.fillRect(0, HY, 512, 60);
    c.strokeStyle = '#e8eef2'; c.fillStyle = '#e8eef2'; c.lineWidth = 3; c.font = F_XS;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    const h0 = Math.floor((hd - 64) / 5) * 5;
    for (let v = h0; v <= hd + 64; v += 5) {
      const x = cx + (v - hd) * HPX, vv = ((v % 360) + 360) % 360;
      const major = vv % 30 === 0, mid = vv % 10 === 0;
      c.beginPath(); c.moveTo(x, HY); c.lineTo(x, HY + (major ? 16 : mid ? 11 : 6)); c.stroke();
      if (major) { c.fillStyle = vv % 90 === 0 ? '#7fe0ff' : '#e8eef2'; c.fillText(CARD[vv / 30], x, HY + 34); c.fillStyle = '#e8eef2'; }
    }
    const hdi = Math.round(hd) % 360;
    c.fillStyle = '#000'; c.strokeStyle = '#ffffff'; c.lineWidth = 3;
    c.fillRect(cx - 46, HY - 30, 92, 38); c.strokeRect(cx - 46, HY - 30, 92, 38);
    c.fillStyle = '#ffffff'; c.font = F_L; c.fillText(pad3(hdi), cx, HY - 10);

    // ── status row: afterburner, missile, J-turn ──
    c.fillStyle = '#05090e'; c.fillRect(0, 0, 512, 48);
    pill(c, 4, 6, 160, 36, d.boost > 0.05 ? 'A/B ' + Math.round(d.boost * 100) : 'A/B', d.boost, d.boost > 0.05, '#ff9a1f');
    pill(c, 176, 6, 160, 36, d.msl >= 1 ? 'MSL RDY' : 'MSL ' + Math.round(d.msl * 100), d.msl, d.msl >= 1, '#3dff8a');
    pill(c, 348, 6, 160, 36, d.jt >= 1 ? 'J-TRN RDY' : 'J-TRN', d.jt, d.jt >= 1, '#45d4ff');
    c.fillStyle = gVig; c.fillRect(0, 0, 512, 512);
    c.setTransform(1, 0, 0, 1, 0, 0);
  }

  function drawTSD(c, w, h, d) {
    frame(c, w);
    const cx = 256, cy = 392, R = 320, t = performance.now();
    let far = 0;
    for (let i = 0; i < d.nTargets; i++) { const q = d.targets[i]; const r = Math.hypot(q.x, q.z); if (r > far) far = r; }
    while (rIdx < RANGES.length - 1 && far > d.range * RANGES[rIdx] * 0.94) rIdx++;
    while (rIdx > 0 && far < d.range * RANGES[rIdx - 1] * 0.78) rIdx--;
    const rng = d.range * RANGES[rIdx];
    const flash = (t % 520) < 300;
    c.fillStyle = gTSD; c.fillRect(0, 0, 512, 512);
    c.save(); c.beginPath(); c.rect(0, 48, 512, 404); c.clip();
    // compass rose on the outer ring, heading-up
    c.strokeStyle = 'rgba(110,200,255,0.30)'; c.lineWidth = 2;
    for (let k = 1; k <= 3; k++) { c.beginPath(); c.arc(cx, cy, R * k / 3, 0, 7); c.stroke(); }
    c.beginPath();
    for (let k = -2; k <= 2; k++) {
      if (k === 0) continue;
      const a = k * 30 * D2R; c.moveTo(cx, cy); c.lineTo(cx + Math.sin(a) * R, cy - Math.cos(a) * R);
    }
    c.stroke();
    c.strokeStyle = 'rgba(150,220,255,0.75)'; c.lineWidth = 2.5;
    c.fillStyle = 'rgba(170,225,255,0.95)'; c.font = F_XS; c.textAlign = 'center'; c.textBaseline = 'middle';
    for (let k = 0; k < 36; k++) {
      const a = k * 10 * D2R - d.heading, s = Math.sin(a), co = -Math.cos(a);
      const L = k % 3 === 0 ? 16 : 8;
      c.beginPath(); c.moveTo(cx + s * R, cy + co * R); c.lineTo(cx + s * (R - L), cy + co * (R - L)); c.stroke();
      if (k % 3 === 0) c.fillText(CARD[k / 3], cx + s * (R - 32), cy + co * (R - 32));
    }
    // range labels on the rings
    c.fillStyle = 'rgba(140,200,240,0.8)'; c.font = F_XS; c.textAlign = 'left';
    const rk = rng / 1000;
    const dp = rk < 1 ? 2 : 1;
    c.fillText((rk / 3).toFixed(dp), cx + 8, cy - R / 3 + 14);
    c.fillText((rk * 2 / 3).toFixed(dp), cx + 8, cy - R * 2 / 3 + 14);
    // contacts
    const sc = R / rng;
    let lx = -1, ly = -1;
    for (let i = 0; i < d.nTargets; i++) {
      const tg = d.targets[i];
      let x = tg.x * sc, y = -tg.z * sc;
      const r = Math.hypot(x, y); let off = false;
      if (r > R - 6) { x *= (R - 6) / r; y *= (R - 6) / r; off = true; }
      x += cx; y += cy;
      if (y < 56 || y > 448 || x < 8 || x > 504) { off = true; x = Math.min(504, Math.max(8, x)); y = Math.min(448, Math.max(56, y)); }
      const locked = tg.id === d.lockId;
      if (tg.kind === 'hardpoint') {
        c.fillStyle = off ? '#5a3e00' : '#ffb000'; c.strokeStyle = '#1a0e00'; c.lineWidth = 2;
        c.fillRect(x - 11, y - 11, 22, 22); c.strokeRect(x - 11, y - 11, 22, 22);
        c.fillStyle = '#1a0e00'; c.fillRect(x - 4, y - 4, 8, 8);
      } else {
        c.fillStyle = off ? '#5a1410' : '#ff3b30'; c.strokeStyle = off ? '#ff3b30' : '#ffffff'; c.lineWidth = 2;
        c.beginPath(); c.moveTo(x, y - 15); c.lineTo(x + 13, y); c.lineTo(x, y + 15); c.lineTo(x - 13, y); c.closePath();
        c.fill(); c.stroke();
      }
      // relative height cue
      if (!off && (tg.y > 40 || tg.y < -40)) {
        c.fillStyle = '#ffffff'; c.beginPath();
        if (tg.y > 0) { c.moveTo(x + 16, y - 6); c.lineTo(x + 24, y - 18); c.lineTo(x + 32, y - 6); }
        else { c.moveTo(x + 16, y + 6); c.lineTo(x + 24, y + 18); c.lineTo(x + 32, y + 6); }
        c.closePath(); c.fill();
      }
      if (locked) { lx = x; ly = y; }
    }
    // lock: line from own-ship, a box (dashed while soft, solid + pulsing once hard)
    if (lx >= 0) {
      c.strokeStyle = '#ffffff'; c.lineWidth = 3;
      if (!d.lockHard) c.setLineDash(DASH);
      c.beginPath(); c.moveTo(cx, cy - 18); c.lineTo(lx, ly); c.stroke();
      const bs = d.lockHard ? (flash ? 26 : 23) : 24;
      c.lineWidth = 4; c.strokeStyle = d.lockHard ? '#ffffff' : '#ffe14d';
      c.strokeRect(lx - bs, ly - bs, bs * 2, bs * 2); c.setLineDash(NODASH);
      c.fillStyle = d.lockHard ? '#ffffff' : '#ffe14d'; c.font = F_XS; c.textAlign = 'center';
      c.fillText(d.lockHard ? 'LOCK' : 'TRK', lx, ly - bs - 13 < 62 ? ly + bs + 14 : ly - bs - 13);
    }
    // own-ship
    c.fillStyle = '#e9f6ff'; c.strokeStyle = '#000'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(cx, cy - 20); c.lineTo(cx + 5, cy - 6); c.lineTo(cx + 18, cy + 4); c.lineTo(cx + 5, cy + 4);
    c.lineTo(cx + 7, cy + 14); c.lineTo(cx - 7, cy + 14); c.lineTo(cx - 5, cy + 4); c.lineTo(cx - 18, cy + 4);
    c.lineTo(cx - 5, cy - 6); c.closePath(); c.fill(); c.stroke();
    c.restore();
    // ── top bar ──
    c.fillStyle = '#05090e'; c.fillRect(0, 0, 512, 48);
    c.fillStyle = '#45d4ff'; c.font = F_M; c.textAlign = 'left'; c.textBaseline = 'middle';
    c.fillText('TSD', 12, 25);
    c.fillStyle = '#e8eef2'; c.textAlign = 'center'; c.fillText('WAVE ' + d.wave, 256, 25);
    c.textAlign = 'right'; c.fillStyle = '#9fdcff'; c.font = F_S;
    c.fillText('TGT ' + d.nTargets, 490, 25);
    c.fillStyle = 'rgba(140,200,240,0.85)'; c.font = F_XS; c.textAlign = 'left';
    c.fillText('RNG ' + rk.toFixed(rk < 1 ? 2 : 1) + 'K', 10, 70);
    // ── bottom bar: hull + flares ──
    c.fillStyle = '#05090e'; c.fillRect(0, 452, 512, 60);
    const hp = d.hull, hc = hp > 0.6 ? '#3dff8a' : hp > 0.35 ? '#ffb000' : '#ff3b30';
    c.fillStyle = '#c8d2da'; c.font = F_S; c.textAlign = 'left'; c.fillText('HULL', 10, 482);
    c.strokeStyle = '#55606a'; c.lineWidth = 2; c.strokeRect(78, 470, 184, 24);
    c.fillStyle = hc; c.fillRect(81, 473, 178 * hp, 18);
    c.fillStyle = '#c8d2da'; c.fillText('FLR', 284, 482);
    for (let i = 0; i < d.maxFlares && i < 8; i++) {
      const x = 352 + i * 28;
      c.beginPath(); c.moveTo(x, 470); c.lineTo(x + 11, 482); c.lineTo(x, 494); c.lineTo(x - 11, 482); c.closePath();
      if (i < d.flares) { c.fillStyle = '#ffe14d'; c.fill(); } else { c.strokeStyle = '#55606a'; c.stroke(); }
    }
    // ── missile inbound: flashing border and banner ──
    if (d.incoming > 0) {
      if (flash) { c.strokeStyle = '#ff2a1a'; c.lineWidth = 12; c.strokeRect(6, 6, 500, 500); }
      c.fillStyle = flash ? '#ff2a1a' : '#5a0a06'; c.fillRect(96, 60, 320, 52);
      c.strokeStyle = '#ffffff'; c.lineWidth = 3; c.strokeRect(96, 60, 320, 52);
      c.fillStyle = '#ffffff'; c.font = F_L; c.textAlign = 'center';
      c.fillText(d.incoming > 1 ? 'MISSILE x' + d.incoming : 'MISSILE', 256, 87);
    }
    c.fillStyle = gVig; c.fillRect(0, 0, 512, 512);
    c.setTransform(1, 0, 0, 1, 0, 0);
  }

  return { group: g, mfdL, mfdR, caution, drawPFD, drawTSD };
}

export {
  createCockpit,
};
