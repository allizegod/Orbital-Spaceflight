/**
 * game.js — Flight scene, camera, HUD, particles, and game loop
 *
 * Manages:
 *   - Scene switching (builder ↔ flight)
 *   - Camera that follows the rocket with smooth interpolation
 *   - Sky → space gradient based on altitude
 *   - Planet surface rendering
 *   - HUD: altitude, velocity, fuel, orbital info
 *   - Particle exhaust system
 *   - Screen shake
 *   - Input (throttle, staging, time warp)
 *   - Orbital trajectory overlay
 */

'use strict';

// ─── Particle system ──────────────────────────────────────────────────────────

// ── Particle: used only for smoke/steam/sparks trailing behind plume ──────────
class Particle {
  constructor(x, y, vx, vy, life, size, color, type = 'smoke') {
    this.x = x; this.y = y; this.vx = vx; this.vy = vy;
    this.life = life; this.maxLife = life; this.size = size;
    this.color = color; this.type = type;
  }
  update(dt) {
    this.x += this.vx * dt; this.y += this.vy * dt;
    if (this.type === 'smoke') {
      this.vx *= Math.pow(0.4, dt); this.vy *= Math.pow(0.4, dt);
      this.size += dt * 22;
    } else if (this.type === 'spark') {
      this.vy += 180 * dt; this.vx *= Math.pow(0.9, dt);
    }
    this.life -= dt;
  }
  get alpha() { return Math.max(0, this.life / this.maxLife); }
}

// ── EngineFlame: renders a physically-inspired rocket engine plume ────────────
// Consists of:
//   1. Geometry-based plume cone (no particles) — drawn directly each frame
//   2. Mach shock diamonds along centreline
//   3. Particle smoke trail that persists
class EngineFlame {
  constructor() {
    // Smoke particles trailing behind
    this.smokeParticles = [];
    // Time accumulator for smoke emission
    this._smokeTimer = 0;
    // Flicker noise
    this._noise = 0;
    this._noiseTarget = 0;
  }

  /**
   * Call each frame while engines are firing.
   * nozzleX/Y: screen position of nozzle exit
   * exhaustAngle: direction exhaust travels (rad, 0 = downward in world = +Y screen)
   * thrustRatio: 0-1 (current thrust / max thrust)
   * camScale: pixels per metre (for sizing)
   * dt: seconds
   */
  update(nx, ny, exhaustAngle, thrustRatio, camScale, dt) {
    // Smoothly jitter noise for flickering
    this._noiseTimer = (this._noiseTimer || 0) + dt;
    if (this._noiseTimer > 0.04) {
      this._noiseTarget = (Math.random() - 0.5) * 0.12;
      this._noiseTimer = 0;
    }
    this._noise += (this._noiseTarget - this._noise) * 0.3;

    // Emit smoke behind the plume
    this._smokeTimer += dt;
    const smokeRate = 0.06 * thrustRatio;
    while (this._smokeTimer > smokeRate) {
      this._smokeTimer -= smokeRate;
      const spread = (Math.random() - 0.5) * 0.4;
      const spd    = 40 + Math.random() * 80;
      const ax     = Math.cos(exhaustAngle + spread) * spd;
      const ay     = Math.sin(exhaustAngle + spread) * spd;
      const g      = 90 + Math.floor(Math.random() * 80);
      this.smokeParticles.push(new Particle(nx, ny, ax, ay,
        0.8 + Math.random() * 1.2, 8 + Math.random() * 14,
        `rgba(${g},${g},${g},1)`, 'smoke'));
    }

    for (const p of this.smokeParticles) p.update(dt);
    this.smokeParticles = this.smokeParticles.filter(p => p.life > 0);
  }

  /**
   * Draw the engine flame.
   * Renders a multi-layer geometry plume in screen space.
   * exhaustAngle: radians, direction exhaust travels.
   *   0 = +X screen, PI/2 = +Y screen (downward for upright rocket).
   */
  draw(ctx, nx, ny, exhaustAngle, thrustRatio, camScale) {
    if (thrustRatio <= 0) return;

    const t = thrustRatio;
    // Plume length in screen pixels — scales with zoom and thrust
    const plumeLen  = Math.max(18, (120 + t * 180) * Math.min(1, camScale / 0.15));
    // Nozzle exit width
    const nozzleW   = Math.max(4, 18 * Math.min(1, camScale / 0.15));
    // Plume widens then tapers — half-angle at widest
    const halfAngle = 0.13 + t * 0.08 + this._noise;

    // Unit vectors along / perpendicular to exhaust direction
    const ex = Math.cos(exhaustAngle);
    const ey = Math.sin(exhaustAngle);
    const px = -ey, py = ex;  // perpendicular

    // ── 1. Outer glow (soft wide cone) ────────────────────────────────
    ctx.save();
    const glowLen = plumeLen * 1.4;
    const glowW   = nozzleW * (3.5 + t);
    const glowGrad = ctx.createRadialGradient(
      nx, ny, 0,
      nx + ex * glowLen * 0.4, ny + ey * glowLen * 0.4, glowLen * 0.9
    );
    glowGrad.addColorStop(0,   `rgba(255,180,60,${0.25 * t})`);
    glowGrad.addColorStop(0.4, `rgba(255,100,20,${0.12 * t})`);
    glowGrad.addColorStop(1,   'rgba(255,60,0,0)');
    // Draw wide ellipse for ambient glow
    ctx.beginPath();
    ctx.ellipse(
      nx + ex * glowLen * 0.45,
      ny + ey * glowLen * 0.45,
      glowLen * 0.5, glowW * 0.6,
      exhaustAngle, 0, Math.PI * 2
    );
    ctx.fillStyle = glowGrad;
    ctx.fill();
    ctx.restore();

    // ── 2. Main plume cone ────────────────────────────────────────────
    // We draw the plume as a tapered polygon:
    //   - Widens to max at ~30% length, then tapers back
    //   Left/right edges are bezier curves for organic look.
    const midLen  = plumeLen * 0.3;
    const midW    = nozzleW * (2.2 + t * 1.2) / 2;
    const tipW    = nozzleW * 0.15;

    // Key points (in local coords along exhaust axis)
    // Nozzle exit left/right
    const NL = [nx - px * nozzleW / 2, ny - py * nozzleW / 2];
    const NR = [nx + px * nozzleW / 2, ny + py * nozzleW / 2];
    // Mid widest left/right
    const ML = [nx + ex * midLen - px * midW, ny + ey * midLen - py * midW];
    const MR = [nx + ex * midLen + px * midW, ny + ey * midLen + py * midW];
    // Tip
    const TIP = [nx + ex * plumeLen, ny + ey * plumeLen];

    // Flame gradient along plume axis
    const fGrad = ctx.createLinearGradient(nx, ny, TIP[0], TIP[1]);
    fGrad.addColorStop(0,    `rgba(255,255,220,${0.98 * t})`);  // near-white hot at nozzle
    fGrad.addColorStop(0.08, `rgba(255,230,100,${0.95 * t})`);  // yellow
    fGrad.addColorStop(0.25, `rgba(255,140,30,${0.9 * t})`);    // orange
    fGrad.addColorStop(0.55, `rgba(255,60,10,${0.7 * t})`);     // red-orange
    fGrad.addColorStop(0.8,  `rgba(180,30,0,${0.35 * t})`);     // dark red
    fGrad.addColorStop(1,    'rgba(80,10,0,0)');                  // transparent tip

    ctx.beginPath();
    ctx.moveTo(NL[0], NL[1]);
    ctx.quadraticCurveTo(ML[0], ML[1], TIP[0], TIP[1]);
    ctx.quadraticCurveTo(MR[0], MR[1], NR[0], NR[1]);
    ctx.closePath();
    ctx.fillStyle = fGrad;
    ctx.fill();

    // ── 3. Hot core (thin bright centre strip) ─────────────────────────
    const coreW   = nozzleW * 0.25;
    const coreLen = plumeLen * 0.65;
    const cGrad   = ctx.createLinearGradient(nx, ny, nx + ex * coreLen, ny + ey * coreLen);
    cGrad.addColorStop(0,    `rgba(255,255,255,${0.95 * t})`);
    cGrad.addColorStop(0.3,  `rgba(255,240,180,${0.85 * t})`);
    cGrad.addColorStop(0.7,  `rgba(255,180,60,${0.4 * t})`);
    cGrad.addColorStop(1,    'rgba(255,100,0,0)');

    ctx.beginPath();
    ctx.moveTo(nx - px * coreW, ny - py * coreW);
    ctx.lineTo(nx + px * coreW, ny + py * coreW);
    ctx.lineTo(nx + ex * coreLen + px * coreW * 0.1, ny + ey * coreLen + py * coreW * 0.1);
    ctx.lineTo(nx + ex * coreLen - px * coreW * 0.1, ny + ey * coreLen - py * coreW * 0.1);
    ctx.closePath();
    ctx.fillStyle = cGrad;
    ctx.fill();

    // ── 4. Mach shock diamonds ─────────────────────────────────────────
    // Alternating bright/dark bands along centreline inside plume
    const numDiamonds = 4;
    const diamondSpacing = plumeLen * 0.16;
    const startOffset    = plumeLen * 0.05;
    for (let i = 0; i < numDiamonds; i++) {
      const dist  = startOffset + i * diamondSpacing;
      if (dist > plumeLen * 0.75) break;
      const frac  = dist / plumeLen;
      const dW    = nozzleW * (1.1 - frac * 0.9) * 0.6;
      const dH    = diamondSpacing * 0.35;
      const cx    = nx + ex * dist;
      const cy    = ny + ey * dist;
      const alpha = (1 - frac) * 0.5 * t;

      // Bright diamond ring
      ctx.beginPath();
      ctx.ellipse(cx, cy, dW * 0.5, dH * 0.4, exhaustAngle, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,240,200,${alpha * 0.6})`;
      ctx.fill();

      // Dark node (compression)
      ctx.beginPath();
      ctx.ellipse(cx + ex * dH * 0.5, cy + ey * dH * 0.5,
                  dW * 0.25, dH * 0.2, exhaustAngle, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(200,80,0,${alpha * 0.4})`;
      ctx.fill();
    }

    // ── 5. Smoke particles ─────────────────────────────────────────────
    for (const p of this.smokeParticles) {
      ctx.globalAlpha = p.alpha * 0.28;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(1, p.size), 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // ── 6. Sparks (occasional) ─────────────────────────────────────────
    if (Math.random() < 0.25 * t) {
      const sparkDist  = Math.random() * plumeLen * 0.5;
      const sparkSpread = (Math.random() - 0.5) * nozzleW * 0.8;
      const sx = nx + ex * sparkDist + px * sparkSpread;
      const sy = ny + ey * sparkDist + py * sparkSpread;
      ctx.globalAlpha = 0.8 * t;
      ctx.beginPath();
      ctx.arc(sx, sy, Math.random() * 1.5 + 0.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffa0';
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }
}

// Backwards-compatible thin wrapper so existing code that calls
// ParticleSystem still works (we now delegate to EngineFlame)
class ParticleSystem {
  constructor() {
    this.flame = new EngineFlame();
    // Legacy particles array kept for compatibility
    this.particles = [];
  }
  // Called from _update with world coords
  emitExhaust(wx, wy, rocketAngle, thrustN, dt) {
    // Convert to screen coords is done at draw time — store state
    this._lastWX = wx; this._lastWY = wy;
    this._lastAngle = rocketAngle; this._lastThrust = thrustN;
    this._lastDt    = dt;
    this._hasData   = true;
  }
  update(dt) {
    // Smoke update handled inside EngineFlame.update which is called from draw
  }
  // Called from FlightScene._draw — ctx is in raw screen space
  // We pass camera so we can project world -> screen
  draw(ctx, cam, thrustRatio) {
    if (!this._hasData || !cam) return;
    const { sx: nx, sy: ny } = cam.worldToScreen(this._lastWX, this._lastWY);
    // exhaustAngle: exhaust goes OPPOSITE to rocket nose.
    // Rocket angle 0 = nose pointing up (+Y world) = nose down in screen.
    // Exhaust travels downward in world = +Y screen.
    // Screen: +Y is DOWN. Rocket pointing up = nose at top of screen.
    // Exhaust goes down in screen space.
    // angle=0 means nose up → exhaust at PI/2 screen angle (downward = +Y screen)
    const exhaustAngle = -this._lastAngle + Math.PI / 2;
    const tr = Math.min(1, this._lastThrust / 845_000);
    this.flame.update(nx, ny, exhaustAngle, tr, cam.scale, this._lastDt);
    this.flame.draw(ctx, nx, ny, exhaustAngle, tr, cam.scale);
  }
}

// ─── Camera ───────────────────────────────────────────────────────────────────

class Camera {
  constructor(canvas) {
    this.canvas    = canvas;
    this.x         = 0;    // world position the camera is centred on
    this.y         = 0;
    this.scale     = 1;    // pixels per metre
    this.targetScale = 1;
    this.shakeX    = 0;
    this.shakeY    = 0;
    this.shakeMag  = 0;
  }

  /** Smoothly move camera towards target world position */
  follow(wx, wy, dt) {
    const alpha = 1 - Math.pow(0.01, dt);   // exponential smoothing
    this.x += (wx - this.x) * alpha;
    this.y += (wy - this.y) * alpha;

    // Smooth zoom
    this.scale += (this.targetScale - this.scale) * alpha;

    // Screen shake decay
    this.shakeMag *= Math.pow(0.1, dt);
    this.shakeX    = (Math.random() - 0.5) * 2 * this.shakeMag;
    this.shakeY    = (Math.random() - 0.5) * 2 * this.shakeMag;
  }

  addShake(mag) { this.shakeMag = Math.min(20, this.shakeMag + mag); }

  /** Convert world coords to screen coords */
  worldToScreen(wx, wy) {
    const cx = this.canvas.width  / 2 + this.shakeX;
    const cy = this.canvas.height / 2 + this.shakeY;
    return {
      sx: cx + (wx - this.x) * this.scale,
      sy: cy - (wy - this.y) * this.scale,    // y is flipped: +world-y = up
    };
  }

  /** Convert screen coords to world coords */
  screenToWorld(sx, sy) {
    const cx = this.canvas.width  / 2;
    const cy = this.canvas.height / 2;
    return {
      wx: (sx - cx) / this.scale + this.x,
      wy: -(sy - cy) / this.scale + this.y,
    };
  }
}

// ─── FlightScene ──────────────────────────────────────────────────────────────

class FlightScene {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {RocketPart[]}      parts      – from builder
   * @param {function}          onReturn   – callback to go back to builder
   */
  constructor(canvas, parts, onReturn) {
    this.canvas   = canvas;
    this.ctx      = canvas.getContext('2d');
    this.onReturn = onReturn;

    // ── Build physics objects ─────────────────────────────────────────────
    this.physics  = new PhysicsEngine();
    this.particles = new ParticleSystem();

    // Place rocket on surface (pointing up along +y axis)
    const surfaceY = PLANET.radius;    // just above surface centre
    const body     = new PhysicsBody(0, surfaceY, 1);  // placed exactly on surface

    // Build fresh RocketPart instances from plain descriptors.
    // Radial parts get a clean .radial = { side, attachIdx } — no circular refs.
    this.rocketParts = parts.map(p => {
      const np = new RocketPart(p.id);
      np.fuel  = np.maxFuel;
      if (p.radial) np.radial = { side: p.radial.side, attachIdx: p.radial.attachIdx };
      return np;
    });

    this.rocket = new AssembledRocket(this.rocketParts, body);
    body.mass   = this.rocket.totalMass;

    // ── Camera ─────────────────────────────────────────────────────────────
    this.camera = new Camera(canvas);
    this.camera.x = body.x;
    // Pre-compute the same offset used in the follow loop so camera starts exactly right
    const _rocketH = parts.filter(p => !p.radial).reduce((s, p) => s + (window.PART_CATALOG[p.id]?.height || 60) * 0.9, 0);
    const _startOffsetY = Math.max(80, _rocketH * 0.6);
    this.camera.y = body.y + _startOffsetY;   // matches follow target exactly → zero drift
    // Set scale immediately (no animated intro) so the view is correct from frame 1
    const _initScale = 0.8;   // pixels per metre — shows rocket + launchpad clearly
    this.camera.scale       = _initScale;
    this.camera.targetScale = _initScale;

    // ── Simulation state ───────────────────────────────────────────────────
    this.running    = false;
    this.paused     = false;
    this.timeWarp   = 1;          // 1, 5, 50
    this.showOrbit  = true;
    this.trajectory = [];         // predicted path points
    this.trajTimer  = 0;          // recompute every 2s

    // ── Input state ────────────────────────────────────────────────────────
    this.keys = {};
    this._bindKeys();

    // ── HUD buttons ────────────────────────────────────────────────────────
    this.hudBtns = {};
    this._buildHudBtns();

    this._bindMouseEvents();

    // ── Timing ────────────────────────────────────────────────────────────
    this._manualZoomTimer = 0;
    this._active  = true;
    this.lastTime = performance.now();
    this._loop();
  }

  // ── Input ─────────────────────────────────────────────────────────────────

  _bindKeys() {
    // Scroll to zoom during flight
    this.canvas.addEventListener('wheel', e => {
      e.preventDefault();
      const factor = e.deltaY > 0 ? 0.88 : 1.14;
      const newScale = Math.max(0.00005, Math.min(2.0, this.camera.scale * factor));
      this.camera.scale       = newScale;
      this.camera.targetScale = newScale;
      // Disable auto-zoom for a few seconds after manual scroll
      this._manualZoomTimer = 3.0;
    }, { passive: false });

    window.addEventListener('keydown', e => {
      this.keys[e.code] = true;
      if (e.code === 'Space') {
        e.preventDefault();
        this.running = true;    // ignition on first Space
      }
      if (e.code === 'KeyS' || e.code === 'KeyZ') this.rocket.activateStage();
      if (e.code === 'Period') this._cycleTimeWarp(1);
      if (e.code === 'Comma')  this._cycleTimeWarp(-1);
      if (e.code === 'KeyP') this.paused = !this.paused;
      if (e.code === 'Escape') this.onReturn();
    });
    window.addEventListener('keyup', e => { this.keys[e.code] = false; });
  }

  _cycleTimeWarp(dir) {
    const warps = [1, 5, 10, 50, 100];
    const idx   = warps.indexOf(this.timeWarp);
    const next  = Math.max(0, Math.min(warps.length - 1, idx + dir));
    this.timeWarp = warps[next];
  }

  _buildHudBtns() {
    this.hudBtns = {
      launch:   { label: 'IGNITE',  x: 0, y: 0, w: 90, h: 34, action: () => { this.running = true; } },
      stage:    { label: 'STAGE',   x: 0, y: 0, w: 90, h: 34, action: () => this.rocket.activateStage() },
      warpUp:   { label: '▶▶',     x: 0, y: 0, w: 44, h: 34, action: () => this._cycleTimeWarp(1) },
      warpDown: { label: '◀',      x: 0, y: 0, w: 44, h: 34, action: () => this._cycleTimeWarp(-1) },
      reset:    { label: 'RESET',   x: 0, y: 0, w: 90, h: 34, action: () => this.onReturn() },
      orbit:    { label: 'ORBIT',   x: 0, y: 0, w: 90, h: 34, action: () => { this.showOrbit = !this.showOrbit; } },
    };
  }

  _bindMouseEvents() {
    const handler = (e) => {
      const r  = this.canvas.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      for (const btn of Object.values(this.hudBtns)) {
        if (mx >= btn.x && mx <= btn.x + btn.w &&
            my >= btn.y && my <= btn.y + btn.h) {
          btn.action();
          return;
        }
      }
      // Throttle slider click/drag
      const sl = this._throttleSliderRect();
      if (mx >= sl.x && mx <= sl.x + sl.w &&
          my >= sl.y && my <= sl.y + sl.h) {
        const ratio = 1 - (my - sl.y) / sl.h;
        this.rocket.throttle = Math.max(0, Math.min(1, ratio));
      }
    };
    this.canvas.addEventListener('mousedown', handler);
    this.canvas.addEventListener('mousemove', e => {
      if (e.buttons === 1) handler(e);
    });

    // Touch support
    this.canvas.addEventListener('touchstart', e => {
      e.preventDefault();
      const t = e.touches[0];
      const r = this.canvas.getBoundingClientRect();
      handler({ clientX: t.clientX, clientY: t.clientY });
    }, { passive: false });
  }

  _throttleSliderRect() {
    const W = this.canvas.width, H = this.canvas.height;
    return { x: W - 40, y: H * 0.2, w: 24, h: H * 0.5 };
  }

  // ── Game loop ─────────────────────────────────────────────────────────────

  destroy() { this._active = false; }

  _loop() {
    if (!this._active) return;
    const now = performance.now();
    let dt    = (now - this.lastTime) / 1000;
    this.lastTime = now;

    // Cap dt to avoid spiral of death
    dt = Math.min(dt, 0.1);

    if (!this.paused) {
      const steps = this.timeWarp;
      const subDt = dt;
      for (let i = 0; i < steps; i++) this._update(subDt);
    }

    this._draw();
    requestAnimationFrame(() => this._loop());
  }

  // ── Update ────────────────────────────────────────────────────────────────

  _update(dt) {
    const r = this.rocket;
    const b = r.body;

    // While sitting on the pad before launch: freeze physics completely.
    // No gravity, no movement — rocket just sits still.
    if (!this.running && b.altitude <= 1) {
      b.vx = 0; b.vy = 0;
      b.ax = 0; b.ay = 0;
      // Still allow rotation input and camera updates
      if (this.keys["KeyA"] || this.keys["ArrowLeft"])  b.angularVel = 0.8;
      else if (this.keys["KeyD"] || this.keys["ArrowRight"]) b.angularVel = -0.8;
      else b.angularVel *= 0.85;
      b.angle += b.angularVel * dt;
      this._updateCameraZoom();
      const _camOff = Math.max(80, r.activeCoreparts.reduce((s, p) => s + p.height * 0.9, 0) * 0.6);
      this.camera.follow(b.x, b.y + _camOff, dt);
      return;
    }

    // Keyboard throttle
    if (this.keys['ShiftLeft'] || this.keys['ShiftRight']) {
      r.throttle = Math.min(1, r.throttle + dt * 0.5);
    }
    if (this.keys['ControlLeft'] || this.keys['ControlRight']) {
      r.throttle = Math.max(0, r.throttle - dt * 0.5);
    }
    if (this.keys['KeyX']) r.throttle = 0;
    if (this.keys['KeyZ'] && !this._prevZ) r.activateStage();
    this._prevZ = this.keys['KeyZ'];

    // Rotation (A/D keys)
    if (this.keys["KeyA"] || this.keys["ArrowLeft"])  b.angularVel = 0.8;
    else if (this.keys["KeyD"] || this.keys["ArrowRight"]) b.angularVel = -0.8;
    else b.angularVel *= 0.85;

    // Thrust
    const thrustN = (this.running && r.enginesActive)
      ? r.currentThrust
      : 0;

    // Fuel
    if (thrustN > 0) {
      r.consumeFuel(dt);
      this.camera.addShake(0.3 * (thrustN / 1_000_000));
    }

    // Update engine visual state
    for (const p of r.activeParts) {
      p.engineActive = (thrustN > 0 && p.isEngine);
    }

    // Physics step
    this.physics.step(b, dt, thrustN, r.dragArea);

    // Landing check
    if (b.altitude <= 0) {
      b.y = PLANET.radius;   // clamp to surface
      b.x = 0;
      if (!r.landed && !r.crashed) r.checkLanding();
      if (r.crashed) b.vx = 0; b.vy = 0;
      if (r.landed)  { b.vx = 0; b.vy = 0; this.running = false; }
    }

    // Exhaust particles — emit from nozzle exit (bottom of rocket)
    if (thrustN > 0) {
      // Compute half-height of rocket in metres (parts are ~1px = 1m at BASE_SCALE)
      const halfH = this.rocket.activeCoreparts.reduce((s, p) => s + p.height * 0.9, 0) / 2;
      // Nozzle is at bottom: offset by halfH in the direction OPPOSITE to nose
      const nx = b.x + Math.sin(b.angle) * halfH;
      const ny = b.y - Math.cos(b.angle) * halfH;
      this.particles.emitExhaust(nx, ny, b.angle, thrustN, dt);
    }
    this.particles.update(dt);

    // Camera
    if (this._manualZoomTimer > 0) {
      this._manualZoomTimer -= dt;
    } else {
      this._updateCameraZoom();
    }
    // Track a point above the rocket so ground/launchpad stay visible below.
    // The vertical offset is in world-metres and is constant → no drift.
    const _camOffsetY = Math.max(80, this.rocket.activeCoreparts.reduce((s, p) => s + p.height * 0.9, 0) * 0.6);
    this.camera.follow(b.x, b.y + _camOffsetY, dt * (this.timeWarp > 1 ? 5 : 1));

    // Trajectory recompute
    this.trajTimer -= dt;
    if (this.trajTimer <= 0 && this.showOrbit) {
      this.trajectory = this.physics.predictTrajectory(b, 600, 8);
      this.trajTimer  = 2;
    }
  }

  _updateCameraZoom() {
    const alt = this.rocket.body.altitude;
    let scale;
    // Scale chosen so:
    //   alt=0      →  0.8 px/m  (launchpad + 200m rocket both clearly visible)
    //   alt=2 km   →  0.12 px/m
    //   alt=15 km  →  0.025 px/m
    //   alt=80 km  →  0.004 px/m  (atmospheric boundary visible)
    //   alt=500 km →  0.0008 px/m (orbital view)
    //   alt=2 Mm+  →  0.00015 px/m (planet disk)
    if      (alt < 500)         scale = 0.8;
    else if (alt < 3_000)       scale = 0.8  * Math.pow(0.12 / 0.8,  (alt - 500)  / 2_500);
    else if (alt < 20_000)      scale = 0.12 * Math.pow(0.02 / 0.12, (alt - 3_000) / 17_000);
    else if (alt < 100_000)     scale = 0.02 * Math.pow(0.004 / 0.02, (alt - 20_000) / 80_000);
    else if (alt < 500_000)     scale = 0.004 * Math.pow(0.0008 / 0.004, (alt - 100_000) / 400_000);
    else                        scale = 0.0008 * Math.pow(0.00015 / 0.0008, Math.min(1, (alt - 500_000) / 2_000_000));
    this.camera.targetScale = scale;
  }

  // ── Drawing ───────────────────────────────────────────────────────────────

  _draw() {
    const ctx  = this.ctx;
    const W    = this.canvas.width;
    const H    = this.canvas.height;
    const b    = this.rocket.body;
    const alt  = b.altitude;

    // ── Sky/space gradient ─────────────────────────────────────────────────
    const t = Math.min(1, alt / PLANET.atmHeight);  // 0=surface, 1=space
    const sky  = this._skyColor(t);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    // Stars fade in above atm
    if (t > 0.3) {
      ctx.globalAlpha = (t - 0.3) / 0.7;
      this._drawStars(ctx, W, H);
      ctx.globalAlpha = 1;
    }

    // ── World transform ────────────────────────────────────────────────────
    ctx.save();

    // Apply camera (we manually project each world point for planet drawing)
    this._drawPlanet(ctx, W, H);
    this._drawTrajectory(ctx);
    this._drawApsides(ctx);
    this._drawRocket(ctx);
    // Pass camera for world→screen projection and thrust ratio for intensity
    const _tr = Math.min(1, (this.running && this.rocket.enginesActive ? this.rocket.currentThrust : 0) / 845_000);
    this.particles.draw(ctx, this.camera, _tr);

    ctx.restore();

    // ── HUD (screen space) ─────────────────────────────────────────────────
    this._drawHUD(ctx, W, H);
  }

  _skyColor(t) {
    // Lerp between deep blue (surface) → dark space
    const r = Math.round(8  + (2  - 8)  * t);
    const g = Math.round(30 + (5  - 30) * t);
    const b = Math.round(70 + (8  - 70) * t);
    return `rgb(${Math.max(0,r)},${Math.max(0,g)},${Math.max(0,b)})`;
  }

  _drawStars(ctx, W, H) {
    // Deterministic star field using seeded positions
    if (!this._stars) {
      this._stars = [];
      const rng = (n) => { let x = Math.sin(n) * 10000; return x - Math.floor(x); };
      for (let i = 0; i < 300; i++) {
        this._stars.push({ x: rng(i) * W, y: rng(i + 1000) * H, r: rng(i + 2000) * 1.5 + 0.3 });
      }
    }
    ctx.fillStyle = 'white';
    for (const s of this._stars) {
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  _drawPlanet(ctx, W, H) {
    const cam = this.camera;
    // Planet centre in world is (0, 0)
    const { sx: pcx, sy: pcy } = cam.worldToScreen(0, 0);
    const screenR = PLANET.radius * cam.scale;

    // Draw full planet disk
    const grad = ctx.createRadialGradient(pcx, pcy, screenR * 0.4, pcx, pcy, screenR);
    grad.addColorStop(0,   '#2a7a3a');
    grad.addColorStop(0.6, '#1a5a2a');
    grad.addColorStop(1,   '#0f3318');
    ctx.beginPath();
    ctx.arc(pcx, pcy, screenR, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();

    // Surface horizon line (atmospheric glow)
    const atmR = (PLANET.radius + PLANET.atmHeight * 0.5) * cam.scale;
    const atmGrad = ctx.createRadialGradient(pcx, pcy, screenR, pcx, pcy, atmR);
    atmGrad.addColorStop(0,   'rgba(80,140,255,0.35)');
    atmGrad.addColorStop(0.5, 'rgba(80,140,255,0.08)');
    atmGrad.addColorStop(1,   'rgba(80,140,255,0)');
    ctx.beginPath();
    ctx.arc(pcx, pcy, atmR, 0, Math.PI * 2);
    ctx.fillStyle = atmGrad;
    ctx.fill();

    // Visible surface detail only if close
    const alt = this.rocket.body.altitude;
    if (alt < 20_000) {
      this._drawSurface(ctx, W, H, pcx, pcy, screenR, cam);
    }
  }

  _drawSurface(ctx, W, H, pcx, pcy, screenR, cam) {
    const b = this.rocket.body;

    // ── Flat ground fill ───────────────────────────────────────────────────────
    // Draw a wide flat terrain strip. We use the planet surface radius as
    // a perfectly flat horizontal line; no noise terrain.
    // We draw the polygon from left-horizon to right-horizon then down.

    const viewHalfW = (W / cam.scale) * 1.5;   // half-width in world metres

    // Left/right edges far beyond screen
    const leftWx  = b.x - viewHalfW;
    const rightWx = b.x + viewHalfW;

    const { sx: lx, sy: ly } = cam.worldToScreen(leftWx,  PLANET.radius);
    const { sx: rx, sy: ry } = cam.worldToScreen(rightWx, PLANET.radius);

    // Ground body (solid fill below horizon)
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.lineTo(rx, ry);
    ctx.lineTo(rx, H + 40);
    ctx.lineTo(lx, H + 40);
    ctx.closePath();

    // Subtle vertical gradient from grass green at surface to dark soil below
    const groundGrad = ctx.createLinearGradient(0, Math.min(ly, ry), 0, H + 40);
    groundGrad.addColorStop(0,    '#2a5c30');
    groundGrad.addColorStop(0.04, '#1e4224');
    groundGrad.addColorStop(1,    '#0d1c10');
    ctx.fillStyle = groundGrad;
    ctx.fill();

    // Horizon edge highlight (thin brighter strip)
    ctx.strokeStyle = '#3a7040';
    ctx.lineWidth   = Math.max(1, 2 * cam.scale * 500);
    ctx.beginPath();
    ctx.moveTo(lx, ly);
    ctx.lineTo(rx, ry);
    ctx.stroke();

    // ── Launch complex ─────────────────────────────────────────────────────────
    this._drawLaunchComplex(ctx, cam);
  }

  _drawLaunchComplex(ctx, cam) {
    const PAD_X  = 0;
    const PAD_Y  = PLANET.radius;
    const scale  = cam.scale;
    const ws     = (wx, wy) => cam.worldToScreen(wx, wy);

    // ─────────────────────────────────────────────────────────────────────────
    // SCALE: The rocket is roughly 200-350m tall at typical build.
    // We want the service tower to be comparable, so ~120-180m tall.
    // Launch mount should hold the rocket off the ground ~10m.
    // ─────────────────────────────────────────────────────────────────────────

    // ── Ground apron (wide concrete area) ─────────────────────────────────────
    const apronW = 600, apronH = 12;
    const { sx: apL, sy: apY } = ws(PAD_X - apronW / 2, PAD_Y);
    const apPW = apronW * scale, apPH = apronH * scale;
    ctx.fillStyle = '#72706a';
    ctx.fillRect(apL, apY - apPH, apPW, apPH);
    // Expansion joints
    ctx.strokeStyle = '#5a5854'; ctx.lineWidth = Math.max(0.5, scale * 3);
    for (let i = 1; i < 6; i++) {
      const jx = apL + apPW * i / 6;
      ctx.beginPath(); ctx.moveTo(jx, apY - apPH); ctx.lineTo(jx, apY); ctx.stroke();
    }

    // ── Flame trench ──────────────────────────────────────────────────────────
    // Wide trough cut into the pad surface
    const trenchHalfW = 55, trenchDepth = 30;
    const { sx: tL, sy: tY  } = ws(PAD_X - trenchHalfW, PAD_Y);
    const { sx: tR }          = ws(PAD_X + trenchHalfW, PAD_Y);
    const { sx: tBL, sy: tBY } = ws(PAD_X - trenchHalfW * 0.6, PAD_Y - trenchDepth);
    const { sx: tBR }         = ws(PAD_X + trenchHalfW * 2.5, PAD_Y - trenchDepth);
    ctx.fillStyle = '#2a2820';
    ctx.beginPath();
    ctx.moveTo(tL, tY - apPH); ctx.lineTo(tR, tY - apPH);
    ctx.lineTo(tBR, tBY); ctx.lineTo(tBL, tBY);
    ctx.closePath(); ctx.fill();
    // Trench walls
    ctx.strokeStyle = '#3a3830'; ctx.lineWidth = Math.max(1, scale * 2);
    ctx.stroke();

    // Flame deflector (angled concrete wedge inside trench, deflects exhaust sideways)
    const { sx: fdTip, sy: fdTipY } = ws(PAD_X - 10, PAD_Y - 5);
    const { sx: fdBaseL, sy: fdBaseY } = ws(PAD_X - trenchHalfW * 0.5, PAD_Y - trenchDepth + 2);
    const { sx: fdBaseR } = ws(PAD_X + 5, PAD_Y - trenchDepth + 2);
    ctx.fillStyle = '#5a5650';
    ctx.beginPath();
    ctx.moveTo(fdTip, fdTipY - apPH * 0.5);
    ctx.lineTo(fdBaseL, fdBaseY);
    ctx.lineTo(fdBaseR, fdBaseY);
    ctx.closePath(); ctx.fill();

    // ── Launch mount (Transporter-Erector style, holds rocket ~20m up) ────────
    const mountBaseW = 80;   // metres wide base
    const mountTopW  = 20;   // metres wide at top (narrows)
    const mountH     = 20;   // metres tall — holds rocket off ground

    const { sx: mBL, sy: mBY } = ws(PAD_X - mountBaseW / 2, PAD_Y);
    const { sx: mBR }          = ws(PAD_X + mountBaseW / 2, PAD_Y);
    const { sx: mTL, sy: mTY } = ws(PAD_X - mountTopW / 2,  PAD_Y + mountH);
    const { sx: mTR }          = ws(PAD_X + mountTopW / 2,   PAD_Y + mountH);

    ctx.fillStyle = '#5a6070';
    ctx.beginPath();
    ctx.moveTo(mBL, mBY - apPH); ctx.lineTo(mBR, mBY - apPH);
    ctx.lineTo(mTR, mTY);        ctx.lineTo(mTL, mTY);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#404850'; ctx.lineWidth = Math.max(1, scale * 2); ctx.stroke();

    // Mount internal cross-bracing (X pattern)
    ctx.lineWidth = Math.max(0.5, scale * 1.5); ctx.strokeStyle = '#384048';
    ctx.beginPath(); ctx.moveTo(mBL, mBY - apPH); ctx.lineTo(mTR, mTY); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(mBR, mBY - apPH); ctx.lineTo(mTL, mTY); ctx.stroke();

    // Mount top platform
    ctx.fillStyle = '#6a7080';
    ctx.fillRect(mTL, mTY - Math.max(2, scale * 4), mTR - mTL, Math.max(2, scale * 4));

    // ── Service / integration tower ────────────────────────────────────────────
    // Positioned to the right of the pad. Height ~ 160m (taller than the rocket).
    const towOffX = 110;    // metres right of pad centre
    const towW    = 22;     // metres wide
    const towH    = 160;    // metres tall  ← realistically large

    const towBX   = PAD_X + towOffX;
    const { sx: towBL, sy: towBY } = ws(towBX,        PAD_Y);
    const { sx: towBR }            = ws(towBX + towW,  PAD_Y);
    const { sx: towTL, sy: towTY } = ws(towBX,        PAD_Y + towH);
    const { sx: towTR }            = ws(towBX + towW,  PAD_Y + towH);

    // Tower body fill
    const towGrad = ctx.createLinearGradient(towBL, 0, towBR, 0);
    towGrad.addColorStop(0,   '#50606e');
    towGrad.addColorStop(0.5, '#5c6e7e');
    towGrad.addColorStop(1,   '#404e5a');
    ctx.fillStyle = towGrad;
    ctx.beginPath();
    ctx.moveTo(towBL, towBY - apPH); ctx.lineTo(towBR, towBY - apPH);
    ctx.lineTo(towTR, towTY);        ctx.lineTo(towTL, towTY);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#303c48'; ctx.lineWidth = Math.max(0.5, scale * 1.5); ctx.stroke();

    // Tower cross-bracing — denser, proper lattice
    const braceLevels = 10;
    ctx.lineWidth = Math.max(0.5, scale * 1.2); ctx.strokeStyle = '#2e3a46';
    for (let i = 0; i < braceLevels; i++) {
      const y0 = PAD_Y + (towH / braceLevels) * i;
      const y1 = PAD_Y + (towH / braceLevels) * (i + 1);
      const { sx: bL0, sy: bY0 } = ws(towBX,       y0);
      const { sx: bR0 }          = ws(towBX + towW, y0);
      const { sx: bL1, sy: bY1 } = ws(towBX,       y1);
      const { sx: bR1 }          = ws(towBX + towW, y1);
      // Diagonal brace
      ctx.beginPath();
      if (i % 2 === 0) { ctx.moveTo(bL0, bY0); ctx.lineTo(bR1, bY1); }
      else              { ctx.moveTo(bR0, bY0); ctx.lineTo(bL1, bY1); }
      ctx.stroke();
      // Horizontal stringer
      ctx.beginPath(); ctx.moveTo(bL0, bY0); ctx.lineTo(bR0, bY0); ctx.stroke();
    }

    // Tower top horizontal beam
    ctx.strokeStyle = '#405060'; ctx.lineWidth = Math.max(1, scale * 3);
    ctx.beginPath(); ctx.moveTo(towTL, towTY); ctx.lineTo(towTR, towTY); ctx.stroke();

    // ── Crane arm at tower top ─────────────────────────────────────────────────
    const craneLen  = 70;   // metres extending left over pad
    const craneOffY = 8;
    const { sx: craneTip, sy: craneY } = ws(towBX - craneLen, PAD_Y + towH + craneOffY);
    const { sx: craneBase }            = ws(towBX + towW / 2,  PAD_Y + towH + craneOffY);
    ctx.strokeStyle = '#607080'; ctx.lineWidth = Math.max(1.5, scale * 4);
    ctx.beginPath(); ctx.moveTo(craneBase, craneY); ctx.lineTo(craneTip, craneY); ctx.stroke();
    // Crane support strut
    const { sx: craneStrut, sy: craneSY } = ws(towBX + towW / 2, PAD_Y + towH - 15);
    ctx.lineWidth = Math.max(1, scale * 2);
    ctx.beginPath(); ctx.moveTo(craneStrut, craneSY); ctx.lineTo(craneTip, craneY); ctx.stroke();
    // Crane hoist cable
    ctx.strokeStyle = '#a0b0b8'; ctx.lineWidth = Math.max(0.5, scale * 1);
    const { sx: hoistBot, sy: hoistBotY } = ws(towBX - craneLen * 0.4, PAD_Y + mountH + 10);
    ctx.beginPath();
    ctx.moveTo(craneTip + (craneBase - craneTip) * 0.4, craneY);
    ctx.lineTo(hoistBot, hoistBotY);
    ctx.stroke();

    // ── Multiple swing arms (3 levels) ────────────────────────────────────────
    const armLevels = [0.3, 0.55, 0.78];   // fraction of tower height
    const notLaunched = !this.running;
    for (const frac of armLevels) {
      const armY     = PAD_Y + towH * frac;
      const armLen   = 70;   // metres — reaches over to rocket
      const { sx: armBase, sy: armScrY } = ws(towBX, armY);
      const { sx: armTip  }              = ws(towBX - armLen, armY);
      ctx.strokeStyle = '#708898'; ctx.lineWidth = Math.max(1.5, scale * 3.5);
      ctx.beginPath(); ctx.moveTo(armBase, armScrY); ctx.lineTo(armTip, armScrY); ctx.stroke();

      // Connector head
      if (notLaunched) {
        ctx.fillStyle = '#607888';
        const cSize = Math.max(3, scale * 8);
        ctx.fillRect(armTip - cSize / 2, armScrY - cSize / 2, cSize, cSize);
      }

      // Umbilical cable (thin line from arm tip down to pad mount area)
      if (notLaunched && frac < 0.6) {
        ctx.strokeStyle = '#a8c0c8'; ctx.lineWidth = Math.max(0.5, scale * 1);
        const { sx: umbBot, sy: umbBotY } = ws(towBX - armLen, PAD_Y + mountH);
        ctx.beginPath(); ctx.moveTo(armTip, armScrY); ctx.lineTo(umbBot, umbBotY); ctx.stroke();
      }
    }

    // ── Aviation lights on tower top ──────────────────────────────────────────
    const lightPulse = (Math.sin(Date.now() / 600) > 0) ? 1 : 0.3;
    ctx.globalAlpha  = lightPulse;
    ctx.fillStyle    = '#ff3030';
    ctx.beginPath();
    ctx.arc(towTL + (towTR - towTL) / 2, towTY - Math.max(3, scale * 6),
            Math.max(2, scale * 5), 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;

    // ── Ground-level fuel storage tanks ───────────────────────────────────────
    const tankDefs = [
      { wx: PAD_X - 220, r: 22, h: 90, color: '#c8d8e4', stripe: '#a0b8cc', label: 'LOX'  },
      { wx: PAD_X - 280, r: 18, h: 70, color: '#ddd4b8', stripe: '#c0b898', label: 'RP-1' },
      { wx: PAD_X - 330, r: 14, h: 55, color: '#c8c4bc', stripe: '#aaa89a', label: 'N2'   },
    ];
    for (const td of tankDefs) {
      const { sx: tx, sy: ty } = ws(td.wx, PAD_Y);
      const tw = td.r * 2 * scale;
      const th = td.h * scale;
      const ty0 = ty - apPH;

      // Shadow
      ctx.fillStyle = 'rgba(0,0,0,0.2)';
      ctx.beginPath(); ctx.ellipse(tx, ty0, tw * 0.55, Math.max(2, th * 0.04), 0, 0, Math.PI * 2); ctx.fill();

      // Tank body
      ctx.fillStyle = td.color;
      ctx.fillRect(tx - tw / 2, ty0 - th, tw, th);
      ctx.strokeStyle = '#9098a8'; ctx.lineWidth = Math.max(0.5, scale * 1.5);
      ctx.strokeRect(tx - tw / 2, ty0 - th, tw, th);

      // Insulation stripe (white band in middle, like real cryogenic tanks)
      ctx.fillStyle = td.stripe;
      ctx.fillRect(tx - tw / 2, ty0 - th * 0.65, tw, th * 0.25);

      // Dome top
      ctx.fillStyle = td.color;
      ctx.beginPath();
      ctx.ellipse(tx, ty0 - th, tw / 2, Math.max(3, tw * 0.25), 0, Math.PI, 0);
      ctx.fill();
      ctx.strokeStyle = '#9098a8'; ctx.stroke();

      // Dome bottom
      ctx.fillStyle = td.color;
      ctx.beginPath();
      ctx.ellipse(tx, ty0, tw / 2, Math.max(3, tw * 0.2), 0, 0, Math.PI);
      ctx.fill();
      ctx.strokeStyle = '#9098a8'; ctx.stroke();

      // Label when zoomed in enough
      if (scale > 0.025) {
        ctx.fillStyle = '#404858';
        ctx.font = `${Math.max(7, Math.min(11, tw * 0.35))}px 'DM Mono', monospace`;
        ctx.textAlign = 'center';
        ctx.fillText(td.label, tx, ty0 - th * 0.45);
      }

      // Ground pipe from tank to pad
      const { sx: pipeEnd } = ws(PAD_X - apronW / 2, PAD_Y - 3);
      ctx.strokeStyle = '#606878'; ctx.lineWidth = Math.max(1, scale * 3);
      ctx.beginPath(); ctx.moveTo(tx, ty0); ctx.lineTo(pipeEnd, ty0); ctx.stroke();
    }

    // ── Flood lights (angled beams pointing at rocket) ─────────────────────────
    if (scale > 0.05) {
      const lightPositions = [
        { wx: PAD_X - 160, wy: PAD_Y + 25 },
        { wx: PAD_X + towOffX + towW + 20, wy: PAD_Y + 30 },
      ];
      for (const lp of lightPositions) {
        const { sx: lpx, sy: lpy } = ws(lp.wx, lp.wy);
        const { sx: ltgt, sy: ltgty } = ws(PAD_X, PAD_Y + mountH + 40);
        // Light beam
        ctx.save();
        ctx.globalAlpha = 0.06;
        const beamGrad = ctx.createLinearGradient(lpx, lpy, ltgt, ltgty);
        beamGrad.addColorStop(0, 'rgba(255,255,220,0)');
        beamGrad.addColorStop(0.5, 'rgba(255,255,200,0.5)');
        beamGrad.addColorStop(1, 'rgba(255,255,180,0)');
        ctx.strokeStyle = beamGrad; ctx.lineWidth = Math.max(2, scale * 20);
        ctx.beginPath(); ctx.moveTo(lpx, lpy); ctx.lineTo(ltgt, ltgty); ctx.stroke();
        ctx.restore();
        // Light fixture
        ctx.fillStyle = '#d0d8c0';
        ctx.beginPath(); ctx.arc(lpx, lpy, Math.max(2, scale * 5), 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  _drawTrajectory(ctx) {
    if (!this.showOrbit || this.trajectory.length < 2) return;
    const cam = this.camera;

    ctx.beginPath();
    let started = false;
    for (const pt of this.trajectory) {
      const { sx, sy } = cam.worldToScreen(pt.x, pt.y);
      if (!started) { ctx.moveTo(sx, sy); started = true; }
      else ctx.lineTo(sx, sy);
    }
    ctx.strokeStyle = 'rgba(80,200,255,0.35)';
    ctx.lineWidth   = 1.5;
    ctx.setLineDash([6, 10]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  _drawApsides(ctx) {
    if (!this.showOrbit || !this.trajectory.length) return;
    const cam     = this.camera;
    const apsides = this.physics.findApsides(this.trajectory);
    const orb     = this.physics.orbitalElements(this.rocket.body);

    const drawMarker = (pt, label, altM, color) => {
      if (!pt) return;
      const { sx, sy } = cam.worldToScreen(pt.x, pt.y);
      ctx.beginPath();
      ctx.arc(sx, sy, 5, 0, Math.PI * 2);
      ctx.fillStyle   = color;
      ctx.fill();
      ctx.fillStyle   = color;
      ctx.font        = "bold 10px 'DM Mono', monospace";
      ctx.textAlign   = 'left';
      ctx.fillText(`${label}: ${this._fmtAlt(altM)}`, sx + 8, sy + 4);
    };

    if (orb.apoapsis  !== Infinity) drawMarker(apsides.apoapsisPt,  'AP', orb.apoapsis,  '#80ccff');
    if (orb.periapsis !== null)     drawMarker(apsides.periapsisPt, 'PE', orb.periapsis, '#ff9040');
  }

  _drawRocket(ctx) {
    const b   = this.rocket.body;
    const cam = this.camera;
    const { sx, sy } = cam.worldToScreen(b.x, b.y);

    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(-b.angle);

    const scale      = this.PART_SCALE || 0.9;
    const coreParts  = this.rocket.activeCoreparts;
    const radialParts = this.rocket.radialParts.filter(p => !p._separated);

    // Compute total height to centre the core stack
    let totalH = coreParts.reduce((s, p) => s + p.height * scale, 0);
    let curY   = -totalH / 2;

    // Build a lookup: coreIndex → screen Y centre
    const coreCentresY = [];
    let ty = curY;
    for (const p of coreParts) {
      const ph = p.height * scale;
      coreCentresY.push(ty + ph / 2);
      ty += ph;
    }

    // Draw radial parts (behind core)
    for (const rp of radialParts) {
      const aci    = Math.min(rp.attachIdx, coreCentresY.length - 1);
      if (aci < 0) continue;
      const coreHW = (coreParts[aci]?.width || 60) * scale / 2;
      const partHW = rp.part.width * scale / 2;
      const offX   = (coreHW + partHW + 6) * (rp.side === 'L' ? -1 : 1);
      const partY  = coreCentresY[aci];
      // Strut
      ctx.save();
      ctx.strokeStyle = 'rgba(140,160,180,0.6)'; ctx.lineWidth = Math.max(1, 2 * scale);
      ctx.beginPath();
      ctx.moveTo(rp.side === 'L' ? -coreHW : coreHW, partY);
      ctx.lineTo(offX + (rp.side === 'L' ? partHW : -partHW), partY);
      ctx.stroke();
      ctx.restore();
      rp.part.draw(ctx, offX, partY, scale, false);
      // Realistic flame for side engines
      if (rp.part.isEngine && rp.part.engineActive) {
        this._drawSideEngineFlame(ctx, offX, partY, rp.part, scale, rp.side);
      }
    }

    // Draw core stack
    curY = -totalH / 2;
    for (const p of coreParts) {
      const ph = p.height * scale;
      p.draw(ctx, 0, curY + ph / 2, scale, false);
      curY += ph;
    }

    ctx.restore();

    // Velocity / heading indicator
    if (b.speed > 10) {
      const vscale = 0.002 * cam.scale;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + b.vx * vscale * 100, sy - b.vy * vscale * 100);
      ctx.strokeStyle = 'rgba(100,255,100,0.6)';
      ctx.lineWidth   = 1.5;
      ctx.stroke();
      const angle = Math.atan2(-b.vy, b.vx);
      const ex2   = sx + b.vx * vscale * 100;
      const ey2   = sy - b.vy * vscale * 100;
      ctx.beginPath();
      ctx.moveTo(ex2, ey2);
      ctx.lineTo(ex2 - 8 * Math.cos(angle - 0.4), ey2 - 8 * Math.sin(angle - 0.4));
      ctx.lineTo(ex2 - 8 * Math.cos(angle + 0.4), ey2 - 8 * Math.sin(angle + 0.4));
      ctx.closePath();
      ctx.fillStyle = 'rgba(100,255,100,0.6)';
      ctx.fill();
    }
  }

  // Draw a realistic plume for a side-mounted engine.
  // The flame shoots DOWNWARD from the engine nozzle (in rocket-local coords,
  // engine bottom is at +Y, so exhaust goes in +Y direction = downward away from rocket nose).
  _drawSideEngineFlame(ctx, nozzleX, nozzleBaseY, part, scale, side) {
    // Nozzle exit point: bottom centre of the engine part
    const nx = nozzleX;
    const ny = nozzleBaseY + part.height * scale / 2;

    // Exhaust direction: downward in rocket-local space (positive Y in canvas)
    // Same direction as main engine (rocket pointing up, exhaust goes down = +Y canvas)
    const exhaustAngle = Math.PI / 2;   // pointing straight down in local coords

    const t = 0.85 + Math.random() * 0.15;  // slight flicker
    const plumeLen = Math.max(14, (80 + t * 120) * Math.min(1, this.camera.scale / 0.15));
    const nozzleW  = Math.max(3, part.width * scale * 0.35);
    const noise    = (Math.random() - 0.5) * 0.08;
    const halfAng  = 0.12 + t * 0.07 + noise;

    const ex = Math.cos(exhaustAngle), ey = Math.sin(exhaustAngle);
    const px = -ey, py = ex;

    // Outer glow
    ctx.save();
    const glowLen = plumeLen * 1.3;
    const glowW   = nozzleW * (3 + t);
    const glowGrad = ctx.createRadialGradient(
      nx, ny, 0,
      nx + ex * glowLen * 0.4, ny + ey * glowLen * 0.4, glowLen * 0.85
    );
    glowGrad.addColorStop(0,   `rgba(255,180,60,${0.22 * t})`);
    glowGrad.addColorStop(0.4, `rgba(255,100,20,${0.10 * t})`);
    glowGrad.addColorStop(1,   'rgba(255,60,0,0)');
    ctx.beginPath();
    ctx.ellipse(nx + ex * glowLen * 0.4, ny + ey * glowLen * 0.4,
                glowLen * 0.45, glowW * 0.55, exhaustAngle, 0, Math.PI * 2);
    ctx.fillStyle = glowGrad; ctx.fill();
    ctx.restore();

    // Main plume cone
    const midLen = plumeLen * 0.3;
    const midW   = nozzleW * (2.0 + t) / 2;
    const NL  = [nx - px * nozzleW / 2, ny - py * nozzleW / 2];
    const NR  = [nx + px * nozzleW / 2, ny + py * nozzleW / 2];
    const ML  = [nx + ex * midLen - px * midW, ny + ey * midLen - py * midW];
    const MR  = [nx + ex * midLen + px * midW, ny + ey * midLen + py * midW];
    const TIP = [nx + ex * plumeLen, ny + ey * plumeLen];

    const fGrad = ctx.createLinearGradient(nx, ny, TIP[0], TIP[1]);
    fGrad.addColorStop(0,    `rgba(255,255,220,${0.97 * t})`);
    fGrad.addColorStop(0.08, `rgba(255,220,80,${0.93 * t})`);
    fGrad.addColorStop(0.25, `rgba(255,130,25,${0.88 * t})`);
    fGrad.addColorStop(0.55, `rgba(255,55,8,${0.65 * t})`);
    fGrad.addColorStop(0.85, `rgba(160,25,0,${0.28 * t})`);
    fGrad.addColorStop(1,    'rgba(60,8,0,0)');
    ctx.beginPath();
    ctx.moveTo(NL[0], NL[1]);
    ctx.quadraticCurveTo(ML[0], ML[1], TIP[0], TIP[1]);
    ctx.quadraticCurveTo(MR[0], MR[1], NR[0], NR[1]);
    ctx.closePath();
    ctx.fillStyle = fGrad; ctx.fill();

    // Hot core
    const coreW = nozzleW * 0.22;
    const coreLen = plumeLen * 0.6;
    const cGrad = ctx.createLinearGradient(nx, ny, nx + ex * coreLen, ny + ey * coreLen);
    cGrad.addColorStop(0,   `rgba(255,255,255,${0.92 * t})`);
    cGrad.addColorStop(0.3, `rgba(255,235,160,${0.80 * t})`);
    cGrad.addColorStop(0.7, `rgba(255,160,50,${0.38 * t})`);
    cGrad.addColorStop(1,   'rgba(255,80,0,0)');
    ctx.beginPath();
    ctx.moveTo(nx - px * coreW, ny - py * coreW);
    ctx.lineTo(nx + px * coreW, ny + py * coreW);
    ctx.lineTo(nx + ex * coreLen + px * coreW * 0.1, ny + ey * coreLen + py * coreW * 0.1);
    ctx.lineTo(nx + ex * coreLen - px * coreW * 0.1, ny + ey * coreLen - py * coreW * 0.1);
    ctx.closePath();
    ctx.fillStyle = cGrad; ctx.fill();

    // 3 Mach shock diamonds
    const dSpacing = plumeLen * 0.18;
    for (let i = 0; i < 3; i++) {
      const dist = plumeLen * 0.06 + i * dSpacing;
      if (dist > plumeLen * 0.72) break;
      const frac = dist / plumeLen;
      const dW   = nozzleW * (1.0 - frac * 0.85) * 0.55;
      const dH   = dSpacing * 0.32;
      const cx   = nx + ex * dist, cy = ny + ey * dist;
      const alp  = (1 - frac) * 0.45 * t;
      ctx.beginPath();
      ctx.ellipse(cx, cy, dW * 0.48, dH * 0.38, exhaustAngle, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,235,190,${alp * 0.55})`; ctx.fill();
      ctx.beginPath();
      ctx.ellipse(cx + ex * dH * 0.45, cy + ey * dH * 0.45,
                  dW * 0.22, dH * 0.18, exhaustAngle, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(200,75,0,${alp * 0.38})`; ctx.fill();
    }

    // Occasional spark
    if (Math.random() < 0.2 * t) {
      const sd = Math.random() * plumeLen * 0.45;
      const ss = (Math.random() - 0.5) * nozzleW * 0.7;
      ctx.globalAlpha = 0.75 * t;
      ctx.beginPath();
      ctx.arc(nx + ex * sd + px * ss, ny + ey * sd + py * ss,
              Math.random() * 1.2 + 0.4, 0, Math.PI * 2);
      ctx.fillStyle = '#ffff90'; ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  _drawHUD(ctx, W, H) {
    const b   = this.rocket.body;
    const alt = b.altitude;
    const orb = this.physics.orbitalElements(b);

    // ── Left telemetry panel ────────────────────────────────────────────────
    ctx.fillStyle = 'rgba(8,18,28,0.75)';
    ctx.beginPath(); ctx.roundRect(10, 10, 210, 230, 8); ctx.fill();
    ctx.strokeStyle = 'rgba(80,160,255,0.3)';
    ctx.lineWidth   = 1;
    ctx.stroke();

    const rows = [
      { label: 'ALTITUDE',  value: this._fmtAlt(alt) },
      { label: 'SPEED',     value: `${b.speed.toFixed(1)} m/s` },
      { label: 'VX',        value: `${b.vx.toFixed(1)} m/s` },
      { label: 'VY',        value: `${b.vy.toFixed(1)} m/s` },
      { label: 'THROTTLE',  value: `${(this.rocket.throttle * 100).toFixed(0)}%`, colored: true },
      { label: 'FUEL',      value: `${this.rocket.fuelPercent.toFixed(1)}%` },
      { label: 'MASS',      value: `${(this.rocket.totalMass / 1000).toFixed(2)} t` },
      { label: 'TIME WARP', value: `×${this.timeWarp}` },
    ];

    ctx.textAlign = 'left';
    let ry = 28;
    ctx.fillStyle = 'rgba(100,200,255,0.8)';
    ctx.font = "bold 10px 'DM Mono', monospace";
    ctx.fillText('TELEMETRY', 20, ry); ry += 14;

    for (const row of rows) {
      ctx.fillStyle = '#405868';
      ctx.font = "9px 'DM Mono', monospace";
      ctx.fillText(row.label, 20, ry);
      ctx.fillStyle = row.colored ? this._throttleColor(this.rocket.throttle) : '#c8e0f0';
      ctx.font = "bold 11px 'DM Mono', monospace";
      ctx.fillText(row.value, 100, ry);
      ry += 16;
    }

    // ── Orbital panel ───────────────────────────────────────────────────────
    if (orb && !orb.isOrbiting === false || orb.energy < 0) {
      ctx.fillStyle = 'rgba(8,18,28,0.75)';
      ctx.beginPath(); ctx.roundRect(10, H - 150, 210, 135, 8); ctx.fill();
      ctx.strokeStyle = 'rgba(80,160,255,0.3)'; ctx.lineWidth = 1; ctx.stroke();

      ctx.fillStyle = 'rgba(100,200,255,0.8)';
      ctx.font = "bold 10px 'DM Mono', monospace";
      ctx.fillText('ORBITAL DATA', 20, H - 135);

      const orbRows = [
        { label: 'APOAPSIS',  value: orb.apoapsis !== Infinity ? this._fmtAlt(orb.apoapsis) : '∞ (escape)' },
        { label: 'PERIAPSIS', value: orb.periapsis !== null ? this._fmtAlt(orb.periapsis) : '—' },
        { label: 'ECCENTRICITY', value: orb.ecc !== null ? orb.ecc.toFixed(3) : '—' },
        { label: 'STATUS',    value: orb.isOrbiting ? 'IN ORBIT ✓' : (orb.energy >= 0 ? 'ESCAPE' : 'SUBORBITAL') },
      ];

      let ory = H - 118;
      for (const row of orbRows) {
        ctx.fillStyle = '#405868'; ctx.font = "9px 'DM Mono', monospace";
        ctx.fillText(row.label, 20, ory);
        ctx.fillStyle = row.label === 'STATUS' && orb.isOrbiting ? '#80ff80' : '#c8e0f0';
        ctx.font = "bold 11px 'DM Mono', monospace";
        ctx.fillText(row.value, 100, ory);
        ory += 16;
      }
    }

    // ── Throttle slider ─────────────────────────────────────────────────────
    const sl  = this._throttleSliderRect();
    ctx.fillStyle = 'rgba(8,18,28,0.75)';
    ctx.beginPath(); ctx.roundRect(sl.x - 6, sl.y - 20, sl.w + 12, sl.h + 40, 8); ctx.fill();
    ctx.strokeStyle = 'rgba(80,160,255,0.3)'; ctx.lineWidth = 1; ctx.stroke();

    ctx.fillStyle = '#202c38';
    ctx.beginPath(); ctx.roundRect(sl.x, sl.y, sl.w, sl.h, 4); ctx.fill();

    const fillH = sl.h * this.rocket.throttle;
    const grad  = ctx.createLinearGradient(0, sl.y + sl.h, 0, sl.y);
    grad.addColorStop(0, '#ff4020');
    grad.addColorStop(0.5, '#ffa020');
    grad.addColorStop(1, '#80ff40');
    ctx.fillStyle = grad;
    ctx.beginPath(); ctx.roundRect(sl.x, sl.y + sl.h - fillH, sl.w, fillH, 4); ctx.fill();

    ctx.fillStyle = '#c0d8e8'; ctx.font = "bold 8px 'DM Mono', monospace"; ctx.textAlign = 'center';
    ctx.fillText('THR', sl.x + sl.w / 2, sl.y - 8);
    ctx.fillText(`${(this.rocket.throttle * 100).toFixed(0)}%`, sl.x + sl.w / 2, sl.y + sl.h + 14);

    // ── Bottom HUD buttons ──────────────────────────────────────────────────
    this._layoutHudBtns(W, H);
    for (const [key, btn] of Object.entries(this.hudBtns)) {
      this._drawHudBtn(ctx, btn, key);
    }

    // ── Status message ──────────────────────────────────────────────────────
    const r = this.rocket;
    let statusMsg = null;
    if (!this.running) statusMsg = '[ SPACE ] to ignite engines';
    if (r.landed)      statusMsg = '✓ Landed successfully!';
    if (r.crashed)     statusMsg = '✗ Crashed!  [ ESC ] to return';

    if (statusMsg) {
      ctx.fillStyle = r.crashed ? 'rgba(200,50,50,0.85)' : 'rgba(8,18,28,0.85)';
      const msgW = 300;
      ctx.beginPath(); ctx.roundRect(W / 2 - msgW / 2, H / 2 - 22, msgW, 40, 8); ctx.fill();
      ctx.fillStyle = r.crashed ? '#ffaaaa' : '#c0e8ff';
      ctx.font = "bold 13px 'DM Mono', monospace"; ctx.textAlign = 'center';
      ctx.fillText(statusMsg, W / 2, H / 2 + 3);
    }

    // ── Paused overlay ──────────────────────────────────────────────────────
    if (this.paused) {
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#80d0ff';
      ctx.font = "bold 28px 'DM Mono', monospace"; ctx.textAlign = 'center';
      ctx.fillText('PAUSED', W / 2, H / 2);
      ctx.font = "12px 'DM Mono', monospace";
      ctx.fillText('[P] to resume', W / 2, H / 2 + 24);
    }

    // Controls hint (top right)
    ctx.fillStyle = 'rgba(80,120,160,0.6)';
    ctx.font = "9px 'DM Mono', monospace"; ctx.textAlign = 'right';
    const hints = ['A/← tilt right, D/→ left', 'Shift/Ctrl Throttle', '< > Time warp', 'S Stage', 'P Pause', 'ESC Return'];
    for (let i = 0; i < hints.length; i++) {
      ctx.fillText(hints[i], W - 10, 18 + i * 13);
    }
  }

  _layoutHudBtns(W, H) {
    const btns  = this.hudBtns;
    const by    = H - 50;
    const gap   = 8;
    let bx      = W / 2 - 3 * (90 + gap) / 2 - (44 + gap);

    const order = ['launch', 'stage', 'warpDown', 'warpUp', 'orbit', 'reset'];
    for (const key of order) {
      const btn = btns[key];
      btn.x = bx; btn.y = by;
      bx += btn.w + gap;
    }
  }

  _drawHudBtn(ctx, btn, key) {
    const isActive = (key === 'orbit' && this.showOrbit)
                  || (key === 'launch' && this.running);
    ctx.fillStyle = isActive ? 'rgba(40,100,160,0.9)' : 'rgba(15,28,45,0.85)';
    ctx.beginPath(); ctx.roundRect(btn.x, btn.y, btn.w, btn.h, 6); ctx.fill();
    ctx.strokeStyle = isActive ? 'rgba(100,200,255,0.7)' : 'rgba(80,120,160,0.4)';
    ctx.lineWidth   = 1; ctx.stroke();
    ctx.fillStyle   = '#c0dff8';
    ctx.font        = "bold 11px 'DM Mono', monospace";
    ctx.textAlign   = 'center';
    ctx.fillText(btn.label, btn.x + btn.w / 2, btn.y + btn.h / 2 + 4);
  }

  // ── Formatting helpers ─────────────────────────────────────────────────────

  _fmtAlt(m) {
    if (Math.abs(m) >= 1_000_000) return `${(m / 1_000_000).toFixed(2)} Mm`;
    if (Math.abs(m) >= 1_000)    return `${(m / 1_000).toFixed(2)} km`;
    return `${m.toFixed(1)} m`;
  }

  _throttleColor(t) {
    if (t < 0.01) return '#606880';
    if (t < 0.5)  return '#ffd080';
    return '#ff8040';
  }
}

// ─── GameController ───────────────────────────────────────────────────────────

/**
 * Top-level controller.
 * Manages the canvas element and switches between Builder and Flight scenes.
 */
class GameController {
  constructor() {
    this.canvas = document.getElementById('gameCanvas');
    this.resize();
    window.addEventListener('resize', () => this.resize());

    this.scene = null;
    this._showBuilder();
  }

  resize() {
    this.canvas.width  = window.innerWidth;
    this.canvas.height = window.innerHeight;
  }

  _showBuilder(parts = null) {
    if (this.scene?.destroy) this.scene.destroy();
    this.scene = new RocketBuilder(this.canvas, (builtParts) => {
      this._showFlight(builtParts);
    });
    if (parts) this.scene.loadDesign(parts);
  }

  _showFlight(parts) {
    if (this.scene?.destroy) this.scene.destroy();
    this.scene = new FlightScene(this.canvas, parts, () => {
      this._showBuilder(parts);
    });
  }
}

// Bootstrap on DOM ready
window.addEventListener('DOMContentLoaded', () => {
  window._game = new GameController();
});

window.FlightScene    = FlightScene;
window.GameController = GameController;
