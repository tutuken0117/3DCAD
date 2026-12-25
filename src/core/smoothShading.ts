import { Color, Vector3 } from 'three';
import { getMaterial, MAT_PREFIX, type MaterialDef } from './materials';
import type { Face, Model } from './Model';

/** これより大きく折れている所は角として残す */
const CREASE = Math.cos((65 * Math.PI) / 180);

const smoothDef = (f: Face): MaterialDef | undefined => {
  if (!f.color?.startsWith(MAT_PREFIX)) return undefined;
  const d = getMaterial(f.color.slice(MAT_PREFIX.length));
  return d?.smooth ? d : undefined;
};

export interface SmoothCorner {
  normal: Vector3;
  /** 自分の材料の色に掛ける倍率（隣の材料の色となじませる） */
  tint: [number, number, number];
}

/**
 * 「なめらか」な材料の面について、角ごとの法線と色の倍率を求める関数を返す。
 * 同じ位置の角は、部品（グループ）や材料が違ってもつなげる。対象でない面には null を返す。
 */
export function smoothShading(model: Model): (f: Face, p: Vector3) => SmoothCorner | null {
  type Entry = { n: Vector3; w: number; c: Color };
  const at = new Map<string, Entry[]>();
  const key = (p: Vector3) => `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)},${Math.round(p.z * 1000)}`;
  const colors = new Map<string, Color>();
  const colorOf = (d: MaterialDef) => {
    let c = colors.get(d.id);
    if (!c) colors.set(d.id, (c = new Color(d.color)));
    return c;
  };
  for (const f of model.faces.values()) {
    if (!model.isLayerVisible(f.layer)) continue;
    const d = smoothDef(f);
    if (!d) continue;
    const e: Entry = { n: model.faceNormal(f), w: Math.max(1e-6, model.faceArea(f)), c: colorOf(d) };
    for (const p of [...model.facePoints(f), ...model.faceHolePoints(f).flat()]) {
      const k = key(p);
      const arr = at.get(k);
      if (arr) arr.push(e);
      else at.set(k, [e]);
    }
  }
  return (f, p) => {
    const d = at.size ? smoothDef(f) : undefined;
    const around = d && at.get(key(p));
    if (!d || !around) return null;
    const n0 = model.faceNormal(f);
    const normal = new Vector3();
    let r = 0;
    let g = 0;
    let b = 0;
    for (const e of around) {
      if (e.n.dot(n0) > CREASE) normal.addScaledVector(e.n, e.w);
      r += e.c.r;
      g += e.c.g;
      b += e.c.b;
    }
    const own = colorOf(d);
    const t = (sum: number, o: number) => Math.min(4, sum / around.length / Math.max(o, 0.004));
    return { normal: normal.lengthSq() > 0 ? normal.normalize() : n0, tint: [t(r, own.r), t(g, own.g), t(b, own.b)] };
  };
}

/** なめらかな面のテクスチャ座標（面の向きごとに 3 方向から投影し、隣の面と模様をつなげる） */
export function boxUv(p: Vector3, n: Vector3): [number, number] {
  const x = Math.abs(n.x);
  const y = Math.abs(n.y);
  const z = Math.abs(n.z);
  if (y >= x && y >= z) return [p.x, -p.z];
  return x >= z ? [p.z, p.y] : [p.x, p.y];
}
