/** 保存してある順番を、今あるツールに当てはめる。知らない名前は捨て、新しく増えたツールは標準の並びで直前にあるツールの後ろに入れる */
export function applyOrder(defaults: readonly string[], saved: readonly string[] | undefined): string[] {
  if (!Array.isArray(saved)) return [...defaults];
  const out = [...new Set(saved)].filter((id) => defaults.includes(id));
  defaults.forEach((id, i) => {
    if (out.includes(id)) return;
    const prev = defaults.slice(0, i).reverse().find((p) => out.includes(p));
    out.splice(prev === undefined ? 0 : out.indexOf(prev) + 1, 0, id);
  });
  return out;
}

/** ドラッグ中の高さ y に対して、何番目の前に入れるか（mids: ほかの項目の中央の高さ、上から順） */
export function dropIndex(mids: readonly number[], y: number): number {
  const i = mids.findIndex((m) => y < m);
  return i < 0 ? mids.length : i;
}

/**
 * 縦に並んだボタンを、ドラッグで並べ替えられるようにする。
 * マウスは少し動かすと、指は長押しすると持ち上がる（ふつうのクリック・スクロールはそのまま）。
 */
export function makeSortable(box: HTMLElement, onDone: () => void): void {
  let press: { el: HTMLElement; id: number; x: number; y: number; timer?: number } | null = null;
  let drag: HTMLElement | null = null;
  let lastY = 0;
  let raf = 0;
  let before = '';
  const items = () => [...box.children] as HTMLElement[];
  const key = () => items().map((x) => x.dataset.item).join();

  const place = () => {
    if (!drag) return;
    const others = items().filter((x) => x !== drag);
    const next = others[dropIndex(others.map((x) => x.getBoundingClientRect()).map((r) => r.top + r.height / 2), lastY)] ?? null;
    if (drag.nextElementSibling !== next) box.insertBefore(drag, next);
  };
  // 端に近づけたら、隠れている所まで自動で動かす
  const autoScroll = () => {
    if (!drag) return;
    const r = box.getBoundingClientRect();
    const v = lastY < r.top + 36 ? -7 : lastY > r.bottom - 36 ? 7 : 0;
    if (v) {
      box.scrollTop += v;
      place();
    }
    raf = requestAnimationFrame(autoScroll);
  };
  const lift = () => {
    if (!press) return;
    drag = press.el;
    before = key();
    drag.classList.add('dragging');
    box.classList.add('sorting');
    raf = requestAnimationFrame(autoScroll);
  };
  const end = () => {
    clearTimeout(press?.timer);
    press = null;
    if (!drag) return;
    cancelAnimationFrame(raf);
    drag.classList.remove('dragging');
    box.classList.remove('sorting');
    drag = null;
    // 離したときのクリックで、ツールが切り替わらないようにする
    const eat = (e: MouseEvent) => (e.stopPropagation(), e.preventDefault());
    window.addEventListener('click', eat, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', eat, true), 0);
    if (key() !== before) onDone();
  };

  box.addEventListener('pointerdown', (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-item]');
    if (e.button !== 0 || !e.isPrimary || !el) return;
    press = { el, id: e.pointerId, x: e.clientX, y: e.clientY };
    lastY = e.clientY;
    if (e.pointerType !== 'mouse') press.timer = window.setTimeout(lift, 400);
  });
  window.addEventListener('pointermove', (e) => {
    if (!press || e.pointerId !== press.id) return;
    lastY = e.clientY;
    if (!drag) {
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < 6) return;
      if (e.pointerType !== 'mouse') return end(); // 指を動かした: ふつうのスクロール
      lift();
    }
    place();
  });
  window.addEventListener('pointerup', (e) => press?.id === e.pointerId && end());
  window.addEventListener('pointercancel', (e) => press?.id === e.pointerId && end());
  // 指で持ち上げている間は、スクロールと長押しメニューを止める
  box.addEventListener('touchmove', (e) => drag && e.preventDefault(), { passive: false });
  box.addEventListener('contextmenu', (e) => (drag || press?.timer) && e.preventDefault());
}
