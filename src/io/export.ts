import type { App } from '../app';
import { dxf3D, dxfPlane } from './dxf';
import { entityPolylines } from '../view/entityView';
import { dimGraphics } from '../geom/dims';
import { to3D } from '../geom/frame';
import { isDimension } from '../model/types';

const WEIGHT: Record<number, number> = { 1: 1, 2: 1.8, 3: 2.8 };

export class Exporter {
  constructor(private app: App) {}

  private input() {
    return { entities: [...this.app.doc.entities.values()], layers: this.app.doc.layers };
  }

  dxf3D() {
    download(new Blob([dxf3D(this.input())], { type: 'application/dxf' }), `sketch-${stamp()}.dxf`);
    this.app.ui.toast('Exported 3D DXF (Z up, mm)');
  }

  dxfPlane() {
    const { text, count } = dxfPlane(this.input(), this.app.doc.activePlane);
    if (!count) { this.app.ui.toast('Nothing lies on the work plane'); return; }
    download(new Blob([text], { type: 'application/dxf' }), `sketch-plane-${stamp()}.dxf`);
    this.app.ui.toast(`Exported ${count} shapes on the work plane as 2D DXF`);
  }

  /** Vector drawing of the current view (without grid). */
  svgText(): { svg: string; w: number; h: number } {
    const vp = this.app.vp;
    const w = Math.round(vp.width), h = Math.round(vp.height);
    const parts: string[] = [];
    for (const e of this.app.doc.visibleEntities()) {
      const dim = isDimension(e);
      const color = dim ? '#475569' : e.style.color;
      const width = dim ? 0.9 : e.style.kind === 'solid' ? WEIGHT[e.style.weight] : 1;
      const dash = e.style.kind === 'construction' ? ' stroke-dasharray="6 4"' : e.style.kind === 'center' ? ' stroke-dasharray="14 3 3 3"' : '';
      const op = e.style.kind === 'construction' ? ' stroke-opacity="0.7"' : '';
      for (const pl of entityPolylines(e)) {
        const pts = pl.map((p) => vp.project(p)).filter(Boolean) as [number, number][];
        if (pts.length < 2) continue;
        parts.push(`<polyline points="${pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')}" fill="none" stroke="${color}" stroke-width="${width}"${dash}${op} stroke-linecap="round" stroke-linejoin="round"/>`);
      }
      const g = dimGraphics(e);
      if (g) {
        const p = vp.project(to3D(e.plane, g.label));
        if (p) parts.push(`<text x="${p[0].toFixed(1)}" y="${(p[1] - 4).toFixed(1)}" font-family="system-ui, sans-serif" font-size="12.5" font-weight="600" fill="#334155" text-anchor="middle" stroke="#fff" stroke-width="4" paint-order="stroke">${g.text}</text>`);
      }
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
      `<rect width="100%" height="100%" fill="#ffffff"/>${parts.join('')}</svg>`;
    return { svg, w, h };
  }

  svg() {
    download(new Blob([this.svgText().svg], { type: 'image/svg+xml' }), `sketch-${stamp()}.svg`);
  }

  async png() {
    const { svg, w, h } = this.svgText();
    const scale = 2;
    const img = new Image();
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    try {
      await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error('render failed')); img.src = url; });
      const c = document.createElement('canvas');
      c.width = w * scale; c.height = h * scale;
      const g = c.getContext('2d')!;
      g.scale(scale, scale);
      g.drawImage(img, 0, 0);
      const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/png'));
      if (blob) download(blob, `sketch-${stamp()}.png`);
    } catch {
      this.app.ui.toast('PNG export failed');
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

export function stamp() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

export function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
