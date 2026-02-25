/**
 * rocket.js — Rocket part definitions and assembled rocket management
 *
 * Covers:
 *   - Part catalog (pod, tank, engine, decoupler, fins, legs)
 *   - RocketPart class with render methods
 *   - AssembledRocket class: staged flight, fuel tracking, mass calculation
 */

'use strict';

// ─── Part catalog ─────────────────────────────────────────────────────────────

/**
 * Each part definition:
 *   id        – unique string key
 *   name      – display label
 *   category  – 'structural' | 'propulsion' | 'control' | 'utility'
 *   width     – visual width  (builder units)
 *   height    – visual height (builder units)
 *   dryMass   – kg
 *   fuelMass  – kg (0 if not a tank)
 *   thrust    – N  (0 if not an engine)
 *   isp       – s  (specific impulse; 0 if no engine)
 *   dragArea  – m² (cross-sectional drag contribution)
 *   color     – primary fill color
 *   accent    – secondary / detail color
 */
const PART_CATALOG = {
  command_pod: {
    id: 'command_pod', name: 'Command Pod',
    category: 'control',
    width: 60, height: 70,
    dryMass: 840, fuelMass: 0,
    thrust: 0, isp: 0,
    dragArea: 1.2,
    color: '#b0c4d8', accent: '#7a9ab8',
    description: 'Crew capsule. Must sit atop the rocket.',
  },
  fuel_tank_large: {
    id: 'fuel_tank_large', name: 'Large Fuel Tank',
    category: 'structural',
    width: 60, height: 100,
    dryMass: 450, fuelMass: 9000,
    thrust: 0, isp: 0,
    dragArea: 0.8,
    color: '#d0dce8', accent: '#a0b4c0',
    description: 'High-capacity kerosene/LOX tank.',
  },
  fuel_tank_small: {
    id: 'fuel_tank_small', name: 'Small Fuel Tank',
    category: 'structural',
    width: 60, height: 60,
    dryMass: 180, fuelMass: 3600,
    thrust: 0, isp: 0,
    dragArea: 0.8,
    color: '#d8e4ec', accent: '#a8bcc8',
    description: 'Compact fuel tank for upper stages.',
  },
  engine_main: {
    id: 'engine_main', name: 'Merlin Engine',
    category: 'propulsion',
    width: 60, height: 55,
    dryMass: 470, fuelMass: 0,
    thrust: 845_000, isp: 311,
    dragArea: 0.6,
    color: '#8a9aa8', accent: '#60707c',
    description: 'Powerful first-stage engine. High thrust.',
  },
  engine_vacuum: {
    id: 'engine_vacuum', name: 'Vacuum Engine',
    category: 'propulsion',
    width: 60, height: 70,
    dryMass: 260, fuelMass: 0,
    thrust: 180_000, isp: 348,
    dragArea: 0.4,
    color: '#7a8898', accent: '#506070',
    description: 'Optimised for vacuum. High Isp.',
  },
  decoupler: {
    id: 'decoupler', name: 'Stage Decoupler',
    category: 'structural',
    width: 60, height: 20,
    dryMass: 80, fuelMass: 0,
    thrust: 0, isp: 0,
    dragArea: 0.8,
    color: '#e8c060', accent: '#c09030',
    description: 'Separates stages. Activates on staging.',
  },
  fins: {
    id: 'fins', name: 'Aerodynamic Fins',
    category: 'utility',
    width: 90, height: 50,
    dryMass: 120, fuelMass: 0,
    thrust: 0, isp: 0,
    dragArea: 1.2,
    color: '#788898', accent: '#506070',
    description: 'Improves aerodynamic stability.',
  },
  landing_legs: {
    id: 'landing_legs', name: 'Landing Legs',
    category: 'utility',
    width: 90, height: 30,
    dryMass: 200, fuelMass: 0,
    thrust: 0, isp: 0,
    dragArea: 0.5,
    color: '#909090', accent: '#606060',
    description: 'Deploy on landing. Prevents tip-over.',
  },
};

// ─── RocketPart class ─────────────────────────────────────────────────────────

class RocketPart {
  /**
   * @param {string} defId  – key in PART_CATALOG
   * @param {number} x      – centre x in builder canvas
   * @param {number} y      – centre y in builder canvas
   */
  constructor(defId, x = 0, y = 0) {
    this.def   = PART_CATALOG[defId];
    if (!this.def) throw new Error(`Unknown part: ${defId}`);
    this.id    = defId;
    this.x     = x;
    this.y     = y;
    this.fuel  = this.def.fuelMass;   // current fuel (kg)
    this.active = true;               // false when staged away
    this.engineActive = false;        // true when firing
    // Unique instance id
    this.uid   = Math.random().toString(36).slice(2);
  }

  get width()    { return this.def.width; }
  get height()   { return this.def.height; }
  get dryMass()  { return this.def.dryMass; }
  get maxFuel()  { return this.def.fuelMass; }
  get thrust()   { return this.def.thrust; }
  get isp()      { return this.def.isp; }
  get isEngine() { return this.def.thrust > 0; }
  get isTank()   { return this.def.fuelMass > 0; }
  get isDecoupler() { return this.id === 'decoupler'; }

  /** Total current mass (kg) */
  get totalMass() { return this.dryMass + this.fuel; }

  // ── Rendering ──────────────────────────────────────────────────────────────

  /**
   * Draw the part centred at (cx, cy) on a 2D canvas context.
   * @param {CanvasRenderingContext2D} ctx
   * @param {number} cx
   * @param {number} cy
   * @param {number} scale  – pixels per builder-unit
   * @param {boolean} selected
   */
  draw(ctx, cx, cy, scale = 1, selected = false) {
    const w = this.width  * scale;
    const h = this.height * scale;
    const x = cx - w / 2;
    const y = cy - h / 2;

    ctx.save();

    // Selection glow
    if (selected) {
      ctx.shadowColor = '#4af';
      ctx.shadowBlur  = 12;
    }

    switch (this.id) {
      case 'command_pod':   this._drawPod(ctx, x, y, w, h); break;
      case 'fuel_tank_large':
      case 'fuel_tank_small': this._drawTank(ctx, x, y, w, h); break;
      case 'engine_main':
      case 'engine_vacuum': this._drawEngine(ctx, x, y, w, h); break;
      case 'decoupler':     this._drawDecoupler(ctx, x, y, w, h); break;
      case 'fins':          this._drawFins(ctx, x, y, w, h); break;
      case 'landing_legs':  this._drawLegs(ctx, x, y, w, h); break;
      default:              this._drawGeneric(ctx, x, y, w, h); break;
    }

    // Fuel fill indicator for tanks
    if (this.isTank && this.maxFuel > 0) {
      const ratio = this.fuel / this.maxFuel;
      ctx.fillStyle = 'rgba(100,200,255,0.25)';
      ctx.fillRect(x + w * 0.15, y + h * (1 - ratio) * 0.85 + h * 0.075,
                   w * 0.7, h * 0.85 * ratio);
    }

    ctx.restore();
  }

  _drawPod(ctx, x, y, w, h) {
    // Capsule shape: rounded top, flat bottom
    ctx.beginPath();
    ctx.moveTo(x + w * 0.1, y + h);
    ctx.lineTo(x + w * 0.9, y + h);
    ctx.lineTo(x + w * 0.85, y + h * 0.4);
    ctx.quadraticCurveTo(x + w * 0.5, y - h * 0.05, x + w * 0.15, y + h * 0.4);
    ctx.closePath();
    ctx.fillStyle = this.def.color;
    ctx.fill();
    ctx.strokeStyle = this.def.accent;
    ctx.lineWidth = 2;
    ctx.stroke();
    // Window
    ctx.beginPath();
    ctx.arc(x + w * 0.5, y + h * 0.45, w * 0.14, 0, Math.PI * 2);
    ctx.fillStyle = '#c8eeff';
    ctx.fill();
    ctx.strokeStyle = '#6a8899';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  _drawTank(ctx, x, y, w, h) {
    const r = w * 0.08;
    ctx.beginPath();
    ctx.roundRect(x + w * 0.05, y, w * 0.9, h, r);
    ctx.fillStyle = this.def.color;
    ctx.fill();
    ctx.strokeStyle = this.def.accent;
    ctx.lineWidth = 2;
    ctx.stroke();
    // Ring details
    for (let i = 1; i <= 2; i++) {
      const ry = y + h * (i / 3);
      ctx.beginPath();
      ctx.moveTo(x + w * 0.05, ry);
      ctx.lineTo(x + w * 0.95, ry);
      ctx.strokeStyle = this.def.accent + '88';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    // Label
    ctx.fillStyle = '#667788';
    ctx.font = `bold ${Math.max(9, w * 0.18)}px monospace`;
    ctx.textAlign = 'center';
    ctx.fillText('FUEL', x + w * 0.5, y + h * 0.55);
  }

  _drawEngine(ctx, x, y, w, h) {
    const isVac = this.id === 'engine_vacuum';
    const nozzleW = isVac ? w * 1.1 : w * 0.7;
    // Engine bell
    ctx.beginPath();
    ctx.moveTo(x + w * 0.2, y);
    ctx.lineTo(x + w * 0.8, y);
    ctx.lineTo(x + w * 0.5 + nozzleW / 2, y + h);
    ctx.lineTo(x + w * 0.5 - nozzleW / 2, y + h);
    ctx.closePath();
    ctx.fillStyle = this.def.color;
    ctx.fill();
    ctx.strokeStyle = this.def.accent;
    ctx.lineWidth = 2;
    ctx.stroke();
    // Turbopump body
    ctx.beginPath();
    ctx.roundRect(x + w * 0.25, y, w * 0.5, h * 0.35, 4);
    ctx.fillStyle = this.def.accent;
    ctx.fill();
    // Glow when firing
    if (this.engineActive) {
      ctx.beginPath();
      ctx.ellipse(x + w * 0.5, y + h, nozzleW * 0.4, h * 0.25, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,160,40,0.7)';
      ctx.fill();
    }
  }

  _drawDecoupler(ctx, x, y, w, h) {
    ctx.beginPath();
    ctx.roundRect(x + w * 0.05, y + h * 0.15, w * 0.9, h * 0.7, 3);
    ctx.fillStyle = this.def.color;
    ctx.fill();
    ctx.strokeStyle = this.def.accent;
    ctx.lineWidth = 2;
    ctx.stroke();
    // Chevron marks
    ctx.strokeStyle = '#c09030';
    ctx.lineWidth = 2;
    for (let i = 0; i < 3; i++) {
      const bx = x + w * (0.25 + i * 0.25);
      ctx.beginPath();
      ctx.moveTo(bx - w * 0.06, y + h * 0.3);
      ctx.lineTo(bx,            y + h * 0.5);
      ctx.lineTo(bx + w * 0.06, y + h * 0.3);
      ctx.stroke();
    }
  }

  _drawFins(ctx, x, y, w, h) {
    // Left fin
    ctx.beginPath();
    ctx.moveTo(x + w * 0.35, y);
    ctx.lineTo(x + w * 0.35, y + h * 0.9);
    ctx.lineTo(x,            y + h);
    ctx.closePath();
    ctx.fillStyle = this.def.color;
    ctx.fill();
    ctx.strokeStyle = this.def.accent; ctx.lineWidth = 1.5; ctx.stroke();
    // Right fin
    ctx.beginPath();
    ctx.moveTo(x + w * 0.65, y);
    ctx.lineTo(x + w * 0.65, y + h * 0.9);
    ctx.lineTo(x + w,        y + h);
    ctx.closePath();
    ctx.fillStyle = this.def.color; ctx.fill();
    ctx.strokeStyle = this.def.accent; ctx.stroke();
  }

  _drawLegs(ctx, x, y, w, h) {
    // Centre strut
    ctx.fillStyle = this.def.color;
    ctx.fillRect(x + w * 0.38, y, w * 0.24, h * 0.6);
    // Left leg
    ctx.beginPath();
    ctx.moveTo(x + w * 0.38, y + h * 0.2);
    ctx.lineTo(x + w * 0.05, y + h);
    ctx.strokeStyle = this.def.accent; ctx.lineWidth = 4; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + w * 0.05, y + h); ctx.lineTo(x + w * 0.2, y + h);
    ctx.lineWidth = 3; ctx.stroke();
    // Right leg
    ctx.beginPath();
    ctx.moveTo(x + w * 0.62, y + h * 0.2);
    ctx.lineTo(x + w * 0.95, y + h);
    ctx.strokeStyle = this.def.accent; ctx.lineWidth = 4; ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x + w * 0.95, y + h); ctx.lineTo(x + w * 0.8, y + h);
    ctx.lineWidth = 3; ctx.stroke();
  }

  _drawGeneric(ctx, x, y, w, h) {
    ctx.fillStyle = this.def.color;
    ctx.strokeStyle = this.def.accent;
    ctx.lineWidth = 2;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
  }
}

// ─── AssembledRocket class ────────────────────────────────────────────────────

/**
 * Manages a built rocket during flight.
 */
class AssembledRocket {
  constructor(parts, body) {
    // parts is a flat array of RocketPart objects.
    // Radial (side-mounted) parts have .radial = { side:'L'|'R', attachIdx }
    // set on them by the builder/flight scene.
    // We unpack them into consistent wrapper objects: { part, side, attachIdx, _separated }.
    this.coreParts   = parts.filter(p => !p.radial);
    this.radialParts = parts
      .filter(p => p.radial)
      .map(p => ({ part: p, side: p.radial.side, attachIdx: p.radial.attachIdx, _separated: false }));

    this.body    = body;
    this.stages  = this._buildStages(this.coreParts);
    this.throttle = 1.0;
    this.landed   = false;
    this.crashed  = false;
  }

  // ── Stage construction ────────────────────────────────────────────────────

  /**
   * Split core parts into stages at decoupler boundaries.
   * parts[0] = TOP. Decoupler goes with the stage BELOW it (gets jettisoned).
   *
   * Example stack top→bottom: [Pod, Tank, Decoupler, Tank, Engine]
   *   Stage 0 (top):    [Pod, Tank]         — kept last, separated last
   *   Stage 1 (bottom): [Decoupler, Tank, Engine] — separated first
   *
   * So when we encounter a decoupler while iterating top→bottom,
   * the current buffer becomes a stage ABOVE the decoupler, and we
   * start a new buffer beginning with the decoupler itself.
   */
  _buildStages(parts) {
    const stages  = [];
    let   current = [];
    for (const p of parts) {
      if (p.isDecoupler && current.length > 0) {
        // Close the stage above this decoupler
        stages.push({ parts: current, separated: false });
        current = [p];   // decoupler starts the next (lower) stage
      } else {
        current.push(p);
      }
    }
    if (current.length) stages.push({ parts: current, separated: false });
    // stages[0] = topmost, stages[last] = bottommost (has the decoupler at top)
    return stages;
  }

  // ── Active parts ──────────────────────────────────────────────────────────

  /** Core parts not yet staged away */
  get activeCoreparts() {
    return this.stages.filter(s => !s.separated).flatMap(s => s.parts);
  }

  /** All active parts including radials */
  get activeParts() {
    const core    = this.activeCoreparts;
    const radials = this.radialParts.filter(r => !r._separated).map(r => r.part);
    return [...core, ...radials];
  }

  get totalMass()    { return this.activeParts.reduce((s, p) => s + p.totalMass, 0); }
  get maxThrust()    { return this.activeParts.filter(p => p.isEngine).reduce((s, p) => s + p.thrust, 0); }
  get currentThrust(){ return this.maxThrust * this.throttle; }
  get dragArea()     { return this.activeParts.reduce((s, p) => s + p.def.dragArea, 0); }

  get massFlowRate() {
    let flow = 0;
    for (const p of this.activeParts) {
      if (p.isEngine) flow += (p.thrust * this.throttle) / (p.isp * 9.81);
    }
    return flow;
  }

  // ── Fuel ──────────────────────────────────────────────────────────────────

  consumeFuel(dt) {
    const needed = this.massFlowRate * dt;
    if (needed <= 0) return false;
    const tanks = this.activeParts.filter(p => p.isTank && p.fuel > 0);
    if (!tanks.length) return false;
    const totalFuel = tanks.reduce((s, t) => s + t.fuel, 0);
    const consumed  = Math.min(needed, totalFuel);
    const ratio     = consumed / totalFuel;
    for (const tank of tanks) { tank.fuel = Math.max(0, tank.fuel - tank.fuel * ratio); }
    this.body.mass = this.totalMass;
    return true;
  }

  // ── Staging ───────────────────────────────────────────────────────────────

  /**
   * Separate the bottommost active stage.
   * The bottom stage includes the decoupler at its top, so the decoupler
   * is discarded with the jettisoned hardware.
   */
  activateStage() {
    // Separate the bottommost stage that begins with a decoupler.
    // Stages without a leading decoupler (the topmost payload stage) are never jettisoned.
    for (let i = this.stages.length - 1; i >= 0; i--) {
      const s = this.stages[i];
      if (!s.separated && s.parts.length > 0 && s.parts[0].isDecoupler) {
        s.separated = true;
        this.body.mass = this.totalMass;
        return true;
      }
    }
    // After all core stages done, jettison radial boosters one at a time
    const liveRadial = this.radialParts.find(r => !r._separated);
    if (liveRadial) {
      liveRadial._separated = true;
      this.body.mass = this.totalMass;
      return true;
    }
    return false;
  }

  get enginesActive() {
    if (this.throttle <= 0) return false;
    const ap = this.activeParts;
    return ap.some(p => p.isTank && p.fuel > 0) || ap.some(p => p.isEngine && !ap.some(q => q.isTank));
  }

  checkLanding() {
    if (this.body.altitude <= 0) {
      this.landed  = this.body.speed < 15;
      this.crashed = !this.landed;
      return true;
    }
    return false;
  }

  get twRatio()      { return this.totalMass > 0 ? this.maxThrust / (this.totalMass * 9.81) : 0; }
  get fuelPercent()  {
    const tanks = this.activeParts.filter(p => p.isTank);
    const cur = tanks.reduce((s, t) => s + t.fuel, 0);
    const max = tanks.reduce((s, t) => s + t.maxFuel, 0);
    return max > 0 ? (cur / max) * 100 : 0;
  }
}

window.PART_CATALOG    = PART_CATALOG;
window.RocketPart      = RocketPart;
window.AssembledRocket = AssembledRocket;
