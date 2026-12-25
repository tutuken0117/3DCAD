import { Box3, Vector2, Vector3 } from 'three';
import { ARViewer } from './ar/ARViewer';
import { History } from './core/History';
import { Model } from './core/Model';
import { Selection } from './core/Selection';
import { intersectProfiles } from './core/profileSolid';
import { GeoReference } from './geo/GeoReference';
import { parseDxf, decodeDxf } from './io/dxf';
import { parseJww } from './io/jww';
import { WalkTool } from './tools/WalkTool';
import { FurnitureTool } from './tools/FurnitureTool';
import { loadMaterialSettings, materialSettings, onMaterialsChange } from './core/materials';
import { readMaterialDefaults, readMouseSettings, writeMouseSettings, type MouseSettings } from './io/userSettings';
import type { Drawing2D } from './io/drawing2d';
import { extrudeLayer, importDrawing } from './io/drawingImport';
import { exportDXF, exportGLB, exportOBJ, exportUSDZ } from './io/export';
import { chooseSaveTarget, pickOpenFile, writeHandle, type FileHandleLike } from './io/saveFile';
import { parsePointCloud, parseTextPoints, detectPointCloudFormat } from './io/pointcloud';
import {
  clearAutosave,
  loadAutosave,
  parseProject, readProjectText,
  PROJECT_EXT,
  saveAutosave,
  type ProjectFile,
} from './io/project';
import { parseSfc } from './io/sxf';
import { loadImage, rasterizePdf } from './io/underlayLoader';
import { sheetFromDrawing, sheetFromRaster } from './io/sheetImport';
import { CircleTool, LineTool, RectangleTool } from './tools/DrawTools';
import { CoordTool, OrbitTool, PanTool, SheetAdjustTool, TapeTool, type SheetAdjustMode } from './tools/MiscTools';
import { ProfileTool } from './tools/ProfileTool';
import { EraserTool, MoveTool, PaintTool, PushPullTool, RotateTool } from './tools/ModifyTools';
import { SelectTool } from './tools/SelectTool';
import type { Tool } from './tools/Tool';
import { UI } from './ui/UI';
import { Inference } from './view/Inference';
import { ModelRenderer } from './view/ModelRenderer';
import { DimensionLayer } from './view/DimensionLayer';
import { Overlay } from './view/Overlay';
import { PointCloudManager, type AxisOrder } from './view/PointCloudManager';
import { SheetManager, sheetFromLegacyUnderlay, VIEW_LABEL, type Sheet, type SheetData, type SheetView } from './view/SheetManager';
import { Viewport } from './view/Viewport';
import { Presentation, todayMonthDay, type RenderSettings } from './view/Presentation';
import { recommendedViews, SceneManager, type SceneView } from './view/Scenes';
import { autoFinish } from './core/autoFinish';
import { FINISH_PRESETS } from './core/materials';

/** アプリ全体をつなぐクラス */
export class App {
  readonly viewport: Viewport;
  readonly model = new Model();
  readonly history: History;
  readonly selection: Selection;
  readonly renderer: ModelRenderer;
  readonly geo = new GeoReference();
  readonly pointClouds: PointCloudManager;
  readonly sheets: SheetManager;
  readonly inference: Inference;
  readonly overlay: Overlay;
  /** 画面に残る寸法（メジャー） */
  readonly dimensions: DimensionLayer;
  readonly ui: UI;
  readonly ar: ARViewer;
  readonly presentation: Presentation;
  readonly scenes: SceneManager;
  readonly tools = new Map<string, Tool>();
  tool!: Tool;
  projectName = '無題';

  private autosaveTimer: number | undefined;
  private pointCloudRefs: ProjectFile['pointClouds'] = [];

  constructor(root: HTMLElement) {
    this.ui = new UI(this, root);
    this.viewport = new Viewport(this.ui.viewportEl);
    this.history = new History(this.model);
    this.selection = new Selection(this.model);
    this.renderer = new ModelRenderer(this.viewport, this.model, this.selection);
    this.pointClouds = new PointCloudManager(this.viewport, this.geo);
    this.sheets = new SheetManager(this.viewport);
    this.inference = new Inference(this.viewport, this.model, this.renderer, this.pointClouds, this.sheets);
    this.overlay = new Overlay(this.viewport);
    this.dimensions = new DimensionLayer(this.viewport);
    this.ar = new ARViewer(this);
    this.presentation = new Presentation(this);
    this.scenes = new SceneManager(this.viewport);
    // 視点ごとのレイヤー表示（屋根を隠した「中が見える」視点など）
    this.scenes.layerState = {
      get: () => [...this.model.layers.values()].filter((l) => !l.visible).map((l) => l.name),
      set: (hidden) => {
        let changed = false;
        for (const l of this.model.layers.values()) {
          const v = !hidden.includes(l.name);
          if (l.visible !== v) (l.visible = v), (changed = true);
        }
        if (changed) this.model.emitChange();
      },
    };

    for (const t of [
      new SelectTool(this),
      new LineTool(this),
      new RectangleTool(this),
      new CircleTool(this),
      new PushPullTool(this),
      new ProfileTool(this),
      new MoveTool(this),
      new RotateTool(this),
      new TapeTool(this),
      new EraserTool(this),
      new PaintTool(this),
      new CoordTool(this),
      new OrbitTool(this),
      new PanTool(this),
      new WalkTool(this),
      new FurnitureTool(this),
      new SheetAdjustTool(this),
    ]) {
      this.tools.set(t.def.id, t);
    }
    this.tool = this.tools.get('select')!;

    this.ui.build();
    this.bindInput();
    this.setTool('select');

    this.history.onChange(() => this.scheduleAutosave());
    this.model.onChange(() => {
      const g = this.model.activeGroup;
      this.ui.setContext(g ? (this.model.groups.get(g)?.name ?? null) : null);
    });
    this.geo.onChange(() => this.scheduleAutosave());
    this.sheets.onChange(() => this.scheduleAutosave());
    this.scenes.onChange(() => this.scheduleAutosave());
    // 材料の色を変えたら描き直す（この端末の標準の色から始める）
    loadMaterialSettings(readMaterialDefaults());
    let pending = false;
    onMaterialsChange(() => {
      // 色をドラッグで変えている間は 1 フレームに 1 回だけ描き直す
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        this.renderer.rebuild();
        if (this.presentation.active) this.presentation.update({});
        this.ui.setPaintColor(this.ui.paintColor);
        this.viewport.requestRender();
        this.scheduleAutosave();
      });
    });
  }

  // ------------------------------------------------------------------
  // ツール
  // ------------------------------------------------------------------

  setTool(id: string): void {
    const next = this.tools.get(id);
    if (!next) return;
    this.tool?.deactivate();
    this.tool = next;
    next.activate();
    this.ui.setActiveTool(id);
    this.ui.refreshViewBar();
    this.viewport.renderer.domElement.style.cursor = id === 'select' ? 'default' : id === 'orbit' || id === 'pan' ? 'grab' : 'crosshair';
  }

  /** 図面シートの調整ツールを開始 */
  adjustSheet(s: Sheet, mode: SheetAdjustMode): void {
    const t = this.tools.get('sheet-adjust') as SheetAdjustTool;
    t.target = s;
    t.mode = mode;
    this.setTool('sheet-adjust');
  }

  /** マウスの割り当て（端末ごとの設定） */
  mouse: MouseSettings = readMouseSettings();

  setMouseSettings(m: Partial<MouseSettings>): void {
    this.mouse = { ...this.mouse, ...m };
    writeMouseSettings(this.mouse);
    this.viewport.setLeftDragOrbit(this.mouse.leftDragOrbit);
    this.ui.setHint(this.tool.hint());
  }

  private bindInput(): void {
    const canvas = this.viewport.renderer.domElement;
    let pendingMove: PointerEvent | null = null;
    this.viewport.setLeftDragOrbit(this.mouse.leftDragOrbit);
    // 「左ドラッグで回す」設定（オンのとき）:
    //  左: 押した時点ではツールに渡さず、動かさずに離したらクリックとして渡す。5px 以上動かしたら視点の回転
    //      （Shift を押しながらなら、これまでどおりツールの左ドラッグ）
    //  右: ドラッグで範囲選択（どのツールからでも）。動かさずに離したら、これまでどおりメニュー
    //  中（ホイール押し込み）: パン
    let leftWait: { down: PointerEvent; x: number; y: number } | null = null;
    let leftOrbiting = false;
    let cursorBefore = '';
    let rightBox: { start: Vector2; moved: boolean } | null = null;
    const altMouse = (e: PointerEvent) => this.mouse.leftDragOrbit && e.pointerType === 'mouse' && this.viewport.navMode === 'default' && !['walk', 'orbit', 'pan'].includes(this.tool.def.id);
    const selectTool = () => this.tools.get('select') as SelectTool;
    canvas.addEventListener('pointerdown', (e) => {
      canvas.focus();
      if (e.button === 2 && altMouse(e)) {
        rightBox = { start: this.viewport.toCanvas(e.clientX, e.clientY), moved: false };
        return;
      }
      if (e.button !== 0) return;
      if (altMouse(e) && !e.shiftKey) {
        leftWait = { down: e, x: e.clientX, y: e.clientY };
        return;
      }
      this.tool.onPointerDown(e);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (rightBox && e.buttons & 2) {
        const p = this.viewport.toCanvas(e.clientX, e.clientY);
        if (rightBox.moved || p.distanceTo(rightBox.start) > 4) {
          rightBox.moved = true;
          selectTool().showBox(rightBox.start, p);
        }
        return;
      }
      if (leftWait && e.buttons & 1 && Math.hypot(e.clientX - leftWait.x, e.clientY - leftWait.y) > 5) {
        this.viewport.startOrbitAt(leftWait.x, leftWait.y);
        leftWait = null;
        leftOrbiting = true;
        cursorBefore = canvas.style.cursor;
        canvas.style.cursor = 'grabbing';
      }
      if (leftOrbiting) return;
      if (!pendingMove) {
        requestAnimationFrame(() => {
          const ev = pendingMove;
          pendingMove = null;
          if (ev) this.tool.onPointerMove(ev);
        });
      }
      pendingMove = e;
    });
    canvas.addEventListener('pointerup', (e) => {
      if (e.button === 2 && rightBox) {
        const r = rightBox;
        rightBox = null;
        if (r.moved) selectTool().selectInBox(r.start, this.viewport.toCanvas(e.clientX, e.clientY), e.shiftKey || e.ctrlKey);
        return;
      }
      if (e.button === 0 && leftOrbiting) {
        leftOrbiting = false;
        canvas.style.cursor = cursorBefore;
        return;
      }
      if (e.button === 0 && leftWait) {
        const d = leftWait.down;
        leftWait = null;
        this.tool.onPointerDown(d);
      }
      this.tool.onPointerUp(e);
    });
    canvas.addEventListener('dblclick', (e) => this.tool.onDoubleClick(e));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerleave', () => {
      this.overlay.showInference(null);
      this.dimensions.setCursor(null);
    });

    // ファイルのドラッグ＆ドロップ
    const root = this.ui.viewportEl;
    root.addEventListener('dragover', (e) => {
      e.preventDefault();
      root.classList.add('drop');
    });
    root.addEventListener('dragleave', () => root.classList.remove('drop'));
    root.addEventListener('drop', (e) => {
      e.preventDefault();
      root.classList.remove('drop');
      for (const f of e.dataTransfer?.files ?? []) void this.openAnyFile(f);
    });

    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('keyup', (e) => this.tool.onKeyUp(e));
  }

  private onKeyDown(e: KeyboardEvent): void {
    const target = e.target as HTMLElement;
    const inInput = target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA';
    if (inInput && !target.classList.contains('vcb-input')) return;
    if (this.ui.isModalOpen()) return;
    const ctrl = e.ctrlKey || e.metaKey;

    if (ctrl) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) return (e.preventDefault(), this.undo());
      if (k === 'y' || (k === 'z' && e.shiftKey)) return (e.preventDefault(), this.redo());
      if (k === 's') return (e.preventDefault(), void this.saveProject(e.shiftKey));
      if (k === 'o') return (e.preventDefault(), void this.openProjectDialog());
      if (k === 'a' && !inInput) return (e.preventDefault(), this.selection.selectAll());
      if (k === 'g' && !e.shiftKey) return (e.preventDefault(), this.makeGroupFromSelection());
      if (k === 'g' && e.shiftKey) return (e.preventDefault(), this.explodeSelectedGroup());
    }
    if (inInput) return;

    // 選択ツールで Esc → グループの編集を終了
    if (e.key === 'Escape' && this.tool.def.id === 'select' && this.model.activeGroup) {
      this.exitGroup();
      return;
    }
    // ツール固有のキー（Esc、矢印、Shift、Ctrl など）
    if (this.tool.onKeyDown(e)) {
      e.preventDefault();
      return;
    }
    if (ctrl || e.altKey) return;

    // 数字を打ち始めたら数値入力ボックスへ
    if (/^[0-9.\-+]$/.test(e.key) && this.tool.vcbLabel) {
      e.preventDefault();
      this.ui.startVcbTyping(e.key);
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      this.deleteSelection();
      return;
    }
    if (e.key === 'Z' && e.shiftKey) return this.zoomExtents();
    const shortcuts: Record<string, string> = {
      ' ': 'select',
      l: 'line',
      r: 'rect',
      c: 'circle',
      p: 'pushpull',
      k: 'profile',
      m: 'move',
      q: 'rotate',
      t: 'tape',
      e: 'eraser',
      b: 'paint',
      i: 'coord',
      o: 'orbit',
      h: 'pan',
      g: 'walk',
      f: 'furniture',
    };
    const id = shortcuts[e.key.toLowerCase()];
    if (id && !e.shiftKey) {
      e.preventDefault();
      this.setTool(id);
    }
  }

  submitVcb(text: string): void {
    if (!text.trim()) return;
    if (!this.tool.onVcb(text)) this.ui.toast('入力を解釈できませんでした');
  }

  // ------------------------------------------------------------------
  // 編集
  // ------------------------------------------------------------------

  undo(): void {
    this.tool.reset();
    const label = this.history.undo();
    if (label) this.ui.toast(`元に戻す: ${label}`);
  }

  redo(): void {
    this.tool.reset();
    const label = this.history.redo();
    if (label) this.ui.toast(`やり直し: ${label}`);
  }

  deleteSelection(): void {
    if (this.selection.isEmpty) return;
    for (const id of this.selection.faces) this.model.removeFace(id);
    for (const id of this.selection.edges) this.model.removeEdge(id);
    this.model.removeUnusedVertices();
    this.selection.clear();
    this.history.commit('削除');
  }

  /** 選択中の面に材料・色を塗る */
  paintSelection(color: string): void {
    if (!this.selection.faces.size) return this.ui.toast('先に面を選択してください（選択ツール: スペースキー）');
    for (const id of this.selection.faces) {
      const f = this.model.faces.get(id);
      if (f) f.color = color;
    }
    this.history.commit('ペイント');
  }

  /** 選択した面を押し出す（数値指定） */
  extrudeSelection(distance: number): void {
    const faces = [...this.selection.faces];
    if (!faces.length) return;
    for (const id of faces) {
      if (this.model.faces.has(id)) this.model.pushPull(id, distance, { keepBase: faces.length > 1 });
    }
    this.selection.clear();
    this.history.commit('押し出し');
  }

  // ------------------------------------------------------------------
  // プレゼン（見せるための表示・視点・資料の書き出し）
  // ------------------------------------------------------------------

  enterPresentation(): void {
    if (this.presentation.active) return;
    this.setTool('select');
    this.presentation.enter();
    // 左ドラッグで視点を回す（編集はしない）
    this.viewport.setNavigationMode('orbit');
    this.ui.setPresenting(true);
    if (!this.scenes.items.length && !this.model.isEmpty()) this.autoScenes();
  }

  exitPresentation(): void {
    if (!this.presentation.active) return;
    if (this.tool.def.id === 'walk' || this.tool.def.id === 'furniture') this.setTool('select');
    this.presentation.exit();
    this.viewport.setNavigationMode('default');
    this.setTool('select');
    this.ui.setPresenting(false);
  }

  updateRender(partial: Partial<RenderSettings>): void {
    this.presentation.update(partial);
    this.scheduleAutosave();
  }

  /** おまかせ仕上げ（材料の自動割り当て） */
  applyAutoFinish(presetId: string): void {
    const preset = FINISH_PRESETS.find((p) => p.id === presetId) ?? FINISH_PRESETS[0];
    const ids = this.selection.faces.size ? [...this.selection.faces] : undefined;
    const n = autoFinish(this.model, preset, ids);
    this.history.commit('おまかせ仕上げ');
    this.ui.toast(n ? `${n} 面に材料を付けました（${preset.name}）` : '材料を付ける面がありません');
  }

  /** おすすめの視点を追加する。thumbnails: false のときは一覧の小さな画像を後で描く（スライドショーとカメラを取り合わないように） */
  autoScenes(opts: { thumbnails?: boolean; quiet?: boolean } = {}): SceneView[] {
    const views = recommendedViews(this.model.boundingBox(), this.viewport.perspCamera.fov);
    if (!views.length) {
      this.ui.toast('モデルがありません');
      return [];
    }
    const added = views.map((v) => this.scenes.add(v));
    this.ui.markNewScenes(added.map((s) => s.id));
    if (!opts.quiet) this.ui.toast(`おすすめの視点を ${added.length} つ追加しました（一覧のいちばん下）`);
    if (opts.thumbnails !== false) void this.makeThumbnails(added);
    return added;
  }

  addCurrentScene(): void {
    const s = this.scenes.addCurrent();
    this.ui.markNewScenes([s.id]);
    this.ui.toast(`視点「${s.name}」を追加しました（一覧のいちばん下）`);
    void this.makeThumbnails([s]);
  }

  /** 一覧用の小さな画像（今の表示スタイルで描く） */
  async makeThumbnails(list: SceneView[]): Promise<void> {
    const vp = this.viewport;
    const keepP = vp.camera.position.clone();
    const keepT = vp.controls.target.clone();
    const keepHidden = this.scenes.layerState?.get();
    for (const s of list) {
      await this.scenes.goTo(s, false);
      s.thumbnail = this.presentation.renderImage({ width: 320, height: 180 }).toDataURL('image/jpeg', 0.8);
    }
    if (keepHidden) this.scenes.layerState?.set(keepHidden);
    vp.camera.position.copy(keepP);
    vp.controls.target.copy(keepT);
    vp.controls.update();
    vp.requestRender();
    this.scenes.emit();
  }

  // ------------------------------------------------------------------
  // グループ
  // ------------------------------------------------------------------

  /**
   * クリックした要素を、今の編集階層での選択単位に広げる。
   * 編集中の階層の外にあるグループは丸ごと 1 つとして扱う。
   */
  expandPick(ent: { edge?: number; face?: number }): { edges: number[]; faces: number[]; group: number } {
    const m = this.model;
    const g = ent.face !== undefined ? m.groupOfFace(ent.face) : ent.edge !== undefined ? m.groupOfEdge(ent.edge) : -1;
    if (g < 0) return { edges: [], faces: [], group: 0 };
    if (g === m.activeGroup) {
      return { edges: ent.edge !== undefined ? [ent.edge] : [], faces: ent.face !== undefined ? [ent.face] : [], group: g };
    }
    if (g !== 0) return { ...m.groupEntities(g), group: g };
    // グループ編集中に外側（グループ外）のものは選べない
    return { edges: [], faces: [], group: 0 };
  }

  /** 選択中のものがすべて 1 つのグループなら、その ID */
  selectedGroup(): number | undefined {
    const m = this.model;
    const gs = new Set<number>();
    for (const id of this.selection.faces) gs.add(m.groupOfFace(id));
    for (const id of this.selection.edges) gs.add(m.groupOfEdge(id));
    if (gs.size !== 1) return undefined;
    const g = [...gs][0];
    return g && g !== m.activeGroup ? g : undefined;
  }

  makeGroupFromSelection(): void {
    if (this.selection.isEmpty) return this.ui.toast('グループにする物を選択してください');
    if (this.model.activeGroup) return this.ui.toast('グループの中でさらにグループを作ることはまだできません');
    const gid = this.model.makeGroup(this.selection.edges, this.selection.faces);
    if (gid === undefined) return;
    this.history.commit('グループ作成');
    const ents = this.model.groupEntities(gid);
    this.selection.set(ents.edges, ents.faces);
    this.ui.toast('グループにしました。ダブルクリックで中を編集できます');
  }

  explodeSelectedGroup(): void {
    const g = this.selectedGroup();
    if (!g) return;
    this.model.explodeGroup(g);
    this.history.commit('グループ分解');
    this.selection.clear();
  }

  enterGroup(gid: number): void {
    if (!this.model.groups.has(gid)) return;
    this.tool.reset();
    this.model.activeGroup = gid;
    this.selection.clear();
    this.model.emitChange();
    this.ui.setContext(this.model.groups.get(gid)!.name);
  }

  exitGroup(): void {
    if (!this.model.activeGroup) return;
    const gid = this.model.activeGroup;
    this.model.activeGroup = 0;
    const ents = this.model.groupEntities(gid);
    this.selection.set(ents.edges, ents.faces);
    this.model.emitChange();
    this.ui.setContext(null);
  }

  extrudeLayer(layer: string, height: number): void {
    const n = extrudeLayer(this.model, layer, height);
    this.history.commit(`レイヤー押し出し: ${layer}`);
    this.ui.toast(`${n} 個の面を押し出しました`);
  }

  /** ＋（拡大）・－（縮小）ボタン。立ち位置のときは前後に歩く */
  zoomStep(zoomIn: boolean): void {
    if (this.tool instanceof WalkTool) this.tool.step(zoomIn ? 1 : -1);
    else this.viewport.zoomBy(zoomIn ? 0.75 : 1 / 0.75);
  }

  zoomExtents(): void {
    const box = this.model.boundingBox();
    for (const b of this.pointClouds.boundingBoxes()) box.union(b);
    box.union(this.sheets.boundingBox());
    if (box.isEmpty()) box.set(new Vector3(-5, 0, -5), new Vector3(5, 3, 5));
    this.viewport.zoomToBox(box);
  }

  // ------------------------------------------------------------------
  // ファイル
  // ------------------------------------------------------------------

  async openAnyFile(file: File, handle?: FileHandleLike): Promise<void> {
    const name = file.name.toLowerCase();
    try {
      if (name.endsWith('.json') || name.endsWith('.3dcad')) return await this.openProject(file, handle);
      // 拡張子が変わっていても（携帯で .3dcad.txt になった・拡張子なしなど）、中身が 3DCAD のプロジェクトなら開く
      const head = await file.slice(0, 200).text();
      if (/^\s*\{/.test(head) && /"app"\s*:\s*"3DCAD"/.test(head)) return await this.openProject(file, handle);
      if (name.endsWith('.dxf') || name.endsWith('.sfc') || name.endsWith('.jww') || name.endsWith('.pdf') || /\.(png|jpe?g|webp|gif|bmp)$/.test(name)) {
        return await this.importSheetFile(file);
      }
      if (detectPointCloudFormat(name)) return await this.importPointCloudFile(file);
      if (name.endsWith('.p21') || name.endsWith('.dwg')) {
        this.ui.alert(
          '未対応の形式',
          `${file.name} は直接読み込めません。<br>発注図面を CAD（または SXF ブラウザなど）で <b>DXF</b>・<b>SFC</b>・<b>JWW</b> に変換してから読み込んでください。PDF なら図面シートとして読み込めます。`,
        );
        return;
      }
      this.ui.toast(`対応していないファイルです: ${file.name}`);
    } catch (err) {
      console.error(err);
      this.ui.alert('読み込みエラー', String((err as Error).message ?? err));
    }
  }

  async newProject(): Promise<void> {
    if (!this.model.isEmpty() && !(await this.ui.confirm('新規作成', '現在のモデルを破棄して新規作成しますか？', '新規作成'))) return;
    this.tool.reset();
    this.dimensions.clear();
    this.model.clear();
    for (const c of [...this.pointClouds.clouds]) this.pointClouds.remove(c);
    void this.sheets.load([]);
    this.scenes.load([]);
    this.exitPresentation();
    this.geo.load({});
    loadMaterialSettings(readMaterialDefaults());
    this.history.reset();
    this.projectName = '無題';
    this.projectHandle = null;
    this.ui.refreshAll();
    void clearAutosave();
  }

  toProjectFile(): ProjectFile {
    const cam = this.viewport.camera;
    return {
      app: '3DCAD',
      version: 1,
      savedAt: new Date().toISOString(),
      model: this.model.toJSON(),
      geo: this.geo.toJSON(),
      sheets: this.sheets.toJSON(),
      scenes: this.scenes.toJSON(),
      render: this.presentation.settings,
      materials: materialSettings(),
      name: this.projectName,
      pointClouds: [
        ...this.pointClouds.clouds.map((c) => ({
          name: c.name,
          georeferenced: c.options.georeferenced,
          axisOrder: c.options.axisOrder,
          count: c.raw.count,
        })),
        ...this.pointCloudRefs.filter((r) => !this.pointClouds.clouds.some((c) => c.name === r.name)),
      ],
      camera: { position: cam.position.toArray(), target: this.viewport.controls.target.toArray() },
    };
  }

  async loadProjectFile(p: ProjectFile): Promise<void> {
    this.tool.reset();
    this.dimensions.clear();
    this.geo.load(p.geo ?? {});
    loadMaterialSettings(p.materials ?? readMaterialDefaults());
    this.model.load(p.model);
    await this.sheets.load([...(p.sheets ?? []), ...(p.underlays ?? []).map(sheetFromLegacyUnderlay)]);
    this.scenes.load(p.scenes ?? []);
    // 日付はいつも開いた日にする（時刻や見た目はファイルのまま）
    if (p.render) this.presentation.settings = { ...this.presentation.settings, ...p.render, ...todayMonthDay() };
    this.pointCloudRefs = p.pointClouds ?? [];
    this.history.reset();
    if (p.camera) {
      this.viewport.camera.position.fromArray(p.camera.position);
      this.viewport.controls.target.fromArray(p.camera.target);
      this.viewport.controls.update();
    }
    this.ui.refreshAll();
    const missing = this.pointCloudRefs.filter((r) => !this.pointClouds.clouds.some((c) => c.name === r.name));
    if (missing.length) {
      this.ui.toast(`点群は保存されていません。必要なら再度読み込んでください: ${missing.map((m) => m.name).join(', ')}`, 8000);
    }
  }

  /** 開いている（または保存した）プロジェクトファイル。上書き保存に使う */
  projectHandle: FileHandleLike | null = null;

  async openProject(file: File, handle?: FileHandleLike): Promise<void> {
    const p = parseProject(await readProjectText(file));
    this.projectName = file.name.replace(/\.3dcad\.json$|\.json$|\.3dcad$/i, '');
    await this.loadProjectFile(p);
    this.projectHandle = handle ?? null;
    this.ui.toast(`開きました: ${file.name}`);
  }

  /** 「開く」: 使えるならファイルの場所も覚える（上書き保存できる） */
  async openProjectDialog(): Promise<void> {
    const picked = await pickOpenFile();
    if (picked === undefined) return this.ui.pickFile('open');
    if (!picked) return;
    try {
      await this.openProject(picked.file, picked.handle);
    } catch (err) {
      this.ui.alert('読み込みエラー', String((err as Error).message ?? err));
    }
  }

  /**
   * プロジェクトを保存。開いたファイル・前に保存したファイルがあれば上書き、
   * なければ（または saveAs）保存場所を選ぶ。
   */
  async saveProject(saveAs = false): Promise<void> {
    const blob = () => new Blob([JSON.stringify(this.toProjectFile())], { type: 'application/json' });
    try {
      if (this.projectHandle && !saveAs) {
        await writeHandle(this.projectHandle, blob());
        this.ui.toast(`上書き保存しました: ${this.projectHandle.name}`);
        return;
      }
      const target = await chooseSaveTarget(`${this.projectName}${PROJECT_EXT}`, { group: 'project', ask: saveAs ? true : undefined });
      if (!target) return this.ui.toast('保存を取りやめました');
      await target.write(blob());
      if (target.handle) {
        this.projectHandle = target.handle;
        this.projectName = target.name.replace(/\.3dcad\.json$|\.json$|\.3dcad$/i, '');
      }
      this.ui.toast(target.handle ? `保存しました: ${target.name}` : `保存しました（ダウンロード）: ${target.name}`);
    } catch (err) {
      if ((err as Error).name === 'AbortError') return this.ui.toast('保存を取りやめました');
      console.error(err);
      this.ui.alert('保存できませんでした', `${String((err as Error).message ?? err)}<br>作業はブラウザ内に自動保存されています。`);
    }
  }

  private scheduleAutosave(): void {
    clearTimeout(this.autosaveTimer);
    this.autosaveTimer = window.setTimeout(() => {
      saveAutosave(this.toProjectFile()).catch((e) => console.warn('自動保存に失敗', e));
    }, 1500);
  }

  /** 前回の続き（自動保存）を開く。起動時は新規で始め、必要なときにメニューから呼ぶ */
  async restoreAutosave(): Promise<void> {
    const p = await loadAutosave();
    if (!p || (p.model.faces.length === 0 && p.model.edges.length === 0 && !p.sheets?.length)) {
      this.ui.toast('自動保存されたデータはありません');
      return;
    }
    const when = new Date(p.savedAt).toLocaleString('ja-JP');
    if (!this.model.isEmpty() && !(await this.ui.confirm('前回の続きを開く', `今のモデルを閉じて、${when} に自動保存された作業を開きますか？`, '開く'))) return;
    await this.loadProjectFile(p);
    if (p.name) this.projectName = p.name;
    this.zoomExtents();
    this.ui.toast(`前回の続き（${when} の自動保存）を開きました`);
  }

  // ---- サンプル ----

  /** サンプルの配置図（公共座標の DXF）と点群を読み込んで立体化する */
  async loadSample(): Promise<void> {
    try {
      this.ui.toast('サンプルを読み込んでいます…');
      const [dxfBuf, xyzText] = await Promise.all([
        fetch('./sample_plan_jgd2011_9kei.dxf').then((r) => r.arrayBuffer()),
        fetch('./sample_ground_jgd2011_9kei.xyz').then((r) => r.text()),
      ]);
      this.tool.reset();
      this.geo.setZone(9);
      const drawing = parseDxf(decodeDxf(dxfBuf));
      importDrawing(this.model, this.geo, drawing, {
        unitToMeters: 1,
        georeferenced: true,
        elevation: 12,
        layers: new Set(drawing.layers.map((l) => l.name)),
        faceLayers: new Set(['建物外形', '擁壁']),
      });
      extrudeLayer(this.model, '建物外形', 6);
      extrudeLayer(this.model, '擁壁', 1.2);
      this.history.commit('サンプル読み込み');
      const raw = parseTextPoints(xyzText);
      this.pointClouds.add('サンプル地盤点群.xyz', raw, { georeferenced: true, axisOrder: 'EN' });
      this.ui.refreshAll();
      this.zoomExtents();
      this.ui.toast('サンプル: 公共座標（第9系）の配置図を 6m で押し出し、地盤の点群と重ねました', 7000);
    } catch (err) {
      this.ui.alert('サンプルを読み込めません', String((err as Error).message ?? err));
    }
  }

  /**
   * 見本のモデル（samples/models/<名前>.3dcadz・中身は gzip した .3dcad）を開く。大きいので gzip で置き、開くときに展開する。
   * URL に ?model=<名前> を付けると、起動してすぐ開く。
   */
  async openSampleModel(name: string): Promise<void> {
    if (!/^[a-z0-9-]+$/.test(name)) return;
    try {
      this.ui.toast('見本のモデルを読み込んでいます…（数秒かかります）', 6000);
      // .gz の拡張子だと、サーバーによっては勝手に展開して送ってくるので、独自の拡張子にしている
      // 固定URLで差し替える見本も、別端末ですぐ最新版を確認できるよう
      // HTTPキャッシュを使わず毎回取得する。
      const res = await fetch(`./models/${name}.3dcadz`, { cache: 'no-store' });
      if (!res.ok) throw new Error('見本のモデルが見つかりません');
      const buf = new Uint8Array(await res.arrayBuffer());
      const gz = buf[0] === 0x1f && buf[1] === 0x8b;
      const text = gz ? await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text() : new TextDecoder().decode(buf);
      await this.openAnyFile(new File([text], `${name}.3dcad`));
    } catch (err) {
      console.error(err);
      this.ui.alert('読み込みエラー', String((err as Error).message ?? err));
    }
  }

  /**
   * サンプル: 住宅の平面図・南立面図・東立面図（DXF）を図面シートとして配置し、
   * 「図面から立体」と同じ処理で 3 枚の外形の重なりから屋根付きの建物を作る。
   */
  async loadHouseSample(): Promise<void> {
    try {
      this.ui.toast('サンプル図面を読み込んでいます…');
      const load = async (f: string) => parseDxf(decodeDxf(await fetch(`./${f}`).then((r) => r.arrayBuffer())));
      const [plan, south, east] = await Promise.all([load('house_plan.dxf'), load('house_south.dxf'), load('house_east.dxf')]);
      this.tool.reset();
      const opt = (layers: string[]) => ({ unitToMeters: 0.001, layers: new Set(layers), georeferenced: false, elevation: 0 });
      const sp = await this.addSheet(sheetFromDrawing('平面図（サンプル）', 'plan', plan, opt(['外壁', '間仕切', '通り芯']), this.geo), false);
      const ss = await this.addSheet(sheetFromDrawing('南立面図（サンプル）', 'south', south, opt(['GL', '外形', '建具']), this.geo));
      const se = await this.addSheet(sheetFromDrawing('東立面図（サンプル）', 'east', east, opt(['GL', '外形', '建具']), this.geo));
      // 各図面の外形（建物の中央付近をクリックしたのと同じ）
      const outline = (s: Sheet, u: number, v: number) =>
        (this.sheets.pickOutline(s, [u, v]) ?? []).map(([a, b]) => this.sheets.toWorld(s, a, b));
      const r = await intersectProfiles([
        { kind: 'plan', outline: outline(sp, 2, 2) },
        { kind: 'vertical', outline: outline(ss, 3, 2.6), axis: this.sheets.axisU(ss) },
        { kind: 'vertical', outline: outline(se, 3, 2.6), axis: this.sheets.axisU(se) },
      ]);
      if (r) this.model.addPolyFacesAsGroup(r.points, r.faces, '住宅（サンプル）');
      this.history.commit('サンプル（図面から立体）');
      this.ui.refreshAll();
      this.zoomExtents();
      this.ui.showPanel('sheets');
      this.ui.toast('平面図・南立面図・東立面図の外形を重ねて立体にしました。「図面から立体」ツール（K）で同じ操作ができます', 9000);
    } catch (err) {
      this.ui.alert('サンプルを読み込めません', String((err as Error).message ?? err));
    }
  }

  // ---- 図面シート（平面図・立面図・断面図） ----

  /** 立面図などを置くときの基準になる範囲（平面図シートとモデル） */
  private referenceBox(): Box3 {
    const box = this.sheets.boundingBox((s) => s.visible && s.view === 'plan');
    box.union(this.model.boundingBox());
    return box;
  }

  /** 図面ファイル（DXF / SFC / JWW / PDF / 画像）を図面シートとして読み込む */
  async importSheetFile(file: File, presetView?: SheetView): Promise<void> {
    const name = file.name.toLowerCase();
    const buf = await file.arrayBuffer();
    const isRaster = name.endsWith('.pdf') || /\.(png|jpe?g|webp|gif|bmp)$/.test(name);
    let drawing: Drawing2D | null = null;
    if (!isRaster) {
      if (name.endsWith('.sfc')) {
        const res = await this.ui.form('SXF(SFC) の読み込み', [
          { key: 'scale', label: '図面の縮尺 1/', type: 'number', value: '100' },
        ], { description: 'SFC の座標は用紙上の mm です。図面の縮尺を入力してください（例: 1/100 なら 100）。' });
        if (!res) return;
        drawing = parseSfc(new TextDecoder('shift_jis').decode(buf), Number(res.scale) || 1);
      } else if (name.endsWith('.jww')) {
        drawing = parseJww(buf);
      } else {
        drawing = parseDxf(decodeDxf(buf));
      }
    }
    const opt = await this.ui.sheetImportDialog(file.name, drawing, name.endsWith('.pdf'), presetView);
    if (!opt) return;
    this.tool.reset();
    if (opt.mode === 'model' && drawing) {
      // 従来の方法: 平面図の線をモデルに取り込み、面を張る
      const res = importDrawing(this.model, this.geo, drawing, opt.model!);
      this.history.commit(`図面読み込み: ${file.name}`);
      this.ui.refreshAll();
      this.zoomExtents();
      this.ui.toast(`読み込み完了: エッジ ${res.edges} 本・面 ${res.faces} 枚。「レイヤー」パネルの「押し出し」で一括立体化できます`, 8000);
      if (res.faces > 0) this.ui.showPanel('layers');
      return;
    }
    let data: SheetData;
    if (drawing) {
      data = sheetFromDrawing(opt.name, opt.view, drawing, opt.lines!, this.geo);
    } else if (name.endsWith('.pdf')) {
      this.ui.toast('PDF を変換しています…');
      const raster = await rasterizePdf(buf, opt.page);
      data = sheetFromRaster(opt.name, opt.view, raster, opt.scale);
    } else {
      data = sheetFromRaster(opt.name, opt.view, await loadImage(file));
    }
    await this.addSheet(data, !(drawing && opt.view === 'plan' && opt.lines?.georeferenced));
    this.ui.showPanel('sheets');
    this.ui.toast(
      data.view === 'plan'
        ? '平面図を配置しました。続けて立面図・断面図を読み込むと、建物の横に立てて配置します'
        : `${VIEW_LABEL[data.view]}を立てて配置しました。「位置合わせ」で平面図の通り芯などに合わせ、「高さ合わせ」で GL を 0 にしてください`,
      9000,
    );
  }

  /** 図面シートを追加し、位置を決めて表示 */
  async addSheet(data: SheetData, autoPlace = true): Promise<Sheet> {
    if (autoPlace) {
      if (data.view === 'plan') {
        // 平面図は画面の中心付近（または既存の平面図の隣）に置く
        if (!data.segments || !this.sheets.items.some((s) => s.view === 'plan')) {
          const t = this.viewport.controls.target;
          if (data.image) data.origin = [t.x - (data.width * data.scale) / 2, data.origin[1], t.z + (data.height * data.scale) / 2];
        }
      } else {
        this.sheets.autoPlace(data, this.referenceBox());
      }
    }
    const s = await this.sheets.add(data);
    this.zoomExtents();
    return s;
  }

  // ---- 点群 ----

  async importPointCloudFile(file: File): Promise<void> {
    const opts = await this.ui.form(
      `点群の読み込み: ${file.name}`,
      [
        {
          key: 'georef',
          label: '座標',
          type: 'select',
          value: 'public',
          options: [
            ['public', '公共座標（平面直角座標）としてそのまま配置'],
            ['local', 'ローカル座標（点群の中心を原点に置く）'],
          ],
        },
        {
          key: 'order',
          label: '列の並び',
          type: 'select',
          value: 'EN',
          options: [
            ['EN', 'x=東(Y), y=北(X)  … LAS・GIS の標準'],
            ['NE', 'x=北(X), y=東(Y)  … 測量の XY 順'],
          ],
        },
        { key: 'max', label: '表示する最大点数（万点）', type: 'number', value: '300' },
      ],
      {
        description: `プロジェクトは平面直角座標 第${this.geo.zone}系です（「座標系」パネルで変更）。点群スコープなど他のソフトで作った点群も、同じ公共座標であればモデルと重なります。`,
      },
    );
    if (!opts) return;
    this.ui.toast('点群を読み込んでいます…');
    const buf = await file.arrayBuffer();
    const raw = parsePointCloud(file.name, buf, { maxPoints: Math.max(1, Number(opts.max) || 300) * 10000 });
    this.pointClouds.add(file.name, raw, {
      georeferenced: opts.georef === 'public',
      axisOrder: opts.order as AxisOrder,
    });
    this.zoomExtents();
    this.ui.refreshAll();
    this.ui.showPanel('pointclouds');
    this.ui.toast(
      `${raw.format}: ${raw.count.toLocaleString()} 点を表示（全 ${raw.totalCount.toLocaleString()} 点）。点群の点にスナップして作図できます`,
      8000,
    );
  }

  // ---- 書き出し ----

  async exportAs(kind: 'glb' | 'usdz' | 'obj' | 'obj-local' | 'dxf' | 'dxf-local'): Promise<void> {
    const base = this.projectName;
    const ext = kind.replace('-local', '');
    // 保存場所は、クリックした直後に選ぶ（作るのに時間がかかっても選べるように）
    const target = await chooseSaveTarget(`${base}.${ext}`);
    if (!target) return this.ui.toast('書き出しを取りやめました');
    try {
      let blob: Blob;
      switch (kind) {
        case 'glb':
          blob = await exportGLB(this.model, this.geo, { centerOnOrigin: true, includeEdges: false, scale: 1 });
          break;
        case 'usdz':
          blob = await exportUSDZ(this.model, { centerOnOrigin: true, includeEdges: false, scale: 1 });
          break;
        case 'obj':
        case 'obj-local':
          blob = new Blob([exportOBJ(this.model, this.geo, kind === 'obj')], { type: 'text/plain' });
          break;
        default:
          blob = new Blob([exportDXF(this.model, this.geo, kind === 'dxf')], { type: 'application/dxf' });
      }
      await target.write(blob);
      this.ui.toast(`書き出しました: ${target.name}`);
    } catch (err) {
      console.error(err);
      this.ui.alert('書き出しエラー', String((err as Error).message ?? err));
    }
  }
}
