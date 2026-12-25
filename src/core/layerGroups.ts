/** レイヤー名の区切り。「仮設／土のう」は見出し「仮設」の中の「土のう」になる */
export const LAYER_SEP = '／';

/** 見出し（区切りの前）ごとにレイヤーをまとめる。順番は最初に出てきた順。見出しの無いレイヤーは group が空 */
export function groupLayers<T>(layers: T[], name: (l: T) => string): { group: string; items: T[] }[] {
  const out: { group: string; items: T[] }[] = [];
  const byGroup = new Map<string, { group: string; items: T[] }>();
  for (const l of layers) {
    const n = name(l);
    const i = n.indexOf(LAYER_SEP);
    const group = i > 0 && i < n.length - 1 ? n.slice(0, i) : '';
    const hit = group ? byGroup.get(group) : undefined;
    if (hit) hit.items.push(l);
    else {
      const g = { group, items: [l] };
      out.push(g);
      if (group) byGroup.set(group, g);
    }
  }
  return out;
}
