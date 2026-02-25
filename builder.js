/**
 * builder.js — Rocket Builder (v3)
 *
 * New in v3:
 *   - Side-mount zones: drop parts to the LEFT or RIGHT of the main stack
 *     to attach them as radial boosters/tanks/engines.
 *   - Radial parts are stored with { side:'L'|'R', attachIdx } and rendered
 *     offset from the core column in the builder and in flight.
 *   - Scroll to zoom, drop-indicator line, part ordering all preserved.
 */

'use strict';

class RocketBuilder {
  constructor(canvas, onLaunch) {
    this.canvas   = canvas;
    this.ctx      = canvas.getContext('2d');
    this.onLaunch = onLaunch;

    this.PALETTE_W = 160;
    this.STATS_W   = 180;

    this.viewZoom    = 1.0;
    this.viewOffsetY = 0;
    this.BASE_SCALE  = 0.9;

    // Core stack: index 0 = TOP (pod/nose), last = bottom (engine)
    this.coreParts   = [];
    // Radial parts: [{ part: RocketPart, side: 'L'|'R', attachIdx: number }]
    this.radialParts = [];

    // Drag state
    this.dragPart      = null;
    this.dragScreenX   = 0;
    this.dragScreenY   = 0;
    this.dragOffX      = 0;
    this.dragOffY      = 0;
    this.insertIndex   = -1;   // for core drops
    this.dragZone      = 'core'; // 'core' | 'left' | 'right'
    this.radialAttach  = 0;    // which core index to attach to

    this.selectedCore   = -1;
    this.selectedRadial = -1;
    this.symmetryMode   = false;   // when true, side parts are mirrored automatically
    this.hoverPalette   = null;
    this.paletteEntries = [];
    this.launchBtn      = { x: 0, y: 0, w: 130, h: 40 };
    this.symmetryBtn    = null;

    this._active = true;
    this._bindEvents();
    this._resize();
    window.addEventListener('resize', () => this._resize());
    this._loop();
  }

  /** Call this before handing the canvas to FlightScene */
  destroy() { this._active = false; }

  // ── Layout geometry ────────────────────────────────────────────────────────

  _resize() {
    this.canvas.width  = window.innerWidth;
    this.canvas.height = window.innerHeight;
  }

  get _colX() {
    return this.PALETTE_W + (this.canvas.width - this.PALETTE_W - this.STATS_W) / 2;
  }

  get _scale() { return this.BASE_SCALE * this.viewZoom; }

  // How wide is the side-mount zone on each side (screen pixels)
  get _sideZoneW() { return 90 * this.viewZoom; }

  _stackHeight() {
    return this.coreParts.reduce((s, p) => s + p.height * this._scale, 0);
  }

  _stackToScreenY(sy) {
    const areaTop = 60;
    const areaH   = this.canvas.height - areaTop - 60;
    const centreY = areaTop + areaH / 2;
    return centreY + (sy - this._stackHeight() / 2) - this.viewOffsetY;
  }

  _screenToStackY(screenY) {
    const areaTop = 60;
    const areaH   = this.canvas.height - areaTop - 60;
    const centreY = areaTop + areaH / 2;
    return (screenY - centreY + this.viewOffsetY) + this._stackHeight() / 2;
  }

  _partCentresY() {
    const centres = [];
    let y = 0;
    for (const p of this.coreParts) {
      const h = p.height * this._scale;
      centres.push(y + h / 2);
      y += h;
    }
    return centres;
  }

  _insertIndexForScreenY(screenY) {
    const sy      = this._screenToStackY(screenY);
    const centres = this._partCentresY();
    for (let i = 0; i < centres.length; i++) {
      if (sy < centres[i]) return i;
    }
    return centres.length;
  }

  _closestCoreIndexForScreenY(screenY) {
    const sy      = this._screenToStackY(screenY);
    const centres = this._partCentresY();
    if (!centres.length) return 0;
    let best = 0, bestDist = Infinity;
    for (let i = 0; i < centres.length; i++) {
      const d = Math.abs(centres[i] - sy);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    return best;
  }

  _dropLineY() {
    const idx   = this.insertIndex;
    const scale = this._scale;
    let stackY  = 0;
    for (let i = 0; i < this.coreParts.length; i++) {
      if (i === idx) return this._stackToScreenY(stackY);
      stackY += this.coreParts[i].height * scale;
    }
    return this._stackToScreenY(stackY);
  }

  // Half-width of the widest core part (determines core column hit area)
  get _coreHW() {
    const maxW = this.coreParts.reduce((m, p) => Math.max(m, p.width), 60);
    return maxW * this._scale / 2;
  }

  // Determine drop zone from screen X
  _zoneFromX(x) {
    const col  = this._colX;
    const hw   = this._coreHW + 10;
    const side = this._sideZoneW;
    if (x > col - hw - side && x < col - hw) return 'left';
    if (x > col + hw         && x < col + hw + side) return 'right';
    if (x >= col - hw && x <= col + hw) return 'core';
    return null;
  }

  // ── Events ─────────────────────────────────────────────────────────────────

  _bindEvents() {
    const c = this.canvas;
    c.addEventListener('mousedown',  e => this._onDown(this._relXY(e)));
    c.addEventListener('mousemove',  e => this._onMove(this._relXY(e)));
    c.addEventListener('mouseup',    e => this._onUp(this._relXY(e)));
    c.addEventListener('mouseleave', e => this._onUp(this._relXY(e)));
    c.addEventListener('wheel',      e => this._onWheel(e), { passive: false });
    c.addEventListener('touchstart', e => { e.preventDefault(); this._onDown(this._relTouch(e)); }, { passive: false });
    c.addEventListener('touchmove',  e => { e.preventDefault(); this._onMove(this._relTouch(e)); }, { passive: false });
    c.addEventListener('touchend',   e => { e.preventDefault(); this._onUp(this._relTouch(e));   }, { passive: false });
    window.addEventListener('keydown', e => {
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (this.selectedCore >= 0) {
          this.coreParts.splice(this.selectedCore, 1);
          this.selectedCore = -1;
        } else if (this.selectedRadial >= 0) {
          const del = this.radialParts[this.selectedRadial];
          this.radialParts.splice(this.selectedRadial, 1);
          // In symmetry mode also delete the paired mirror
          if (this.symmetryMode && del) {
            const mirrorSide = del.side === 'L' ? 'R' : 'L';
            const mi = this.radialParts.findIndex(
              r => r.side === mirrorSide && r.attachIdx === del.attachIdx && r.part.id === del.part.id
            );
            if (mi >= 0) this.radialParts.splice(mi, 1);
          }
          this.selectedRadial = -1;
        }
      }
    });
  }

  _relXY(e)    { const r = this.canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  _relTouch(e) { const t = e.touches[0] || e.changedTouches[0]; return this._relXY(t); }

  _onWheel(e) {
    e.preventDefault();
    const { x } = this._relXY(e);
    if (x < this.PALETTE_W || x > this.canvas.width - this.STATS_W) return;
    const factor = e.deltaY > 0 ? 0.92 : 1.08;
    this.viewZoom = Math.max(0.2, Math.min(4.0, this.viewZoom * factor));
  }

  _onDown({ x, y }) {
    // Launch button
    const lb = this.launchBtn;
    if (x >= lb.x && x <= lb.x + lb.w && y >= lb.y && y <= lb.y + lb.h) {
      if (this._canLaunch()) this._doLaunch();
      return;
    }
    // Symmetry toggle button
    const sb = this.symmetryBtn;
    if (sb && x >= sb.x && x <= sb.x + sb.w && y >= sb.y && y <= sb.y + sb.h) {
      this.symmetryMode = !this.symmetryMode;
      return;
    }

    // Palette → new drag part
    for (const entry of this.paletteEntries) {
      if (x >= entry.x && x <= entry.x + entry.w && y >= entry.y && y <= entry.y + entry.h) {
        this.dragPart    = new RocketPart(entry.defId);
        this.dragOffX    = 0; this.dragOffY = 0;
        this.dragScreenX = x; this.dragScreenY = y;
        this.insertIndex = this._insertIndexForScreenY(y);
        this.dragZone    = 'core';
        return;
      }
    }

    // Check existing radial parts first (they're wider hit area)
    const centres = this._partCentresY();
    for (let i = 0; i < this.radialParts.length; i++) {
      const rp  = this.radialParts[i];
      const aci = Math.min(rp.attachIdx, centres.length - 1);
      const py  = centres.length > 0 ? this._stackToScreenY(centres[aci]) : this._stackToScreenY(0);
      const coreHW = (this.coreParts[aci]?.width || 60) * this._scale / 2;
      const offX   = (coreHW + rp.part.width * this._scale / 2 + 8) * (rp.side === 'L' ? -1 : 1);
      const px     = this._colX + offX;
      const hw     = rp.part.width  * this._scale / 2;
      const hh     = rp.part.height * this._scale / 2;
      if (x >= px - hw && x <= px + hw && y >= py - hh && y <= py + hh) {
        this.selectedRadial = i;
        this.selectedCore   = -1;
        this.dragPart       = rp.part;
        this.dragOffX       = x - px; this.dragOffY = y - py;
        this.dragScreenX    = x;      this.dragScreenY = y;
        this.dragZone       = rp.side === 'L' ? 'left' : 'right';
        this.radialParts.splice(i, 1);
        return;
      }
    }

    // Pick up existing core part
    for (let i = 0; i < this.coreParts.length; i++) {
      const p  = this.coreParts[i];
      const hw = p.width  * this._scale / 2;
      const hh = p.height * this._scale / 2;
      const py = this._stackToScreenY(centres[i]);
      if (x >= this._colX - hw && x <= this._colX + hw && y >= py - hh && y <= py + hh) {
        this.selectedCore   = i;
        this.selectedRadial = -1;
        this.dragPart       = p;
        this.dragOffX       = x - this._colX; this.dragOffY = y - py;
        this.dragScreenX    = x;              this.dragScreenY = y;
        this.dragZone       = 'core';
        this.coreParts.splice(i, 1);
        this.insertIndex = this._insertIndexForScreenY(y);
        return;
      }
    }

    this.selectedCore = this.selectedRadial = -1;
  }

  _onMove({ x, y }) {
    this.hoverPalette = null;
    for (const entry of this.paletteEntries) {
      if (x >= entry.x && x <= entry.x + entry.w && y >= entry.y && y <= entry.y + entry.h)
        this.hoverPalette = entry.defId;
    }
    if (!this.dragPart) return;
    this.dragScreenX = x;
    this.dragScreenY = y;

    const zone = this._zoneFromX(x);
    if (zone === 'core') {
      this.dragZone    = 'core';
      this.insertIndex = this._insertIndexForScreenY(y);
    } else if (zone === 'left' || zone === 'right') {
      this.dragZone   = zone;
      this.radialAttach = this._closestCoreIndexForScreenY(y);
      this.insertIndex  = -1;
    } else {
      this.dragZone    = x < this._colX ? 'left' : 'right';
      this.insertIndex = -1;
    }
  }

  _onUp({ x, y }) {
    if (!this.dragPart) return;
    const p = this.dragPart;
    this.dragPart = null;

    if (x <= this.PALETTE_W + 10) { this.insertIndex = -1; return; }

    const zone = this._zoneFromX(x) || this.dragZone;

    if (zone === 'core') {
      const idx = this.insertIndex >= 0 ? this.insertIndex : this.coreParts.length;
      this.coreParts.splice(idx, 0, p);
      this.selectedCore   = idx;
      this.selectedRadial = -1;
    } else {
      // Side mount
      const side      = zone === 'left' ? 'L' : 'R';
      const mirrorSide = side === 'L' ? 'R' : 'L';
      const attachIdx = Math.min(this.radialAttach, Math.max(0, this.coreParts.length - 1));
      this.radialParts.push({ part: p, side, attachIdx });
      this.selectedRadial = this.radialParts.length - 1;
      this.selectedCore   = -1;
      // Symmetry: add mirrored copy on opposite side
      if (this.symmetryMode) {
        const mirror = new RocketPart(p.id);
        mirror.fuel  = mirror.maxFuel;
        this.radialParts.push({ part: mirror, side: mirrorSide, attachIdx });
      }
    }
    this.insertIndex = -1;
  }

  _doLaunch() {
    // Pass clean plain-object descriptors so FlightScene can create fresh parts
    // without circular references or stale builder state.
    const descriptors = [
      ...this.coreParts.map(p => ({ id: p.id })),
      ...this.radialParts.map(rp => ({ id: rp.part.id, radial: { side: rp.side, attachIdx: rp.attachIdx } })),
    ];
    this.onLaunch(descriptors);
  }

  // ── Stats ──────────────────────────────────────────────────────────────────

  _allParts()    { return [...this.coreParts, ...this.radialParts.map(r => r.part)]; }
  _totalMass()   { return this._allParts().reduce((s, p) => s + p.dryMass + p.maxFuel, 0); }
  _totalThrust() { return this._allParts().reduce((s, p) => s + p.thrust, 0); }
  _twRatio()     { const m = this._totalMass(); return m > 0 ? this._totalThrust() / (m * 9.81) : 0; }
  _canLaunch()   { return this._allParts().some(p => p.isEngine) && this._allParts().length >= 2; }

  // ── Render loop ────────────────────────────────────────────────────────────

  _loop() {
    if (!this._active) return;
    this.draw();
    requestAnimationFrame(() => this._loop());
  }

  draw() {
    const ctx = this.ctx;
    const W = this.canvas.width, H = this.canvas.height;

    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, W, H);

    // Grid
    ctx.save();
    ctx.beginPath(); ctx.rect(this.PALETTE_W, 0, W - this.PALETTE_W - this.STATS_W, H); ctx.clip();
    ctx.strokeStyle = 'rgba(255,255,255,0.035)'; ctx.lineWidth = 1;
    for (let gx = this.PALETTE_W; gx <= W - this.STATS_W; gx += 40) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke(); }
    for (let gy = 0; gy <= H; gy += 40) { ctx.beginPath(); ctx.moveTo(this.PALETTE_W, gy); ctx.lineTo(W - this.STATS_W, gy); ctx.stroke(); }
    // Centre column line
    ctx.strokeStyle = 'rgba(100,180,255,0.08)'; ctx.lineWidth = 2; ctx.setLineDash([6, 8]);
    ctx.beginPath(); ctx.moveTo(this._colX, 0); ctx.lineTo(this._colX, H); ctx.stroke();
    ctx.setLineDash([]);
    // Side-mount zone indicators — use same _coreHW as hit-test so they match
    const coreHW = this._coreHW + 10;
    const sideW  = this._sideZoneW;
    ctx.fillStyle = 'rgba(100,200,100,0.04)';
    ctx.fillRect(this._colX - coreHW - sideW, 60, sideW, H - 120);
    ctx.fillRect(this._colX + coreHW,         60, sideW, H - 120);
    ctx.strokeStyle = 'rgba(100,200,100,0.15)'; ctx.lineWidth = 1; ctx.setLineDash([4, 6]);
    ctx.strokeRect(this._colX - coreHW - sideW, 60, sideW, H - 120);
    ctx.strokeRect(this._colX + coreHW,         60, sideW, H - 120);
    ctx.setLineDash([]);
    // Labels
    ctx.fillStyle = 'rgba(100,200,100,0.35)'; ctx.font = "9px 'DM Mono', monospace"; ctx.textAlign = 'center';
    ctx.fillText('◄ SIDE', this._colX - coreHW - sideW / 2, 75);
    ctx.fillText('SIDE ►', this._colX + coreHW + sideW / 2, 75);
    ctx.restore();

    this._drawPalette(ctx, H);
    this._drawStats(ctx, W, H);
    this._drawAssembly(ctx, W, H);
    this._drawLaunchButton(ctx, W, H);

    ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.font = "bold 13px 'DM Mono', monospace"; ctx.textAlign = 'center';
    ctx.fillText('ROCKET BUILDER', this._colX, 22);
    ctx.fillStyle = 'rgba(255,255,255,0.22)'; ctx.font = "10px 'DM Mono', monospace";
    ctx.fillText('Drag to centre column  •  Drag to green zones for side boosters  •  Scroll to zoom', this._colX, 38);
  }

  _drawAssembly(ctx, W, H) {
    const centres = this._partCentresY();

    ctx.save();
    ctx.beginPath(); ctx.rect(this.PALETTE_W, 55, W - this.PALETTE_W - this.STATS_W, H - 55 - 55); ctx.clip();

    // Draw radial parts first (behind core)
    for (let i = 0; i < this.radialParts.length; i++) {
      const rp  = this.radialParts[i];
      const aci = Math.min(rp.attachIdx, centres.length - 1);
      if (centres.length === 0) continue;
      const py  = this._stackToScreenY(centres[aci]);
      const coreHW = (this.coreParts[aci]?.width || 60) * this._scale / 2;
      const offX   = (coreHW + rp.part.width * this._scale / 2 + 8) * (rp.side === 'L' ? -1 : 1);
      const px     = this._colX + offX;
      // Connection strut
      ctx.strokeStyle = 'rgba(120,160,200,0.5)'; ctx.lineWidth = 2; ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(this._colX + (rp.side === 'L' ? -coreHW : coreHW), py);
      ctx.lineTo(px + (rp.side === 'L' ? rp.part.width * this._scale / 2 : -rp.part.width * this._scale / 2), py);
      ctx.stroke(); ctx.setLineDash([]);
      rp.part.draw(ctx, px, py, this._scale, i === this.selectedRadial);
    }

    // Draw core parts
    for (let i = 0; i < this.coreParts.length; i++) {
      const p  = this.coreParts[i];
      const py = this._stackToScreenY(centres[i]);
      p.draw(ctx, this._colX, py, this._scale, i === this.selectedCore);
    }

    // Drop indicator for core
    if (this.dragPart && this.insertIndex >= 0 && this.dragZone === 'core') {
      const lineY = this._dropLineY();
      const ix    = this._colX;
      ctx.strokeStyle = '#60d8ff'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]);
      ctx.beginPath(); ctx.moveTo(ix - 60, lineY); ctx.lineTo(ix + 60, lineY); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#60d8ff';
      ctx.beginPath(); ctx.moveTo(ix - 60, lineY); ctx.lineTo(ix - 51, lineY - 5); ctx.lineTo(ix - 51, lineY + 5); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(ix + 60, lineY); ctx.lineTo(ix + 51, lineY - 5); ctx.lineTo(ix + 51, lineY + 5); ctx.closePath(); ctx.fill();
    }

    // Side-mount indicator
    if (this.dragPart && (this.dragZone === 'left' || this.dragZone === 'right') && this.coreParts.length > 0) {
      const aci  = Math.min(this.radialAttach, centres.length - 1);
      const py   = this._stackToScreenY(centres[aci]);
      const cHW  = (this.coreParts[aci]?.width || 60) * this._scale / 2;
      const offX = (cHW + 12) * (this.dragZone === 'left' ? -1 : 1);
      ctx.strokeStyle = '#80ff80'; ctx.lineWidth = 2; ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(this._colX + (this.dragZone === 'left' ? -cHW : cHW), py);
      ctx.lineTo(this._colX + offX, py);
      ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(128,255,128,0.25)';
      ctx.beginPath(); ctx.arc(this._colX + offX, py, 8, 0, Math.PI * 2); ctx.fill();
    }

    // Ghost drag
    if (this.dragPart) {
      ctx.globalAlpha = 0.65;
      this.dragPart.draw(ctx, this.dragScreenX - this.dragOffX, this.dragScreenY - this.dragOffY, this._scale, false);
      ctx.globalAlpha = 1;
    }

    ctx.restore();

    ctx.fillStyle = 'rgba(80,140,200,0.45)'; ctx.font = "10px 'DM Mono', monospace"; ctx.textAlign = 'right';
    ctx.fillText(`zoom ${(this.viewZoom * 100).toFixed(0)}%`, W - this.STATS_W - 8, H - 62);
  }

  _drawPalette(ctx, H) {
    const W_PAL = this.PALETTE_W;
    ctx.fillStyle = '#111820'; ctx.fillRect(0, 0, W_PAL, H);
    ctx.strokeStyle = 'rgba(100,180,255,0.2)'; ctx.lineWidth = 1; ctx.strokeRect(0, 0, W_PAL, H);
    ctx.fillStyle = 'rgba(100,180,255,0.7)'; ctx.font = "bold 11px 'DM Mono', monospace"; ctx.textAlign = 'center';
    ctx.fillText('PARTS', W_PAL / 2, 22);

    this.paletteEntries = [];
    const ITEM_H = 70, PAD = 8, START_Y = 36;
    const parts = Object.values(PART_CATALOG);
    for (let i = 0; i < parts.length; i++) {
      const def = parts[i];
      const ey = START_Y + i * (ITEM_H + PAD);
      const ex = 6, ew = W_PAL - 12;
      this.paletteEntries.push({ defId: def.id, x: ex, y: ey, w: ew, h: ITEM_H });
      const hover = this.hoverPalette === def.id;
      ctx.fillStyle = hover ? '#1e2c3a' : '#16212c';
      ctx.beginPath(); ctx.roundRect(ex, ey, ew, ITEM_H, 6); ctx.fill();
      ctx.strokeStyle = hover ? 'rgba(100,200,255,0.5)' : 'rgba(80,100,120,0.4)'; ctx.lineWidth = 1; ctx.stroke();
      new RocketPart(def.id).draw(ctx, ex + ew * 0.22, ey + ITEM_H / 2,
        Math.min((ew * 0.38) / def.width, (ITEM_H * 0.75) / def.height), false);
      ctx.fillStyle = '#c8dce8'; ctx.font = `bold ${Math.min(10, ew * 0.09)}px 'DM Mono', monospace`; ctx.textAlign = 'left';
      ctx.fillText(def.name, ex + ew * 0.42, ey + ITEM_H * 0.35);
      ctx.fillStyle = '#6888a0'; ctx.font = "9px 'DM Mono', monospace";
      ctx.fillText(`${(def.dryMass / 1000).toFixed(1)}t dry`, ex + ew * 0.42, ey + ITEM_H * 0.55);
      if (def.fuelMass) ctx.fillText(`${(def.fuelMass / 1000).toFixed(1)}t fuel`, ex + ew * 0.42, ey + ITEM_H * 0.72);
      if (def.thrust)   ctx.fillText(`${(def.thrust / 1000).toFixed(0)} kN`,     ex + ew * 0.42, ey + ITEM_H * 0.72);
    }
  }

  _drawStats(ctx, W, H) {
    const x = W - this.STATS_W;
    ctx.fillStyle = '#111820'; ctx.fillRect(x, 0, this.STATS_W, H);
    ctx.strokeStyle = 'rgba(100,180,255,0.2)'; ctx.lineWidth = 1; ctx.strokeRect(x, 0, this.STATS_W, H);
    ctx.fillStyle = 'rgba(100,180,255,0.7)'; ctx.font = "bold 11px 'DM Mono', monospace"; ctx.textAlign = 'center';
    ctx.fillText('ROCKET STATS', x + this.STATS_W / 2, 22);

    const mass = this._totalMass(), thrust = this._totalThrust(), twr = this._twRatio();
    const allP  = this._allParts();
    const hasPod  = allP.some(p => p.id === 'command_pod');
    const hasEng  = allP.some(p => p.isEngine);
    const hasFuel = allP.some(p => p.isTank);
    const stages  = this.coreParts.filter(p => p.isDecoupler).length + 1;

    const stats = [
      { label: 'Total Mass',   value: `${(mass / 1000).toFixed(2)} t` },
      { label: 'Total Thrust', value: thrust > 0 ? `${(thrust / 1000).toFixed(0)} kN` : '—' },
      { label: 'TWR',          value: twr.toFixed(2), ok: twr >= 1 },
      { label: 'Stages',       value: stages },
      { label: 'Parts',        value: allP.length },
      { label: 'Side boosters',value: this.radialParts.length },
    ];

    const sx = x + 12, sw = this.STATS_W - 24;
    let sy = 44;
    for (const stat of stats) {
      ctx.fillStyle = '#1a2530'; ctx.beginPath(); ctx.roundRect(sx, sy, sw, 32, 4); ctx.fill();
      ctx.fillStyle = '#5c7888'; ctx.font = "9px 'DM Mono', monospace"; ctx.textAlign = 'left';
      ctx.fillText(stat.label.toUpperCase(), sx + 8, sy + 12);
      const col = stat.ok === undefined ? '#d0e8f8' : (stat.ok ? '#80f080' : '#f08080');
      ctx.fillStyle = col; ctx.font = "bold 12px 'DM Mono', monospace";
      ctx.fillText(stat.value, sx + 8, sy + 26);
      sy += 38;
    }

    sy += 6;
    const checks = [
      { ok: hasPod,             label: 'Command pod' },
      { ok: hasEng,             label: 'Engine' },
      { ok: hasFuel,            label: 'Fuel tank' },
      { ok: twr >= 1 && hasEng, label: 'TWR ≥ 1.0' },
    ];
    ctx.fillStyle = 'rgba(100,180,255,0.5)'; ctx.font = "bold 10px 'DM Mono', monospace"; ctx.textAlign = 'left';
    ctx.fillText('CHECKLIST', sx, sy); sy += 14;
    for (const c of checks) {
      ctx.fillStyle = c.ok ? '#60e860' : '#e86060';
      ctx.fillText(`${c.ok ? '✓' : '✗'} ${c.label}`, sx, sy); sy += 15;
    }

    // Stack list
    if (this.coreParts.length) {
      sy = Math.max(sy + 8, H - 13 * Math.min(this.coreParts.length, 8) - 25);
      ctx.fillStyle = 'rgba(100,180,255,0.4)'; ctx.font = "bold 9px 'DM Mono', monospace";
      ctx.fillText('CORE (top→bottom)', sx, sy); sy += 12;
      for (let i = 0; i < Math.min(this.coreParts.length, 7); i++) {
        ctx.fillStyle = i === this.selectedCore ? '#80d0ff' : '#486070';
        ctx.font = "9px 'DM Mono', monospace";
        ctx.fillText(`${i + 1}. ${this.coreParts[i].def.name}`, sx, sy); sy += 12;
      }
    }
  }

  _drawLaunchButton(ctx, W, H) {
    const canL = this._canLaunch();
    const bw = 130, bh = 40;
    const bx = this._colX - bw / 2, by = H - bh - 12;
    this.launchBtn = { x: bx, y: by, w: bw, h: bh };
    if (canL) { ctx.shadowColor = '#60ff80'; ctx.shadowBlur = 18; }
    const grad = ctx.createLinearGradient(bx, by, bx, by + bh);
    grad.addColorStop(0, canL ? '#2a7a40' : '#2a3038');
    grad.addColorStop(1, canL ? '#184828' : '#181e24');
    ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 8);
    ctx.fillStyle = grad; ctx.fill();
    ctx.strokeStyle = canL ? '#60ff80' : '#304050'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = canL ? '#b0ffb8' : '#405060';
    ctx.font = "bold 15px 'DM Mono', monospace"; ctx.textAlign = 'center';
    ctx.fillText(canL ? '🚀  LAUNCH' : 'BUILD ROCKET', bx + bw / 2, by + bh / 2 + 5);

    // Symmetry toggle button — sits left of launch button
    const sw = 110, sh = 34;
    const sx2 = bx - sw - 10, sy2 = by + (bh - sh) / 2;
    this.symmetryBtn = { x: sx2, y: sy2, w: sw, h: sh };
    const on = this.symmetryMode;
    ctx.fillStyle = on ? '#162840' : '#111820';
    ctx.beginPath(); ctx.roundRect(sx2, sy2, sw, sh, 6); ctx.fill();
    ctx.strokeStyle = on ? 'rgba(80,200,255,0.8)' : 'rgba(60,90,120,0.5)';
    ctx.lineWidth = 1.5; ctx.stroke();
    if (on) { ctx.shadowColor = '#40c0ff'; ctx.shadowBlur = 8; }
    ctx.fillStyle = on ? '#80e8ff' : '#405060';
    ctx.font = "bold 11px 'DM Mono', monospace"; ctx.textAlign = 'center';
    ctx.fillText(on ? '⬡ SYMMETRY ON' : '⬡ SYMMETRY', sx2 + sw / 2, sy2 + sh / 2 + 4);
    ctx.shadowBlur = 0;
  }

  loadDesign(parts) {
    this.coreParts   = parts.filter(p => !p.radial).map(p => { const np = new RocketPart(p.id); np.fuel = np.maxFuel; return np; });
    this.radialParts = parts.filter(p =>  p.radial).map(p => {
      const np = new RocketPart(p.id); np.fuel = np.maxFuel;
      return { part: np, side: p.radial.side, attachIdx: p.radial.attachIdx };
    });
  }
}

window.RocketBuilder = RocketBuilder;
