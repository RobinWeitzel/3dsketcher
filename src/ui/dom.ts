import * as L from 'lucide';

type IconNode = Parameters<typeof L.createElement>[0];

const ICONS: Record<string, IconNode> = {
  pen: L.WandSparkles, line: L.Slash, rect: L.Square, circle: L.Circle, arc: L.Spline,
  eraser: L.Eraser, measure: L.Ruler, plane: L.Grid2x2, undo: L.Undo2, redo: L.Redo2,
  layers: L.Layers, menu: L.Menu, eye: L.Eye, eyeOff: L.EyeOff, plus: L.Plus, trash: L.Trash2,
  check: L.Check, iso: L.Box, lookAt: L.ScanEye, rotate: L.RotateCw, rotateCcw: L.RotateCcw,
  triangle: L.Triangle, magnet: L.Magnet, grid: L.Grid3x3, filePlus: L.FilePlus, open: L.FolderOpen,
  save: L.Save, download: L.Download, settings: L.Settings, x: L.X, bookmark: L.Bookmark,
  palette: L.Palette, ortho: L.Cuboid, offset: L.MoveVertical, hand: L.Hand, dashed: L.SquareDashed,
  crosshair: L.Crosshair, chevron: L.ChevronDown, select: L.MousePointer2, trim: L.Scissors,
  fillet: L.SquareRoundCorner, extrude: L.ArrowUpFromLine, dimension: L.RulerDimensionLine, copy: L.Copy,
  mirror: L.FlipHorizontal2, array: L.Columns3, polar: L.Orbit, image: L.Image, solid: L.Shapes,
  flip: L.ArrowDownUp, pencil: L.Pencil, cut: L.SquareMinus, through: L.MoveDown, symmetric: L.FoldVertical,
};

export function icon(name: string, size = 22): SVGElement {
  const node = ICONS[name] ?? L.Dot;
  return L.createElement(node, { width: size, height: size, 'stroke-width': 1.9 }) as unknown as SVGElement;
}

type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

/** Button that reacts on pointerdown (snappier with a pen than click). */
export function button(opts: {
  icon?: string; text?: string; title: string; cls?: string; onTap: (e: PointerEvent) => void;
}): HTMLButtonElement {
  const b = h('button', { class: `btn ${opts.text && !opts.icon ? 'text' : opts.text ? 'text' : ''} ${opts.cls ?? ''}`, title: opts.title, 'aria-label': opts.title });
  if (opts.icon) b.append(icon(opts.icon));
  if (opts.text) b.append(h('span', {}, opts.text));
  b.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!b.disabled) opts.onTap(e);
  });
  return b;
}
