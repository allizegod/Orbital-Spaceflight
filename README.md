# ORBITAL — Spaceflight Simulator

A browser-based 2D spaceflight sandbox built with pure HTML5 Canvas and vanilla JavaScript.

---

## How to Run

1. **Download / unzip** the project folder.
2. Open `index.html` in any modern browser (Chrome, Firefox, Edge, Safari).
   - No server required — it runs entirely locally.
   - If you see a blank screen, make sure all four `.js` files are in the same folder as `index.html`.

---

## File Structure

```
spaceflight/
├── index.html     — Entry point, splash screen, canvas element
├── physics.js     — PhysicsEngine, PhysicsBody, orbital mechanics
├── rocket.js      — PART_CATALOG, RocketPart, AssembledRocket
├── builder.js     — RocketBuilder (drag-and-drop assembly UI)
└── game.js        — FlightScene, Camera, ParticleSystem, HUD, GameController
```

---

## Gameplay

### Rocket Builder
- **Drag** parts from the left palette onto the central assembly column.
- Parts snap together vertically.
- **Delete / Backspace** removes the selected part.
- Stats panel (right) shows total mass, thrust, TWR, and a launch checklist.
- You need at minimum: a **Command Pod** + **Fuel Tank** + **Engine**.
- A **TWR > 1.0** is required to lift off.

### Suggested starter rocket (bottom to top):
1. **Merlin Engine**
2. **Large Fuel Tank** × 2
3. **Stage Decoupler**
4. **Small Fuel Tank**
5. **Vacuum Engine**
6. **Command Pod**

This gives you a two-stage rocket capable of reaching orbit.

### Flight Controls

| Key | Action |
|-----|--------|
| Space | Ignite engines |
| A / ← | Rotate left |
| D / → | Rotate right |
| Shift | Increase throttle |
| Ctrl | Decrease throttle |
| X | Cut throttle |
| S or Z | Activate next stage |
| P | Pause |
| , / . | Time warp down / up |
| ESC | Return to builder |

### Gravity Turn Technique (reaching orbit)
1. Launch vertically until ~15 km altitude.
2. Gradually tilt east (right) to ~45°.
3. Continue building horizontal velocity to ~7,800 m/s.
4. Watch the Apoapsis marker (blue AP) rise — aim for 80+ km.
5. At apoapsis, burn prograde to raise periapsis (orange PE) above 0 km.
6. ✓ **Stable orbit achieved!**

---

## Physics Model

### Newtonian Mechanics
All bodies obey **F = ma**. Each simulation step accumulates:
- **Gravity**: `a = −μ/r² · r̂` (inverse-square, μ = 3.986×10¹⁴ m³/s²)
- **Drag**: `F = ½ρv²CdA` with exponential density falloff `ρ = ρ₀·exp(−h/H)`
- **Thrust**: `a = F_thrust / m` in the rocket's nose direction

Integration uses **semi-implicit (symplectic) Euler** — velocity is updated before position, which conserves orbital energy much better than standard Euler.

### Fuel / Propellant
Mass flow follows the **Tsiolkovsky rocket equation** via specific impulse:
`ṁ = F / (Isp · g₀)`

The rocket's mass decreases as fuel burns, naturally producing the *Oberth effect* and *mass ratio* benefits.

### Orbital Mechanics
Orbital parameters are derived analytically from the state vector at every frame:
- **Specific energy**: `ε = v²/2 − μ/r`
- **Semi-major axis**: `a = −μ / (2ε)`
- **Eccentricity**: `e = √(1 − h²/μa)`  where `h = r × v` (angular momentum)
- **Apoapsis / Periapsis**: `r_{ap,pe} = a(1 ± e) − R_planet`

Trajectory prediction uses a 600-step Euler integration (coast, no thrust) to draw the dashed orbital path.

---

## Part Reference

| Part | Dry Mass | Fuel | Thrust | Isp |
|------|----------|------|--------|-----|
| Command Pod | 840 kg | — | — | — |
| Large Fuel Tank | 450 kg | 9,000 kg | — | — |
| Small Fuel Tank | 180 kg | 3,600 kg | — | — |
| Merlin Engine | 470 kg | — | 845 kN | 311 s |
| Vacuum Engine | 260 kg | — | 180 kN | 348 s |
| Stage Decoupler | 80 kg | — | — | — |
| Fins | 120 kg | — | — | — |
| Landing Legs | 200 kg | — | — | — |

---

## Tips

- Use **time warp (×50–×100)** during long coasting phases.
- **Stage** your decoupler once the first stage runs dry — it dramatically improves ΔV.
- The **Vacuum Engine** has lower thrust but higher Isp — ideal for upper stages.
- Fins add drag and stability in atmosphere; remove them for pure orbital missions.
- Landing requires cutting throttle early and using a low TWR upper stage for controlled descent.

---

*Built with HTML5 Canvas + vanilla JavaScript. No external libraries.*
