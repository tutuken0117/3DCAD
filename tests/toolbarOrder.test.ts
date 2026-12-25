import { expect, it } from 'vitest';
import { applyOrder, dropIndex } from '../src/ui/toolbarOrder';

const D = ['select', 'line', 'rect', 'tape', 'walk'];

it('保存した順番を使い、知らない名前・重複は捨てる', () => {
  expect(applyOrder(D, undefined)).toEqual(D);
  expect(applyOrder(D, ['walk', 'x', 'tape', 'walk', 'select', 'line', 'rect'])).toEqual(['walk', 'tape', 'select', 'line', 'rect']);
});
it('保存したあとに増えたツールは、標準の並びで隣のツールの後ろに入る', () => {
  expect(applyOrder(D, ['tape', 'walk', 'line', 'select'])).toEqual(['tape', 'walk', 'line', 'rect', 'select']);
  expect(applyOrder(D, ['line', 'rect', 'tape', 'walk'])[0]).toBe('select');
});
it('落とす位置', () => {
  expect([5, 15, 40].map((y) => dropIndex([10, 20, 30], y))).toEqual([0, 1, 3]);
});
