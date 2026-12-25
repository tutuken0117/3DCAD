import { Vector3, Vector4 } from 'three';
import { formatLength } from '../core/units';
import type { Viewport } from './Viewport';

export interface Dimension {
  a: Vector3;
  b: Vector3;
}

/** 2 点間の長さ・水平距離・高低差（b が a より高いと +） */
export function measure(a: Vector3, b: Vector3): { length: number; horizontal: number; rise: number } {
  return { length: a.distanceTo(b), horizontal: Math.hypot(b.x - a.x, b.z - a.z), rise: b.y - a.y };
}

/** 斜めに測ったとき（水平でも鉛直でもない。1cm 以上の差があるもの）は、水平と高さも見せる */
export function isSloped(a: Vector3, b: Vector3): boolean {
  const m = measure(a, b);
  return m.horizontal > 0.01 && Math.abs(m.rise) > 0.01;
}

/** カメラの前にある部分だけに線を切る（z > near の側）。全部うしろなら null */
export function clipToFront(a: Vector4, b: Vector4): [Vector4, Vector4] | null {
  const da = a.z + a.w;
  const db = b.z + b.w;
  if (da <= 0 && db <= 0) return null;
  if (da > 0 && db > 0) return [a, b];
  const m = a.clone().lerp(b, da / (da - db));
  return da > 0 ? [a, m] : [m, b];
}

/**
 * 画面に重ねて描く寸法（線・両端の点・数字）。
 * 編集画面でもプレゼン画面でも同じように見え、視点を動かすと一緒に付いてくる。
 * 書き出す画像・立体データには入らない。
 */
export class DimensionLayer {
  readonly items: Dimension[] = [];
  private pending: Dimension | null = null;
  private cursor: Vector3 | null = null;
  private svg: SVGSVGElement;
  private last = '';

  constructor(private viewport: Viewport) {
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('class', 'dimension-layer');
    viewport.container.appendChild(this.svg);
    viewport.onFrame(() => this.draw());
  }

  add(a: Vector3, b: Vector3): void {
    this.items.push({ a: a.clone(), b: b.clone() });
  }

  removeLast(): void {
    this.items.pop();
  }

  /** 測っている途中の線（始点からカーソルまで） */
  setPending(d: Dimension | null): void {
    this.pending = d && { a: d.a.clone(), b: d.b.clone() };
  }

  /** カーソルが吸い付いている点 */
  setCursor(p: Vector3 | null): void {
    this.cursor = p && p.clone();
  }

  clear(): void {
    this.items.length = 0;
    this.pending = null;
    this.cursor = null;
  }

  private draw(): void {
    const html = this.items.length || this.pending || this.cursor ? this.markup() : '';
    if (html === this.last) return;
    this.last = html;
    this.svg.innerHTML = html;
  }

  private markup(): string {
    const cam = this.viewport.camera;
    const { x: w, y: h } = this.viewport.size;
    cam.updateMatrixWorld();
    const clip = (p: Vector3) => new Vector4(p.x, p.y, p.z, 1).applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix);
    const px = (v: Vector4) => ({ x: ((v.x / v.w + 1) / 2) * w, y: ((1 - v.y / v.w) / 2) * h });
    const f = (n: number) => n.toFixed(1);
    const seg = (a: Vector3, b: Vector3) => {
      const c = clipToFront(clip(a), clip(b));
      return c && ([px(c[0]), px(c[1])] as const);
    };
    const line = (a: Vector3, b: Vector3, cls: string) => {
      const s = seg(a, b);
      if (!s) return '';
      const d = `x1="${f(s[0].x)}" y1="${f(s[0].y)}" x2="${f(s[1].x)}" y2="${f(s[1].y)}"`;
      return `<line class="halo" ${d}/><line class="${cls}" ${d}/>`;
    };
    const dot = (p: Vector3, cls = 'end') => {
      const c = clip(p);
      if (c.z + c.w <= 0) return '';
      const q = px(c);
      return `<circle class="${cls}" cx="${f(q.x)}" cy="${f(q.y)}" r="4.5"/>`;
    };
    const label = (a: Vector3, b: Vector3, text: string, cls: string, dy = 0) => {
      const s = seg(a, b);
      if (!s) return '';
      const x = (s[0].x + s[1].x) / 2;
      const y = (s[0].y + s[1].y) / 2 + dy;
      return `<text class="${cls}" x="${f(x)}" y="${f(y)}">${text}</text>`;
    };
    let lines = '';
    let texts = '';
    for (const d of this.pending ? [...this.items, this.pending] : this.items) {
      const m = measure(d.a, d.b);
      if (m.length < 1e-6) {
        lines += dot(d.a);
        continue;
      }
      if (isSloped(d.a, d.b)) {
        // 低いほうの端から水平に進み、そこから立ち上がる（直角三角形）
        const [lo, hi] = m.rise > 0 ? [d.a, d.b] : [d.b, d.a];
        const corner = new Vector3(hi.x, lo.y, hi.z);
        lines += line(lo, corner, 'leg') + line(corner, hi, 'leg');
        texts += label(lo, corner, `水平 ${formatLength(m.horizontal)}`, 'sub', 16) + label(corner, hi, `高さ ${formatLength(Math.abs(m.rise))}`, 'sub');
      }
      lines += line(d.a, d.b, 'main') + dot(d.a) + dot(d.b);
      texts += label(d.a, d.b, formatLength(m.length), 'len', -10);
    }
    if (this.cursor) lines += dot(this.cursor, 'cursor');
    return lines + texts;
  }
}
