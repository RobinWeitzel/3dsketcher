import type { Vec2, Vec3 } from '../geom/vec';
import type { SnapKind } from '../snap/snap';
import type { Viewport } from './viewport';

export interface OverlayLabel { at: Vec3; text: string; dx?: number; dy?: number; strong?: boolean; dim?: boolean }

export interface OverlayState {
  marker?: { at: Vec3; kind: SnapKind } | null;
  guides?: { a: Vec3; b: Vec3 }[];
  labels?: OverlayLabel[];
  /** Dots for already-placed points of the shape in progress. */
  dots?: Vec3[];
  /** Screen-space polyline (e.g. a selection lasso), in canvas px. */
  lasso?: Vec2[];
  /** 3D polylines / polygons styled by CSS class (plane ghosts, gizmo parts). */
  polys?: { pts: Vec3[]; closed?: boolean; cls: string; holes?: Vec3[][] }[];
  /** Round handles. */
  knobs?: { at: Vec3; cls: string }[];
}

const NS = 'http://www.w3.org/2000/svg';

const KIND_COLOR: Partial<Record<SnapKind, string>> = {
  endpoint: '#16a34a', midpoint: '#0891b2', center: '#9333ea', quadrant: '#9333ea',
  intersection: '#dc2626', origin: '#ea580c', projection: '#ea580c', on: '#2563eb',
  angle: '#d97706', align: '#d97706', parallel: '#db2777', perpendicular: '#db2777', grid: '#64748b',
};

const KIND_LABEL: Partial<Record<SnapKind, string>> = {
  endpoint: 'Endpoint', midpoint: 'Midpoint', center: 'Center', quadrant: 'Quadrant',
  intersection: 'Intersection', origin: 'Origin', projection: 'Projected', on: 'On curve',
  parallel: 'Parallel', perpendicular: 'Perpendicular', align: 'Aligned',
};

/**
 * Screen-space SVG layer for snap markers, inference guides and dimension
 * read-outs. It re-projects its 3D anchors every frame, so it follows the camera.
 */
export class Overlay {
  private svg: SVGSVGElement;
  private state: OverlayState = {};
  private staticLabels: OverlayLabel[] = [];
  private live: (() => OverlayState) | null = null;

  constructor(private vp: Viewport) {
    this.svg = document.createElementNS(NS, 'svg');
    this.svg.classList.add('overlay');
    vp.container.appendChild(this.svg);
    vp.onFrame(() => this.render());
  }

  set(state: OverlayState) { this.state = state; }
  /** Persistent labels (dimension texts), independent of tool state. */
  setStatic(labels: OverlayLabel[]) { this.staticLabels = labels; }
  clear() { this.state = {}; }
  /** State rebuilt every frame (e.g. a gizmo that follows the camera), drawn under the tool state. */
  setLive(fn: (() => OverlayState) | null) { this.live = fn; }

  private renderShapes(s: OverlayState, parts: string[]) {
    for (const pl of s.polys ?? []) {
      const pts: Vec2[] = [];
      let ok = true;
      for (const p of pl.pts) {
        const q = this.vp.project(p);
        if (!q) { ok = false; break; }
        pts.push(q);
      }
      if (!ok || pts.length < 2) continue;
      if (pl.holes?.length) {
        // Filled area with holes: one path, even-odd fill.
        const loops = [pts, ...pl.holes.map((h) => h.map((p) => this.vp.project(p)).filter(Boolean) as Vec2[])];
        const d = loops.filter((l) => l.length > 2).map((l) => `M${l.map((p) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' L')} Z`).join(' ');
        parts.push(`<path class="${pl.cls}" fill-rule="evenodd" d="${d}"/>`);
        continue;
      }
      const attr = pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
      parts.push(pl.closed ? `<polygon class="${pl.cls}" points="${attr}"/>` : `<polyline class="${pl.cls}" points="${attr}"/>`);
    }
    for (const k of s.knobs ?? []) {
      const p = this.vp.project(k.at);
      if (p) parts.push(`<circle class="knob ${k.cls}" cx="${p[0]}" cy="${p[1]}" r="8"/>`);
    }
  }

  private render() {
    const s = this.state;
    const parts: string[] = [];
    const live = this.live?.();
    if (live) this.renderShapes(live, parts);
    this.renderShapes(s, parts);
    for (const lb of this.staticLabels) {
      const p = this.vp.project(lb.at);
      if (!p) continue;
      parts.push(`<text class="dimtext" x="${p[0]}" y="${p[1] - 4}" text-anchor="middle">${escapeXml(lb.text)}</text>`);
    }
    if (s.lasso && s.lasso.length > 1) {
      parts.push(`<polygon class="lasso" points="${s.lasso.map((p) => p.join(',')).join(' ')}"/>`);
    }
    for (const g of s.guides ?? []) {
      const a = this.vp.project(g.a), b = this.vp.project(g.b);
      if (!a || !b) continue;
      // Extend guides a bit past both ends so they read as infinite references.
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const l = Math.hypot(dx, dy) || 1;
      const ex = (dx / l) * 40, ey = (dy / l) * 40;
      parts.push(`<line class="guide" x1="${a[0] - ex}" y1="${a[1] - ey}" x2="${b[0] + ex}" y2="${b[1] + ey}"/>`);
    }
    for (const d of s.dots ?? []) {
      const p = this.vp.project(d);
      if (p) parts.push(`<circle class="dot" cx="${p[0]}" cy="${p[1]}" r="3.5"/>`);
    }
    if (s.marker) {
      const p = this.vp.project(s.marker.at);
      if (p) parts.push(marker(p, s.marker.kind));
    }
    for (const lb of [...(live?.labels ?? []), ...(s.labels ?? [])]) {
      const p = this.vp.project(lb.at);
      if (!p) continue;
      const x = p[0] + (lb.dx ?? 16), y = p[1] + (lb.dy ?? -18);
      const w = lb.text.length * 7.6 + 14;
      parts.push(
        `<g class="label${lb.strong ? ' strong' : ''}" transform="translate(${x},${y})">` +
        `<rect x="0" y="-13" width="${w}" height="22" rx="6"/>` +
        `<text x="7" y="3">${escapeXml(lb.text)}</text></g>`,
      );
    }
    this.svg.innerHTML = parts.join('');
  }
}

function marker(p: Vec2, kind: SnapKind): string {
  const c = KIND_COLOR[kind] ?? '#2563eb';
  const [x, y] = p;
  let shape: string;
  switch (kind) {
    case 'endpoint': shape = `<rect x="${x - 6}" y="${y - 6}" width="12" height="12"/>`; break;
    case 'midpoint': shape = `<path d="M${x} ${y - 7} L${x + 7} ${y + 5} L${x - 7} ${y + 5} Z"/>`; break;
    case 'center': case 'quadrant': shape = `<circle cx="${x}" cy="${y}" r="6.5"/>`; break;
    case 'intersection': shape = `<path d="M${x - 6} ${y - 6} L${x + 6} ${y + 6} M${x + 6} ${y - 6} L${x - 6} ${y + 6}"/>`; break;
    case 'origin': case 'projection': shape = `<path d="M${x} ${y - 7} L${x + 7} ${y} L${x} ${y + 7} L${x - 7} ${y} Z"/>`; break;
    case 'free': shape = `<circle cx="${x}" cy="${y}" r="2.5" />`; break;
    default: shape = `<circle cx="${x}" cy="${y}" r="4"/>`;
  }
  const label = KIND_LABEL[kind];
  const text = label
    ? `<text class="snap-label" x="${x + 11}" y="${y + 20}" fill="${c}">${label}</text>`
    : '';
  return `<g class="marker" stroke="${c}" fill="${kind === 'free' ? c : 'none'}">${shape}</g>${text}`;
}

function escapeXml(s: string): string {
  return s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));
}
