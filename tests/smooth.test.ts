import { afterEach, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { Model } from '../src/core/Model';
import { loadMaterialSettings } from '../src/core/materials';
import { boxUv, smoothShading } from '../src/core/smoothShading';

const mat = (id: string, color: string, smooth: boolean) =>
  ({ id, name: id, category: '床・地面', color, roughness: 1, metalness: 0, pattern: 'rock', tile: 1, smooth }) as const;

afterEach(() => loadMaterialSettings(undefined));

/** x=0 で折れる 2 枚の三角形（h: 右側の高さ） */
function fold(h: number, right = 'mat:b') {
  const m = new Model();
  const a = m.faces.get(m.addFace([new Vector3(0, 0, 0), new Vector3(0, 0, -1), new Vector3(-1, 0, 0)], '0', 'mat:a')!)!;
  const b = m.faces.get(m.addFace([new Vector3(0, 0, 0), new Vector3(1, h, 0), new Vector3(0, 0, -1)], '0', right)!)!;
  if (m.faceNormal(a).y < 0) m.reverseFace(a.id);
  if (m.faceNormal(b).y < 0) m.reverseFace(b.id);
  return { m, a: m.faces.get(a.id)!, b: m.faces.get(b.id)! };
}

describe('なめらかな材料', () => {
  it('ゆるい折れ目は法線も色もつながる', () => {
    loadMaterialSettings({ overrides: {}, custom: [mat('a', '#808080', true), mat('b', '#404040', true)] } as never);
    const { m, a, b } = fold(0.5);
    const s = smoothShading(m);
    const p = new Vector3(0, 0, 0);
    const sa = s(a, p)!;
    const sb = s(b, p)!;
    expect(sa.normal.distanceTo(sb.normal)).toBeLessThan(1e-6);
    expect(sa.tint[0]).toBeLessThan(1);
    expect(sb.tint[0]).toBeGreaterThan(1);
  });
  it('急な折れ目は角のまま', () => {
    loadMaterialSettings({ overrides: {}, custom: [mat('a', '#808080', true), mat('b', '#808080', true)] } as never);
    const { m, a } = fold(5);
    expect(smoothShading(m)(a, new Vector3(0, 0, 0))!.normal.y).toBeCloseTo(1);
  });
  it('ふつうの材料は変わらない', () => {
    loadMaterialSettings({ overrides: {}, custom: [mat('a', '#808080', true), mat('b', '#404040', false)] } as never);
    const { m, a, b } = fold(0.5);
    const s = smoothShading(m);
    expect(s(b, new Vector3(0, 0, 0))).toBeNull();
    expect(s(a, new Vector3(0, 0, 0))!.tint[0]).toBeCloseTo(1);
  });
  it('模様の投影は面の向きで決まる', () => {
    expect(boxUv(new Vector3(1, 2, 3), new Vector3(0, 1, 0))).toEqual([1, -3]);
    expect(boxUv(new Vector3(1, 2, 3), new Vector3(1, 0, 0))).toEqual([3, 2]);
  });
});
