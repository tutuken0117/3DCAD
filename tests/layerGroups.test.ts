import { expect, it } from 'vitest';
import { groupLayers } from '../src/core/layerGroups';

it('「／」の前の見出しごとにまとめ、区切りの無い名前は単独のまま', () => {
  const g = groupLayers(['0', '仮設／土のう', '道路', '仮設／管', '／x', 'y／'], (n) => n);
  expect(g).toEqual([
    { group: '', items: ['0'] },
    { group: '仮設', items: ['仮設／土のう', '仮設／管'] },
    { group: '', items: ['道路'] },
    { group: '', items: ['／x'] },
    { group: '', items: ['y／'] },
  ]);
});
