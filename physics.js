/**
 * physics.js — Core physics engine for Spaceflight Simulator
 *
 * Implements:
 *   - 2D Newtonian mechanics (F = ma)
 *   - Inverse-square gravity (μ / r²) centred on planet origin
 *   - Atmospheric drag (exponential density falloff with altitude)
 *   - Orbital parameter calculation (apoapsis, periapsis, eccentricity)
 *   - Trajectory prediction (Euler integration, 500-step lookahead)
 */

'use strict';

// ─── Planet constants ────────────────────────────────────────────────────────

const PLANET = {
  radius:    6_371_000,     // metres  (Earth-scale)
  GM:        3.986e14,      // m³/s²   (gravitational parameter μ)
  atmHeight: 100_000,       // metres  (Kármán line)
  atmDensity0: 1.225,       // kg/m³   sea-level air density
  atmScaleH:   8_500,       // metres  density scale height
  surfaceG:    9.81,        // m/s²    (derived, kept for reference)
};

// ─── PhysicsBody class ───────────────────────────────────────────────────────

class PhysicsBody {
  /**
   * @param {number} x   – world x (metres from planet centre)
   * @param {number} y   – world y (metres from planet centre)
   * @param {number} mass – kg
   */
  constructor(x, y, mass) {
    this.x  = x;   this.y  = y;   // position  (m)
    this.vx = 0;   this.vy = 0;   // velocity  (m/s)
    this.ax = 0;   this.ay = 0;   // acceleration (m/s²)
    this.mass = mass;              // kg
    this.angle = 0;                // radians, nose-up = 0
    this.angularVel = 0;           // rad/s
  }

  /** Radial distance from planet centre (m) */
  get radius() { return Math.hypot(this.x, this.y); }

  /** Altitude above surface (m) */
  get altitude() { return this.radius - PLANET.radius; }

  /** Speed (m/s) */
  get speed() { return Math.hypot(this.vx, this.vy); }

  /** Flight path angle above local horizon (rad) */
  get flightPathAngle() {
    const radial  = Math.atan2(this.y, this.x);   // direction outward
    const vel     = Math.atan2(this.vy, this.vx); // velocity direction
    return vel - radial;
  }
}

// ─── PhysicsEngine class ─────────────────────────────────────────────────────

class PhysicsEngine {
  constructor() {
    this.bodies = [];
    this.time   = 0;        // simulation time (s)
    this.paused = false;
  }

  // ── Force calculators ────────────────────────────────────────────────────

  /**
   * Gravity acceleration vector for a body.
   * Uses inverse-square law: a = -μ/r² * r̂
   */
  gravity(body) {
    const r  = body.radius;
    const a  = PLANET.GM / (r * r);
    const nx = body.x / r;
    const ny = body.y / r;
    return { ax: -a * nx, ay: -a * ny };
  }

  /**
   * Atmospheric density at a given altitude (kg/m³).
   * Exponential falloff: ρ = ρ₀ · exp(-h / H)
   */
  atmDensity(altitude) {
    if (altitude >= PLANET.atmHeight) return 0;
    if (altitude < 0) altitude = 0;
    return PLANET.atmDensity0 * Math.exp(-altitude / PLANET.atmScaleH);
  }

  /**
   * Aerodynamic drag acceleration.
   * F_drag = ½ · ρ · v² · Cd · A
   * Here Cd·A (drag area) scales with rocket cross-section.
   */
  drag(body, dragArea = 4, Cd = 0.5) {
    const rho  = this.atmDensity(body.altitude);
    const v2   = body.vx * body.vx + body.vy * body.vy;
    if (v2 < 1e-6 || rho < 1e-10) return { ax: 0, ay: 0 };
    const v    = Math.sqrt(v2);
    const fMag = 0.5 * rho * v2 * Cd * dragArea;   // Newtons
    const aMag = fMag / body.mass;
    // Drag opposes velocity direction
    return { ax: -aMag * (body.vx / v), ay: -aMag * (body.vy / v) };
  }

  /**
   * Thrust acceleration from active engines.
   * thrust is in Newtons, angle is rocket orientation (radians from +y upward).
   */
  thrustAccel(body, thrustN) {
    if (thrustN <= 0) return { ax: 0, ay: 0 };
    // Rocket nose points in direction of body.angle
    // angle = 0 means pointing UP (+y in world)
    const ax = Math.sin(body.angle) * thrustN / body.mass * -1; // +angle tilts right → thrust left component
    const ay = Math.cos(body.angle) * thrustN / body.mass;
    return { ax, ay };
  }

  // ── Integration ──────────────────────────────────────────────────────────

  /**
   * Integrate one physics step for a body.
   * Uses semi-implicit (symplectic) Euler for energy conservation.
   *
   * @param {PhysicsBody} body
   * @param {number} dt          – timestep seconds
   * @param {number} thrustN     – thrust in Newtons
   * @param {number} dragArea    – effective frontal area m²
   */
  step(body, dt, thrustN = 0, dragArea = 4) {
    const g  = this.gravity(body);
    const d  = this.drag(body, dragArea);
    const t  = this.thrustAccel(body, thrustN);

    body.ax = g.ax + d.ax + t.ax;
    body.ay = g.ay + d.ay + t.ay;

    // Symplectic Euler: update velocity first, then position
    body.vx += body.ax * dt;
    body.vy += body.ay * dt;
    body.x  += body.vx * dt;
    body.y  += body.vy * dt;

    // Propagate angular velocity
    body.angle += body.angularVel * dt;

    this.time += dt;
  }

  // ── Orbital mechanics ────────────────────────────────────────────────────

  /**
   * Compute Keplerian orbital elements from state vectors.
   * Returns { sma, ecc, apoapsis, periapsis, period, isOrbiting }
   */
  orbitalElements(body) {
    const μ  = PLANET.GM;
    const r  = body.radius;
    const v2 = body.vx * body.vx + body.vy * body.vy;
    const v  = Math.sqrt(v2);

    // Specific orbital energy ε = v²/2 - μ/r
    const energy = v2 / 2 - μ / r;

    if (energy >= 0) {
      // Hyperbolic/escape trajectory
      return { sma: Infinity, ecc: null, apoapsis: Infinity, periapsis: null, isOrbiting: false, energy };
    }

    // Semi-major axis: a = -μ / (2ε)
    const sma = -μ / (2 * energy);

    // Specific angular momentum h = r × v (2D cross product)
    const h = body.x * body.vy - body.y * body.vx;

    // Eccentricity magnitude from vis-viva and angular momentum
    // e = sqrt(1 - h²/(μ·a))
    const eccSq = 1 - (h * h) / (μ * sma);
    const ecc   = eccSq < 0 ? 0 : Math.sqrt(eccSq);

    const apoapsis  = sma * (1 + ecc) - PLANET.radius;   // altitude
    const periapsis = sma * (1 - ecc) - PLANET.radius;   // altitude

    const period = 2 * Math.PI * Math.sqrt(Math.pow(sma, 3) / μ);

    const isOrbiting = periapsis > 0;   // periapsis above surface

    return { sma, ecc, h, apoapsis, periapsis, period, isOrbiting, energy };
  }

  /**
   * Predict future trajectory positions for display.
   * Returns array of {x, y} world positions.
   *
   * @param {PhysicsBody} body      – current state (will not be modified)
   * @param {number}      steps     – number of prediction steps
   * @param {number}      dt        – prediction timestep (s)
   */
  predictTrajectory(body, steps = 500, dt = 10) {
    const pts = [];
    // Copy state into temporary variables
    let x  = body.x,  y  = body.y;
    let vx = body.vx, vy = body.vy;

    for (let i = 0; i < steps; i++) {
      const r  = Math.hypot(x, y);
      if (r < PLANET.radius) break;   // hit the ground

      const a   = PLANET.GM / (r * r);
      const nx  = x / r, ny = y / r;
      const ax  = -a * nx;
      const ay  = -a * ny;

      vx += ax * dt;
      vy += ay * dt;
      x  += vx * dt;
      y  += vy * dt;

      pts.push({ x, y });
    }
    return pts;
  }

  /**
   * Find apoapsis and periapsis screen positions on a predicted trajectory.
   */
  findApsides(trajectory) {
    let apPt = null, pePt = null;
    let maxR = -Infinity, minR = Infinity;
    for (const pt of trajectory) {
      const r = Math.hypot(pt.x, pt.y);
      if (r > maxR) { maxR = r; apPt = pt; }
      if (r < minR) { minR = r; pePt = pt; }
    }
    return { apoapsisPt: apPt, periapsisPt: pePt };
  }
}

// ─── Exports ─────────────────────────────────────────────────────────────────

// Attach to global scope (no bundler used)
window.PLANET        = PLANET;
window.PhysicsBody   = PhysicsBody;
window.PhysicsEngine = PhysicsEngine;
