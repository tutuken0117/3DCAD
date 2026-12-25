import { Vector3, Vector4 } from 'three';
import { describe, expect, it } from 'vitest';
import { clipToFront, isSloped, measure } from '../src/view/DimensionLayer';
import { segDistSq } from '../src/view/Inference';

describe('寸法', () => {
  it('長さ・水平・高低差', () => {
    expect(measure(new Vector3(1, 0, 2), new Vector3(4, 12, 6))).toEqual({ length: 13, horizontal: 5, rise: 12 });
  });
  it('水平・鉛直なら内訳は出さない', () => {
    const o = new Vector3();
    expect(isSloped(o, new Vector3(3, 0, 4))).toBe(false);
    expect(isSloped(o, new Vector3(0, 5, 0))).toBe(false);
    expect(isSloped(o, new Vector3(3, 2, 0))).toBe(true);
  });
  it('カメラの後ろにかかる線は、前の部分だけにする', () => {
    const front = new Vector4(0, 0, 1, 2);
    const back = new Vector4(4, 0, -5, 2);
    const c = clipToFront(back, front)!;
    expect(c[1]).toBe(front);
    expect(c[0].z + c[0].w).toBeCloseTo(0);
    expect(c[0].x).toBeCloseTo(2);
    expect(clipToFront(back, back)).toBeNull();
  });
  it('画面上の点と線分の距離', () => {
    expect(segDistSq(5, 3, 0, 0, 10, 0)).toBe(9);
    expect(segDistSq(13, 4, 0, 0, 10, 0)).toBe(25);
    expect(segDistSq(3, 4, 0, 0, 0, 0)).toBe(25);
  });
});
