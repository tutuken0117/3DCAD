import { Matrix4, Plane, Ray, Vector2, Vector3 } from 'three';
import type { Edge, Model } from '../core/Model';
import type { ModelRenderer } from './ModelRenderer';
import type { Viewport } from './Viewport';
import type { PointCloudManager } from './PointCloudManager';
import type { SheetManager } from './SheetManager';

export type InferenceType =
  | 'endpoint'
  | 'midpoint'
  | 'onEdge'
  | 'onFace'
  | 'axis'
  | 'locked'
  | 'pointcloud'
  | 'onSheet'
  | 'ground'
  | 'free';

/** 辺の両端の画面座標と、カメラの前にあるか */
interface ScreenSeg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  aFront: boolean;
  bFront: boolean;
}

export type AxisName = 'x' | 'y' | 'z';

export interface InferenceResult {
  point: Vector3;
  type: InferenceType;
  vertexId?: number;
  edgeId?: number;
  faceId?: number;
  /** 面の法線（onFace / onSheet の場合） */
  normal?: Vector3;
  axis?: AxisName;
  /** 図面シートの線・点にスナップした */
  sheet?: boolean;
}

export interface InferenceOptions {
  /** 線を引き始めた点。軸方向の推定に使う */
  from?: Vector3;
  /** 方向ロック（矢印キー・Shift） */
  lockDir?: Vector3;
  /** 作図平面（未指定なら from を通る水平面 or 地面） */
  plane?: Plane;
  /** 推定対象から外す頂点（移動中の要素など） */
  excludeVertices?: Set<number>;
}

export const AXIS_DIRS: Record<AxisName, Vector3> = {
  x: new Vector3(1, 0, 0),
  y: new Vector3(0, 1, 0),
  z: new Vector3(0, 0, -1),
};

export const INFERENCE_LABEL: Record<InferenceType, string> = {
  endpoint: '端点',
  midpoint: '中点',
  onEdge: 'エッジ上',
  onFace: '面上',
  axis: '軸方向',
  locked: 'ロック中',
  pointcloud: '点群',
  onSheet: '図面上',
  ground: '地面',
  free: '',
};

const SNAP_PX = 10;
const EDGE_PX = 6;
const AXIS_PX = 14;

/** 点と、線分 (ax,ay)-(bx,by) の距離の 2 乗（画面上） */
export function segDistSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
}

/** 線分上で、レイに最も近い点 */
function closestOnSegmentToRay(ray: Ray, a: Vector3, b: Vector3): Vector3 {
  const seg = new Vector3();
  ray.distanceSqToSegment(a, b, undefined, seg);
  return seg;
}

/** 無限直線上で、レイに最も近い点 */
export function closestOnLineToRay(ray: Ray, p0: Vector3, dir: Vector3): Vector3 {
  const d = dir.clone().normalize();
  const w0 = p0.clone().sub(ray.origin);
  const a = d.dot(d);
  const b = d.dot(ray.direction);
  const c = ray.direction.dot(ray.direction);
  const dd = d.dot(w0);
  const e = ray.direction.dot(w0);
  const denom = a * c - b * b;
  if (Math.abs(denom) < 1e-12) return p0.clone();
  const s = (b * e - c * dd) / denom;
  return p0.clone().addScaledVector(d, s);
}

/**
 * SketchUp の「推定（インファレンス）」に相当するスナップ機能。
 * 端点・中点・エッジ上・面上・軸方向・点群 を自動で判定する。
 */
export class Inference {
  pointCloudSnap = true;

  constructor(
    private viewport: Viewport,
    private model: Model,
    private renderer: ModelRenderer,
    private pointClouds: PointCloudManager,
    private sheets: SheetManager,
  ) {}

  infer(clientX: number, clientY: number, opt: InferenceOptions = {}): InferenceResult {
    const vp = this.viewport;
    const mouse = vp.toCanvas(clientX, clientY);
    const rc = vp.raycaster(clientX, clientY);
    const ray = rc.ray;
    const camPos = vp.camera.position;

    // 方向ロック中は、その直線上に拘束
    if (opt.from && opt.lockDir) {
      const p = closestOnLineToRay(ray, opt.from, opt.lockDir);
      // ロック中でも端点があればその投影点を使う
      const snap = this.snapVertex(mouse, opt.excludeVertices) ?? this.snapSheetPoint(mouse, 'endpoint');
      if (snap) {
        const d = opt.lockDir.clone().normalize();
        const proj = opt.from.clone().addScaledVector(d, snap.point.clone().sub(opt.from).dot(d));
        return { point: proj, type: 'locked', vertexId: undefined };
      }
      return { point: p, type: 'locked' };
    }

    const faceHit = this.renderer.pickFace(rc);
    const occluded = (p: Vector3) => {
      if (!faceHit) return false;
      const d = p.distanceTo(camPos);
      return d > faceHit.distance + vp.worldPerPixel(p) * 4 + 1e-3;
    };

    // 1. 端点
    const v = this.snapVertex(mouse, opt.excludeVertices, occluded) ?? this.snapSheetPoint(mouse, 'endpoint', occluded);
    if (v) return v;

    // 2. 中点（エッジ上の候補も一緒に集める）
    const scr = new Vector2();
    let best: InferenceResult | null = null;
    let bestD = SNAP_PX;
    let edgeBest: InferenceResult | null = null;
    let edgeBestD = EDGE_PX;
    const mid = new Vector3();
    this.eachVisibleEdge(opt.excludeVertices, (e, pa, pb, s) => {
      // 画面上で遠い線は、計算せずに飛ばす（カメラの後ろにかかる線だけは、これまでどおり調べる）
      if (s.aFront && s.bFront && segDistSq(mouse.x, mouse.y, s.ax, s.ay, s.bx, s.by) > (SNAP_PX + 1) ** 2) return;
      mid.copy(pa).add(pb).multiplyScalar(0.5);
      let d = vp.toScreen(mid, scr).distanceTo(mouse);
      if (d < bestD && !occluded(mid)) {
        bestD = d;
        best = { point: mid.clone(), type: 'midpoint', edgeId: e.id };
      }
      const p = closestOnSegmentToRay(ray, pa, pb);
      d = vp.toScreen(p, scr).distanceTo(mouse);
      if (d < edgeBestD && !occluded(p)) {
        edgeBestD = d;
        edgeBest = { point: p, type: 'onEdge', edgeId: e.id };
      }
    });
    if (best) return best;
    const sm = this.snapSheetPoint(mouse, 'midpoint', occluded);
    if (sm) return sm;

    // 3. 軸方向（始点がある場合）
    if (opt.from) {
      let bestAxis: InferenceResult | null = null;
      let bestAxisD = AXIS_PX;
      for (const name of ['x', 'y', 'z'] as AxisName[]) {
        const p = closestOnLineToRay(ray, opt.from, AXIS_DIRS[name]);
        if (p.distanceTo(opt.from) < 1e-6) continue;
        // カメラの後ろは無視
        if (p.clone().sub(camPos).dot(ray.direction) <= 0) continue;
        const d = vp.toScreen(p, scr).distanceTo(mouse);
        if (d < bestAxisD) {
          bestAxisD = d;
          bestAxis = { point: p, type: 'axis', axis: name };
        }
      }
      if (bestAxis) return bestAxis;
    }

    // 4. エッジ上
    if (edgeBest) return edgeBest;
    bestD = EDGE_PX;
    for (const [a, b, n] of this.sheets.worldSegments()) {
      const p = closestOnSegmentToRay(ray, a, b);
      const d = vp.toScreen(p, scr).distanceTo(mouse);
      if (d < bestD && !occluded(p)) {
        bestD = d;
        best = { point: p, type: 'onEdge', sheet: true, normal: n };
      }
    }
    if (best) return best;

    // 5. 点群
    if (this.pointCloudSnap) {
      const pc = this.pointClouds.pick(rc, vp.worldPerPixel(faceHit?.point ?? vp.controls.target) * SNAP_PX);
      if (pc && (!faceHit || pc.distanceTo(camPos) < faceHit.distance)) {
        return { point: pc, type: 'pointcloud' };
      }
    }

    // 6. 面上
    if (faceHit) {
      return { point: faceHit.point, type: 'onFace', faceId: faceHit.faceId, normal: faceHit.normal };
    }

    // 7. 図面シートの面上（作図平面として使える）
    if (!opt.plane && !opt.from) {
      const sh = this.sheets.hit(ray);
      if (sh) return { point: sh.point, type: 'onSheet', normal: this.sheets.normal(sh.sheet) };
    }

    // 8. 作図平面 / 地面
    const plane = opt.plane ?? new Plane(new Vector3(0, 1, 0), opt.from ? -opt.from.y : 0);
    const hit = ray.intersectPlane(plane, new Vector3());
    if (hit) return { point: hit, type: opt.plane || opt.from ? 'free' : 'ground' };
    return { point: ray.at(Math.max(1, vp.camera.position.distanceTo(vp.controls.target)), new Vector3()), type: 'free' };
  }

  /**
   * 表示中の辺を、両端の画面座標つきで順に見る。
   * 数十万本の辺でも遅くならないように、途中でオブジェクトを作らずに計算する（s は使い回す）。
   */
  private eachVisibleEdge(
    exclude: Set<number> | undefined,
    fn: (e: Edge, a: Vector3, b: Vector3, s: ScreenSeg) => void,
  ): void {
    const cam = this.viewport.camera;
    cam.updateMatrixWorld();
    const m = new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements;
    const { x: w, y: h } = this.viewport.size;
    const shown = new Map<string, boolean>();
    const s: ScreenSeg = { ax: 0, ay: 0, bx: 0, by: 0, aFront: true, bFront: true };
    for (const e of this.model.edges.values()) {
      let vis = shown.get(e.layer);
      if (vis === undefined) shown.set(e.layer, (vis = this.model.isLayerVisible(e.layer)));
      if (!vis || (exclude && (exclude.has(e.a) || exclude.has(e.b)))) continue;
      const a = this.model.pos(e.a);
      const b = this.model.pos(e.b);
      const wa = m[3] * a.x + m[7] * a.y + m[11] * a.z + m[15];
      const wb = m[3] * b.x + m[7] * b.y + m[11] * b.z + m[15];
      s.aFront = wa > 1e-6;
      s.bFront = wb > 1e-6;
      if (!s.aFront && !s.bFront) continue;
      s.ax = (((m[0] * a.x + m[4] * a.y + m[8] * a.z + m[12]) / wa + 1) / 2) * w;
      s.ay = ((1 - (m[1] * a.x + m[5] * a.y + m[9] * a.z + m[13]) / wa) / 2) * h;
      s.bx = (((m[0] * b.x + m[4] * b.y + m[8] * b.z + m[12]) / wb + 1) / 2) * w;
      s.by = ((1 - (m[1] * b.x + m[5] * b.y + m[9] * b.z + m[13]) / wb) / 2) * h;
      fn(e, a, b, s);
    }
  }

  /** 図面シートの線の端点・中点 */
  private snapSheetPoint(mouse: Vector2, kind: 'endpoint' | 'midpoint', occluded?: (p: Vector3) => boolean): InferenceResult | null {
    const scr = new Vector2();
    let best: InferenceResult | null = null;
    let bestD = SNAP_PX;
    const test = (p: Vector3, n: Vector3) => {
      const d = this.viewport.toScreen(p, scr).distanceTo(mouse);
      if (d < bestD && !occluded?.(p)) {
        bestD = d;
        best = { point: p.clone(), type: kind, sheet: true, normal: n };
      }
    };
    for (const [a, b, n] of this.sheets.worldSegments()) {
      if (kind === 'endpoint') (test(a, n), test(b, n));
      else test(a.clone().add(b).multiplyScalar(0.5), n);
    }
    return best;
  }

  private snapVertex(
    mouse: Vector2,
    exclude?: Set<number>,
    occluded?: (p: Vector3) => boolean,
  ): InferenceResult | null {
    let best: InferenceResult | null = null;
    let bestD = SNAP_PX;
    const test = (id: number, p: Vector3, x: number, y: number, front: boolean) => {
      if (!front) return;
      const d = Math.hypot(x - mouse.x, y - mouse.y);
      if (d < bestD && !exclude?.has(id) && !occluded?.(p)) {
        bestD = d;
        best = { point: p.clone(), type: 'endpoint', vertexId: id };
      }
    };
    this.eachVisibleEdge(undefined, (e, pa, pb, s) => {
      test(e.a, pa, s.ax, s.ay, s.aFront);
      test(e.b, pb, s.bx, s.by, s.bFront);
    });
    return best;
  }
}
