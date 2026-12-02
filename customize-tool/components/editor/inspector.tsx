"use client";

/**
 * Right sidebar: the layer list (regions, top = drawn last) and the selected
 * region's properties — geometry, kind-specific config, and for image zones
 * the option GROUPS placed in it (each group = one sub asset + its versions).
 */

import { Fragment, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  Eye,
  EyeOff,
  Frame,
  GripVertical,
  ImageIcon,
  Loader2,
  Move,
  Pencil,
  Plus,
  RefreshCw,
  Scissors,
  Trash2,
  Type,
  Upload,
  UserSquare,
  Users,
  X,
} from "lucide-react";
import { CT_FONTS } from "../../config";
import type { CtProductPrint } from "../../types/print";
import type { CtSheetOverflow } from "../../types";
import { outsideSafe } from "../print/layer-print-section";
import { useLayerInk, type CtLayerInk } from "./use-layer-ink";
import type {
  CtAsset,
  CtPhotoNameConfig,
  CtOptionDisplay,
  CtTextFormat,
  CtMainFrame,
  CtPhotoCapabilities,
  CtPhotoSelection,
  CtAiStyle,
  CtPhotoFrame,
  CtPhotoMode,
  CtPhotoStyleRef,
  CtRegion,
  CtRegionItem,
  CtRegionKind,
  CtSelection,
  CtTextAlign,
  CtTransform,
  CtTextMode,
} from "../../types";
import { CT_BASE_OPTION, CT_PHOTO_MULTI_MAX } from "../../types";
import { bandShape, fitZoneToBounds, IDENTITY_PHOTO_FRAME, IDENTITY_TRANSFORM, orientedBox, resolvePhotoFrame, shapeBounds, textBand } from "../../lib/geometry";
import { faceTargets } from "../../lib/face-center";
import { photoNameConfig } from "../../lib/photo-name";
import { useImageSize } from "./use-image-size";
import { useLibraryFonts } from "../font-library";
import { charSetBounds, placeCharSet } from "../../lib/char-set-layers";
import { layerGroups } from "../../lib/layer-groups";
import { aiStyleAsksName, aiStyleTileUrl } from "../../lib/ai-style-models";
import { defaultRegionSelection, formOrder, hasTestPhoto, isLinkedLayer, isValidDate, normalizeRegion, textMode, variantsOf, zoneSubtree } from "../../lib/design";
import { CT_FACE_STYLES, CT_FREE_STYLES, aiStyleRef, isAiStyleRef, needsServer, photoMode, styleEngine, styleFamily, styleLabel } from "../../lib/photo-styles";
import { AiStyleDialog } from "./ai-style-dialog";
import { useAiStyles } from "./ai-styles-store";
import { processName, processPhoto } from "../../lib/photo-process";
import { ctApi } from "../../lib/api-client";
import { OptionThumb } from "./option-thumb";
import { dominantColor } from "../../lib/dominant-color";
import { ColorLayerTexts, TextColorBy } from "./text-color-by";
import { CHECKER_STYLE, CtButton, CtCheckbox, CtField, CtInput, CtNumber, CtSelect, CtTextarea, CtTooltip, cx } from "../ui";
import type { DesignApi } from "./use-design";
import { updateItem, updateRegion } from "./use-design";

const KIND_ICON: Record<CtRegionKind, typeof ImageIcon> = { image: ImageIcon, text: Type, photo: UserSquare };

/** The Layers panel's groups (Teeinblue's Preview / Print groups + the shared design layers). */
type LayerGroupKey = "preview" | "print" | "both";

export interface InspectorProps {
  design: DesignApi;
  assets: CtAsset[];
  selection: CtSelection;
  selectedRegionId: string | null;
  onSelectRegion: (id: string | null) => void;
  activeItemId: string | null;
  onActiveItem: (id: string | null) => void;
  /** The selected photo zone's child frame is selected (its Layers sub-row), not the zone. */
  frameSelected: boolean;
  onSelectFrame: (regionId: string) => void;
  /** Delete a photo zone's child frame; the zone stays. */
  onRemoveFrame: (regionId: string) => void;
  showOverlay: boolean;
  onToggleOverlay: () => void;
  /** The mouse is over a layer row (null = left it): the canvas shows that layer's frame. */
  onHoverRegion: (id: string | null) => void;
  /** The phôi trơn (Preview group's fixed row): opens the scene dialog — upload / place the design on the phôi. */
  onOpenScene?: () => void;
  /**
   * The product base the artwork is viewed on (2026-11-08: the base owns the phôi and the khuôn in — the two fixed rows
   * show the base's and open its page). undefined = the old rows (the artwork's own phôi); null = no base picked.
   */
  base?: { id: string; name: string; phoiUrl: string | null; khuon: string | null } | null;
  /** A cut-to-shape base: the versions' AI phôi (the customer's preview) — how many are made, and the dialog. */
  phoiAi?: { done: number; total: number; onOpen: () => void } | null;
  /** Show an option on the canvas. */
  onPreviewOption: (regionId: string, assetId: string) => void;
  /** The text a text zone shows on the canvas (and in the Mockups samples). */
  onSampleText: (regionId: string, text: string) => void;
  onSetSwatch: (asset: CtAsset, color: string) => void;
  /** Customer-photo zones: try a local photo on the canvas (not saved). */
  onPhotoSelection: (regionId: string, sel: CtPhotoSelection) => void;
  /** A test photo is being processed (label for the canvas spinner); null = done. */
  onPhotoBusy: (regionId: string, label: string | null) => void;
  /** The shown version's picture, as the bottom row of Layers: a frame moved / resized like a layer. */
  mainLayer: { asset: CtAsset; frame: CtMainFrame; board: { w: number; h: number } } | null;
  mainSelected: boolean;
  onSelectMain: () => void;
  onMainFrame: (f: CtMainFrame) => void;
  /** Save what is shown now as one more artwork in the product's library folder. */
  onSaveArtwork: (name: string) => Promise<void>;
  /** An artwork is being saved (also the versions' own ones after Lưu thiết kế). */
  artworkBusy: boolean;
  /** The product's library folder, once it has one. */
  artworkFolder: string | null;
  /** Show (and edit) a text / photo zone as one of its sub-options; null = its own look. */
  onZoneOption: (regionId: string, optionId: string | null) => void;
  /** The khuôn in the product is made on: placement / fill / print-only per layer, the safe zone check. */
  print?: CtProductPrint | null;
  /** The base's khuôn is sewn pieces: where a layer's part above the sheet's top cut line is printed (its rule). */
  sheetOverflow?: CtSheetOverflow | null;
  /** The bộ nhân vật picked as a whole (its layers' ids) — its row in Layers selects it. */
  selectedSet: string[] | null;
  onSelectSet: (ids: string[]) => void;
  /** ⌘ / Ctrl-click: these layers join the picked ones, or leave them (all in already). */
  onToggleMany: (ids: string[]) => void;
  /** Shift-click: exactly these layers picked (a range of the list). */
  onPickMany: (ids: string[]) => void;
  /** Save the picked layers as a bộ clipart of their own (absent: no version to take them from). */
  onExtractSet?: (ids: string[]) => void;
}

/** "Choose state: Texas" — the option a child zone belongs to. */

/** A layer's name as listed: without the " [4]" its version adds (the list only shows the version on the canvas). */
const layerLabel = (name: string) => name.replace(/ \[[^\]]*\]$/, "");

function parentLabel(regions: CtRegion[], assets: CtAsset[], r: CtRegion): string {
  const p = r.config.parent;
  const parent = p ? regions.find((x) => x.id === p.regionId) : undefined;
  if (!p || !parent) return "?";
  if (parent.kind === "image") return `${parent.name}: ${assets.find((a) => a.id === p.optionId)?.name ?? "ảnh"}`;
  const o = normalizeRegion(parent).config.options;
  return `${parent.name}: ${p.optionId === CT_BASE_OPTION ? o.baseName || "Mặc định" : (o.list.find((x) => x.id === p.optionId)?.name ?? "?")}`;
}

export function Inspector(props: InspectorProps) {
  const { design, selectedRegionId } = props;
  const regions = design.state.regions;
  // Layers panel lists topmost first, like Photoshop. This is also the order
  // customers see the options in.
  const ordered = formOrder(regions);
  const region = regions.find((r) => r.id === selectedRegionId);
  /** Where each image layer really has pixels: a full-canvas clipart frame with the part inside is not "outside". */
  const ink = useLayerInk(regions, design.state.items, props.assets, !!props.print);
  const [renaming, setRenaming] = useState<string | null>(null);
  // Drag-to-restack: the dragged layers (one layer, or a whole bộ — asked 2026-11-12) and where they would land
  // (index in `ordered`, 0..n). `dragId` = the row being dragged (a layer id, or the bộ's first layer).
  const [dragIds, setDragIds] = useState<string[] | null>(null);
  const dragId = dragIds?.[0] ?? null;
  const [dropAt, setDropAt] = useState<number | null>(null);
  /** Bộ nhân vật groups opened (by the first layer's id — a version's own copy of a set is its own group). */
  const [openSets, setOpenSets] = useState<Set<string>>(new Set());
  /** A bộ nhân vật's layers (CtRegionConfig.charSet) side by side in the list are ONE row "Bộ …" with them under it. */
  const setGroups = new Map<string, CtRegion[]>();
  {
    let head: string | null = null;
    ordered.forEach((r, i) => {
      const set = r.config?.charSet?.projectId;
      if (!set) {
        head = null;
        return;
      }
      if (!head || ordered[i - 1]?.config?.charSet?.projectId !== set) head = r.id;
      setGroups.set(head, [...(setGroups.get(head) ?? []), r]);
    });
  }
  const groupOf = (id: string): string | null => {
    for (const [head, list] of setGroups) if (list.some((x) => x.id === id)) return head;
    return null;
  };
  const selectedGroup = selectedRegionId ? groupOf(selectedRegionId) : props.selectedSet?.[0] ? groupOf(props.selectedSet[0]) : null;
  const toggleSet = (head: string) =>
    setOpenSets((cur) => {
      const next = new Set(cur);
      if (next.has(head)) next.delete(head);
      else next.add(head);
      return next;
    });
  /** The last layer clicked without Shift: a Shift-click picks everything from it to the clicked one. */
  const anchor = useRef<string | null>(null);
  const picked = new Set(props.selectedSet ?? []);
  /** A click on a row: alone, ⌘/Ctrl toggles it in the picked layers, Shift picks the range from the last click. */
  const clickRow = (e: React.MouseEvent, ids: string[], single: () => void) => {
    if (e.metaKey || e.ctrlKey) {
      props.onToggleMany(ids);
      anchor.current = ids[0] ?? null;
      return;
    }
    if (e.shiftKey && anchor.current) {
      const from = ordered.findIndex((x) => x.id === anchor.current);
      const ends = ids.map((id) => ordered.findIndex((x) => x.id === id)).filter((i) => i >= 0);
      if (from >= 0 && ends.length) {
        const lo = Math.min(from, ...ends);
        const hi = Math.max(from, ...ends);
        props.onPickMany(ordered.slice(lo, hi + 1).map((x) => x.id));
        return;
      }
    }
    anchor.current = ids[0] ?? null;
    single();
  };
  const removeMany = (ids: string[]) => {
    const gone = new Set(ids.flatMap((id) => [...zoneSubtree(regions, id)]));
    design.commit((s) => ({ ...s, regions: s.regions.filter((r) => !gone.has(r.id)), items: s.items.filter((i) => !gone.has(i.region_id)) }));
    props.onSelectRegion(null);
  };

  /** Move layers (kept in their own order) to slot `at` of the topmost-first list; sort_order is its mirror. */
  const restack = (ids: string[], at: number) =>
    design.commit((s) => {
      const list = formOrder(s.regions);
      const moving = new Set(ids);
      const moved = list.filter((r) => moving.has(r.id));
      if (!moved.length) return s;
      const before = list.slice(0, at).filter((r) => moving.has(r.id)).length;
      const rest = list.filter((r) => !moving.has(r.id));
      const to = at - before;
      const next = [...rest.slice(0, to), ...moved, ...rest.slice(to)];
      if (next.every((r, k) => r.id === list[k].id)) return s;
      // Stored bottom-first: the save RPC rewrites sort_order from array position.
      const bottomFirst = next.reverse();
      return { ...s, regions: bottomFirst.map((r, k) => ({ ...r, sort_order: k })) };
    });

  /** Where a drop over row `index` (upper half: before it) lands. A layer from outside a bộ never lands inside it: it
   * goes to the bộ's nearer end, so a bộ stays one block. */
  const dropSlot = (index: number, upper: boolean): number => {
    const at = upper ? index : index + 1;
    const r = ordered[index];
    const head = r?.config?.charSet ? groupOf(r.id) : null;
    const list = head ? (setGroups.get(head) ?? []) : [];
    if (!head || !dragIds || dragIds.every((id) => list.some((x) => x.id === id) && dragIds.length < list.length)) return at;
    const first = ordered.findIndex((x) => x.id === list[0].id);
    const last = first + list.length;
    return at - first <= last - at ? first : last;
  };

  const endDrag = () => {
    setDragIds(null);
    setDropAt(null);
  };

  const remove = (id: string) => {
    // Its child zones go with it.
    const gone = zoneSubtree(regions, id);
    design.commit((s) => ({ ...s, regions: s.regions.filter((r) => !gone.has(r.id)), items: s.items.filter((i) => !gone.has(i.region_id)) }));
    props.onSelectRegion(null);
  };

  const rename = (id: string, name: string) => {
    setRenaming(null);
    const clean = name.trim();
    if (!clean) return;
    design.commit((s) => updateRegion(s, id, (r) => (r.name === clean ? r : { ...r, name: clean })));
  };

  /** One layer row (and, the first layer of a bộ, the bộ's row above it). `flat`: no bộ grouping (the Preview / Print
   * groups list their few layers one by one). `index` = its place in the whole topmost-first list (drag-to-restack). */
  const renderRow = (r: CtRegion, index: number, flat: boolean) => {
          const Icon = KIND_ICON[r.kind];
          const hasFrame = r.kind === "photo" && r.config.photo?.frame?.enabled !== false && hasTestPhoto(props.selection[r.id]);
          const frameActive = hasFrame && r.id === selectedRegionId && props.frameSelected;
          const group = !flat && r.config?.charSet ? groupOf(r.id) : null;
          const groupList = group ? (setGroups.get(group) ?? []) : [];
          const groupOpen = !!group && openSets.has(group);
          return (
            <Fragment key={r.id}>
            {group === r.id && (
              <div
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", r.id);
                  setDragIds(groupList.map((x) => x.id));
                }}
                onDragOver={(e) => {
                  if (!dragIds) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  const box = e.currentTarget.getBoundingClientRect();
                  const first = index;
                  // Over a bộ's row: before it (upper half), else after the whole bộ when closed / at its top when open.
                  setDropAt(e.clientY < box.top + box.height / 2 || groupOpen ? first : first + groupList.length);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragIds && dropAt !== null) restack(dragIds, dropAt);
                  endDrag();
                }}
                onDragEnd={endDrag}
                onClick={(e) => clickRow(e, groupList.map((x) => x.id), () => props.onSelectSet(groupList.map((x) => x.id)))}
                onMouseEnter={() => props.onHoverRegion(null)}
                className={cx(
                  "group relative flex cursor-pointer items-center gap-2 px-3 py-1.5",
                  dragId === r.id && "opacity-40",
                  props.selectedSet && !selectedRegionId && selectedGroup === group ? "bg-sky-500/15" : selectedGroup === group ? "bg-sky-500/5" : "hover:bg-accent",
                )}
                title="Bộ nhân vật v2 — bấm để chọn cả bộ (kéo / co giãn cả bộ trên canvas); kéo hàng này lên / xuống để đổi thứ tự cả bộ; ⌘-click thêm vào các layer đang chọn; mũi tên để mở / đóng các layer bên trong"
              >
                {dragIds && dropAt === index && <span className="pointer-events-none absolute inset-x-1 top-0 h-0.5 -translate-y-1/2 rounded bg-sky-500" />}
                {dragIds && !groupOpen && dropAt === index + groupList.length && (
                  <span className="pointer-events-none absolute inset-x-1 bottom-0 h-0.5 translate-y-1/2 rounded bg-sky-500" />
                )}
                <GripVertical className="-ml-2 h-3.5 w-3.5 shrink-0 cursor-grab text-muted-foreground/50 active:cursor-grabbing" />
                <button
                  className="-ml-2 rounded p-0.5 hover:bg-background"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleSet(group);
                  }}
                  aria-label={groupOpen ? "Đóng bộ" : "Mở bộ"}
                >
                  {groupOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                </button>
                <Users className="h-3.5 w-3.5 shrink-0 text-violet-500" />
                <span className="flex-1 truncate font-medium">{r.config.charSet?.name || "Bộ nhân vật"}</span>
                <span className="text-[10px] text-muted-foreground">{groupList.length} layer</span>
                <span className="hidden gap-0.5 group-hover:flex">
                  <LayerButton label="Tách 1 nhân vật / phần của bộ thành bộ clipart mới" onClick={() => props.onSelectSet(groupList.map((x) => x.id))}>
                    <Scissors className="h-3 w-3" />
                  </LayerButton>
                  <LayerButton label="Xoá cả bộ khỏi version" danger onClick={() => removeMany(groupList.map((x) => x.id))}>
                    <Trash2 className="h-3 w-3" />
                  </LayerButton>
                </span>
              </div>
            )}
            {(!group || groupOpen) && (
            <div
              draggable={renaming !== r.id}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                // Firefox refuses to start a drag without data.
                e.dataTransfer.setData("text/plain", r.id);
                setDragIds([r.id]);
              }}
              onDragOver={(e) => {
                if (!dragIds) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                const box = e.currentTarget.getBoundingClientRect();
                setDropAt(dropSlot(index, e.clientY < box.top + box.height / 2));
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIds && dropAt !== null) restack(dragIds, dropAt);
                endDrag();
              }}
              onDragEnd={endDrag}
              onMouseEnter={() => props.onHoverRegion(r.id)}
              onMouseLeave={() => props.onHoverRegion(null)}
              onClick={(e) => clickRow(e, [r.id], () => props.onSelectRegion(r.id))}
              className={cx(
                "group relative flex cursor-pointer items-center gap-2 py-1.5 pr-3",
                group ? "pl-7" : "pl-3",
                (r.id === selectedRegionId && !frameActive) || (!selectedRegionId && picked.has(r.id)) ? "bg-sky-500/15" : "hover:bg-accent",
                r.id === dragId && "opacity-40",
              )}
            >
              {dragIds && dropAt === index && group !== r.id && <span className="pointer-events-none absolute inset-x-1 top-0 h-0.5 -translate-y-1/2 rounded bg-sky-500" />}
              {dragIds && dropAt === index + 1 && (index === ordered.length - 1 || (!!group && groupList[groupList.length - 1]?.id === r.id)) && (
                <span className="pointer-events-none absolute inset-x-1 bottom-0 h-0.5 translate-y-1/2 rounded bg-sky-500" />
              )}
              <GripVertical className="-ml-2 h-3.5 w-3.5 shrink-0 cursor-grab text-muted-foreground/50 active:cursor-grabbing" />
              {r.config.parent && (
                <CtTooltip label={`Option con của “${parentLabel(regions, props.assets, r)}”`}>
                  <CornerDownRight className="h-3 w-3 shrink-0 text-orange-500" />
                </CtTooltip>
              )}
              <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              {renaming === r.id ? (
                <input
                  autoFocus
                  defaultValue={r.name}
                  className="h-6 min-w-0 flex-1 rounded border border-input bg-background px-1.5 text-sm outline-none focus:ring-2 focus:ring-sky-500/60"
                  onClick={(e) => e.stopPropagation()}
                  onFocus={(e) => e.target.select()}
                  onBlur={(e) => rename(r.id, e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") setRenaming(null);
                  }}
                />
              ) : (
                <span className="flex-1 truncate" title={r.name} onDoubleClick={(e) => { e.stopPropagation(); setRenaming(r.id); }}>
                  {layerLabel(r.name)}
                  {outsideSafe(props.print ?? null, r, ink.get(r.id)) && (
                    <span title="Ngoài safe zone — có thể bị cắt khi in">
                      <AlertTriangle className="ml-1 inline h-3 w-3 text-amber-500" />
                    </span>
                  )}
                  {r.config.fill && <span className="ml-1 text-[10px] text-muted-foreground">{r.config.fill.mode === "tile" ? "hoa văn" : "phủ"}</span>}
                </span>
              )}
              {renaming !== r.id && (
                <span className="hidden gap-0.5 group-hover:flex">
                  <LayerButton label="Xoá layer" shortcut={["Del"]} danger onClick={() => remove(r.id)}>
                    <Trash2 className="h-3 w-3" />
                  </LayerButton>
                </span>
              )}
            </div>
            )}
            {hasFrame && (
              // The child frame: its own row under the zone — select it to move / turn it, delete it without the zone.
              <div
                onClick={() => props.onSelectFrame(r.id)}
                className={cx("group flex cursor-pointer items-center gap-2 py-1 pl-9 pr-3 text-xs", frameActive ? "bg-purple-500/15" : "hover:bg-accent")}
              >
                <Frame className="h-3.5 w-3.5 shrink-0 text-purple-500" />
                <span className="flex-1 truncate text-muted-foreground">
                  Khung ảnh{r.config.photo.frame.auto ? " · tự khớp" : ""}
                </span>
                <span className="hidden gap-0.5 group-hover:flex">
                  <LayerButton label="Xoá khung ảnh (giữ vùng)" shortcut={["Del"]} danger onClick={() => props.onRemoveFrame(r.id)}>
                    <Trash2 className="h-3 w-3" />
                  </LayerButton>
                </span>
              </div>
            )}
            </Fragment>
          );
  };

  /**
   * Teeinblue's two layer groups (asked 2026-11-07: "tổ chức được như dropdown print only preview only như
   * teeinblue"): "Preview (preview only)" = what only the customer sees (the phôi trơn + preview-only layers),
   * "Print (Order only)" = what only the factory gets (the khuôn in + print-only layers), then the design's own
   * layers, used for both. A layer dropped on a group's title moves into it.
   */
  const inPreview = (r: CtRegion) => !!r.config.previewOnly && !r.config.materialFrame;
  const inPrint = (r: CtRegion) => !!r.config.printOnly || !!r.config.materialFrame;
  const moveTo = (id: string, where: LayerGroupKey) =>
    design.commit((st) =>
      updateRegion(st, id, (x) => (x.config.materialFrame ? x : { ...x, config: { ...x.config, previewOnly: where === "preview" || undefined, printOnly: where === "print" || undefined } })),
    );
  const [closedGroups, setClosedGroups] = useState<Set<LayerGroupKey>>(new Set());
  const [overGroup, setOverGroup] = useState<LayerGroupKey | null>(null);
  const cfgNow = design.state.config;
  const khuonLayer = ordered.find((r) => r.config.materialFrame);
  const khuonName = props.print ? `${props.print.name}${props.print.kind === "cut" ? " · cắt theo viền hình" : ""}` : cfgNow.material.id !== "none" && cfgNow.material.shape === "contour" ? "cắt theo viền hình (alpha)" : null;
  const groupHead = (key: LayerGroupKey, title: string, count: number, hint: string, tone: string) => (
    <div
      onClick={() =>
        setClosedGroups((cur) => {
          const next = new Set(cur);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        })
      }
      onDragOver={(e) => {
        if (!dragId) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOverGroup(key);
      }}
      onDragLeave={() => setOverGroup(null)}
      onDrop={(e) => {
        e.preventDefault();
        if (dragIds) for (const id of dragIds) moveTo(id, key);
        setOverGroup(null);
        endDrag();
      }}
      title={`${hint} — kéo 1 layer thả vào đây để chuyển nó vào nhóm này`}
      className={cx("flex cursor-pointer select-none items-center gap-1.5 border-y bg-muted/60 px-2 py-1.5 text-xs font-semibold", overGroup === key && "ring-2 ring-inset ring-sky-500")}
    >
      {closedGroups.has(key) ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
      <span className={cx("h-2 w-2 shrink-0 rounded-full", tone)} />
      <span className="flex-1 truncate">{title}</span>
      <span className="text-[10px] font-normal text-muted-foreground">{count}</span>
    </div>
  );
  /** A fixed row of a group (the phôi, the khuôn): what every artwork must have; "thiếu" when it does not. */
  const fixedRow = (pic: string | null, label: string, value: string | null, missing: string, onClick?: () => void) => (
    <div onClick={onClick} className={cx("flex items-center gap-2 py-1.5 pl-6 pr-3 text-xs", onClick ? "cursor-pointer hover:bg-accent" : "")} title={value ? undefined : missing}>
      <span className="h-5 w-5 shrink-0 overflow-hidden rounded border" style={CHECKER_STYLE}>
        {pic && <img src={pic} alt="" className="h-full w-full object-contain" />}
      </span>
      <span className="min-w-0 flex-1 truncate">
        {label} · {value ? <span className="text-muted-foreground">{value}</span> : <span className="font-medium text-amber-600">thiếu</span>}
      </span>
      {!value && <AlertTriangle className="h-3 w-3 shrink-0 text-amber-500" />}
    </div>
  );
  const previewList = ordered.filter(inPreview);
  const printList = ordered.filter(inPrint);
  const bothList = ordered.filter((r) => !inPreview(r) && !inPrint(r));

  return (
    <div className="flex h-full flex-col text-sm">
      <div className="flex items-center justify-between border-b px-3 py-2">
        <span className="font-semibold" title="⌘ / Ctrl-click: chọn thêm layer · Shift-click: chọn liền một dải · Shift-click trên canvas: thêm / bớt">
          Layers
        </span>
        <CtTooltip label="Tách 1 nhân vật / phần thành bộ clipart mới (chọn mọi layer, rồi bấm nhân vật ở cột dưới)" side="left">
          <button className="ml-auto mr-1 rounded p-1 hover:bg-accent" onClick={() => props.onPickMany(regions.map((r) => r.id))} disabled={regions.length < 2}>
            <Scissors className="h-4 w-4" />
          </button>
        </CtTooltip>
        <CtTooltip label={props.showOverlay ? "Ẩn khung vùng" : "Hiện khung vùng"} side="left">
          <button className="rounded p-1 hover:bg-accent" onClick={props.onToggleOverlay}>
            {props.showOverlay ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
          </button>
        </CtTooltip>
      </div>
      <div className="max-h-[40%] overflow-y-auto border-b">
        {ordered.length === 0 && (
          <p className="px-3 py-4 text-xs text-muted-foreground">Chưa có layer.</p>
        )}
        {groupHead("preview", "Preview (preview only)", previewList.length + 1, "Chỉ hiện ở Xem trước / mockup — không bao giờ vào file in", "bg-sky-500")}
        {!closedGroups.has("preview") && (
          <>
            {props.base !== undefined
              ? fixedRow(
                  props.base?.phoiUrl ?? null,
                  "Phôi trơn",
                  props.base?.phoiUrl ? `từ base ${props.base.name}` : null,
                  props.base ? `Base ${props.base.name} chưa có phôi / nền xem trước — bấm để mở base và thêm` : "Chưa chọn base — chọn ở ô “Xem trên base” phía trên",
                  props.base ? () => window.open(`/base-products/${props.base?.id}`, "_blank") : undefined,
                )
              : fixedRow(cfgNow.scene.url, "Phôi trơn (blank)", cfgNow.scene.url ? "nền sản phẩm khi xem trước" : null, "Chưa có phôi trơn — bấm để thêm / đặt thiết kế lên phôi", props.onOpenScene)}
            {props.phoiAi &&
              fixedRow(
                null,
                "Phôi AI theo version",
                props.phoiAi.done ? `${props.phoiAi.done}/${props.phoiAi.total} version · preview cho khách` : null,
                `Chưa có — bấm để AI vẽ phôi thật cho ${props.phoiAi.total} version (preview đang dùng tấm acrylic tạm)`,
                props.phoiAi.onOpen,
              )}
            {previewList.map((r) => renderRow(r, ordered.indexOf(r), true))}
          </>
        )}
        {groupHead("print", "Print (Order only)", printList.length + (khuonLayer ? 0 : 1), "Chỉ có trong file in gửi xưởng — không hiện trên preview", "bg-orange-500")}
        {!closedGroups.has("print") && (
          <>
            {!khuonLayer &&
              (props.base !== undefined
                ? fixedRow(
                    null,
                    "Khuôn in",
                    props.base?.khuon ? `${props.base.khuon} · từ base` : null,
                    props.base ? `Base ${props.base.name} chưa có khuôn / luật cắt — bấm để mở base` : "Chưa chọn base — chọn ở ô “Xem trên base” phía trên",
                    props.base ? () => window.open(`/base-products/${props.base?.id}`, "_blank") : undefined,
                  )
                : fixedRow(null, "Khuôn in", khuonName, "Chưa có khuôn in — file in không có đường cắt / silhouette chuẩn"))}
            {printList.map((r) => renderRow(r, ordered.indexOf(r), true))}
          </>
        )}
        {groupHead("both", "Thiết kế (preview + file in)", bothList.length, "Layer dùng cho cả preview lẫn file in", "bg-emerald-500")}
        {!closedGroups.has("both") && bothList.map((r) => renderRow(r, ordered.indexOf(r), false))}
        {props.mainLayer && (
          // The version's own picture: always the bottom row (layers marked "dưới main" are drawn behind it).
          <div
            onClick={props.onSelectMain}
            className={cx("flex cursor-pointer items-center gap-2 border-t px-3 py-1.5 text-xs", props.mainSelected && !region ? "bg-emerald-500/15" : "hover:bg-accent")}
          >
            <span className="h-5 w-5 shrink-0 overflow-hidden rounded border" style={CHECKER_STYLE}>
              <img src={props.mainLayer.asset.url} alt="" className="h-full w-full object-contain" />
            </span>
            <span className="flex-1 truncate">
              Nền · <span className="text-muted-foreground">{props.mainLayer.asset.name || "version"}</span>
            </span>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto">
        {region ? (
          <RegionProps {...props} region={normalizeRegion(region)} ink={ink} />
        ) : props.mainSelected && props.mainLayer ? (
          <MainFrameProps layer={props.mainLayer} onChange={props.onMainFrame} />
        ) : (
          <>
            {props.selectedSet && props.selectedSet.length > 0 && <MultiProps {...props} ids={props.selectedSet} />}
            <ArtworkOptions {...props} />
          </>
        )}
      </div>
    </div>
  );
}

type CtTextCfg = CtRegion["config"]["text"];

/**
 * A text layer's font: the tool's Google fonts + the team's font library (Thư viện → Font chữ). A library font is
 * kept with its file's URL (CtTextConfig.fontUrl), so it draws everywhere without the library; an imported set's own
 * font file stays listed while the layer uses it.
 */
function FontSelect({ family, fontUrl, mixed, onChange }: { family: string; fontUrl?: string; mixed?: boolean; onChange: (family: string, fontUrl: string | undefined) => void }) {
  const library = useLibraryFonts();
  const LIB = "lib:";
  const inLibrary = fontUrl ? library.find((f) => f.url === fontUrl) : undefined;
  const value = mixed ? "" : inLibrary ? `${LIB}${inLibrary.id}` : family;
  const options = [
    ...(fontUrl && !inLibrary ? [{ value: family, label: `${family} (font của bộ)`, fontFamily: family }] : []),
    ...CT_FONTS.map((f) => ({ value: f.family, label: f.label, fontFamily: f.family })),
    ...library.map((f) => ({ value: `${LIB}${f.id}`, label: `${f.name} · thư viện`, fontFamily: f.family })),
  ];
  return (
    <CtSelect<string>
      value={value}
      placeholder={mixed ? "(khác nhau)" : "Chọn font"}
      options={options}
      onChange={(v) => {
        if (v.startsWith(LIB)) {
          const f = library.find((x) => `${LIB}${x.id}` === v);
          if (f) onChange(f.family, f.url);
          return;
        }
        // The set's own file keeps its URL; a Google font has none.
        onChange(v, fontUrl && !inLibrary && v === family ? fontUrl : undefined);
      }}
    />
  );
}

/**
 * Several layers picked (⌘ / Shift-click): where they are as one box, one look for every text among them (font,
 * size, curve, colours…), save them as a bộ clipart, remove them. A field whose texts differ says so.
 */
function MultiProps(props: InspectorProps & { ids: string[] }) {
  const { design, ids } = props;
  const list = design.state.regions.filter((r) => ids.includes(r.id)).map(normalizeRegion);
  const texts = list.filter((r) => r.kind === "text");
  const textIds = new Set(texts.map((r) => r.id));
  const t0 = texts[0]?.config.text;
  const same = <K extends keyof CtTextCfg>(k: K): boolean => texts.every((r) => JSON.stringify(r.config.text[k]) === JSON.stringify(t0?.[k]));
  const mapTexts = (fn: (r: CtRegion) => CtRegion) => (st: { regions: CtRegion[] }) => st.regions.map((r) => (textIds.has(r.id) ? fn(normalizeRegion(r)) : r));
  const setText = (patch: Partial<CtTextCfg>) => design.commit((st) => ({ ...st, regions: mapTexts((r) => ({ ...r, config: { ...r.config, text: { ...r.config.text, ...patch } } }))(st) }));
  const setFontSize = (fontSize: number) =>
    design.commit((st) => ({
      ...st,
      regions: mapTexts((r) => {
        const cur = textBand(r.shape);
        const shape = fontSize > cur.h ? bandShape({ ...cur, h: Math.ceil(fontSize * 1.15) }) : r.shape;
        return { ...r, shape, config: { ...r.config, text: { ...r.config.text, fontSize } } };
      })(st),
    }));
  const box = charSetBounds(list);
  /** The picked layers moved / scaled as one box (aspect kept: clipart of one canvas stay registered). */
  const placeBox = (to: { x: number; y: number; w: number; h: number }) => {
    if (!box) return;
    const moved = new Map(placeCharSet(list, box, to).map((r) => [r.id, r]));
    design.commit((st) => ({ ...st, regions: st.regions.map((r) => moved.get(r.id) ?? r) }));
  };
  const round = (v: number) => Math.round(v);
  const removeAll = () => {
    const gone = new Set(ids.flatMap((id) => [...zoneSubtree(design.state.regions, id)]));
    design.commit((st) => ({ ...st, regions: st.regions.filter((r) => !gone.has(r.id)), items: st.items.filter((i) => !gone.has(i.region_id)) }));
    props.onSelectRegion(null);
  };
  const images = list.filter((r) => r.kind === "image").length;
  // The bộ the picked layers belong to (all of them in one): its characters, each one click away — the way to take
  // one character with every option of his pose out of a big bộ (asked 2026-11-04).
  const setId = list[0]?.config.charSet?.projectId;
  const inOneSet = !!setId && list.every((r) => r.config.charSet?.projectId === setId);
  // Not one bộ's (the product's own layers, or several bộ): every layer of the version, grouped the same way.
  const groups = layerGroups(inOneSet ? design.state.regions.filter((r) => r.config?.charSet?.projectId === setId) : design.state.regions);
  const pickedKey = [...ids].sort().join(",");
  return (
    <div className="space-y-4 border-b p-3">
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold">{list.length} layer đã chọn</span>
        <span className="text-[11px] text-muted-foreground">
          {[images && `${images} ảnh`, texts.length && `${texts.length} chữ`, list.length - images - texts.length && `${list.length - images - texts.length} ảnh khách`].filter(Boolean).join(" · ")}
        </span>
      </div>
      {groups.length > 1 && (
        <div className="space-y-1.5 rounded-md bg-muted/50 p-2">
          <div className="text-[11px] font-medium">Chọn riêng 1 nhân vật / phần trong bộ (mọi lựa chọn của nó) để lưu thành bộ mới:</div>
          <div className="flex flex-wrap gap-1">
            {groups.map((g) => {
              const on = [...g.ids].sort().join(",") === pickedKey;
              return (
                <button
                  key={g.key}
                  onClick={(e) => (e.metaKey || e.ctrlKey ? props.onToggleMany(g.ids) : props.onPickMany(g.ids))}
                  title={`${g.label} — ${g.ids.length} layer · ⌘-click để chọn thêm nhiều phần`}
                  className={cx("max-w-full truncate rounded-full border px-2 py-0.5 text-[11px]", on ? "border-sky-500 bg-sky-500 font-medium text-white" : "bg-background hover:bg-accent")}
                >
                  {g.label} <span className={on ? "opacity-80" : "text-muted-foreground"}>({g.ids.length})</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {props.onExtractSet && (
        <CtButton size="sm" variant="primary" className="w-full justify-center" onClick={() => props.onExtractSet?.(ids)} title="Các layer đang chọn (đúng vị trí, mọi lựa chọn của chúng) thành 1 bộ clipart trong Thư viện — kéo vào sản phẩm khác như mọi bộ">
          <Users className="h-3.5 w-3.5" /> Lưu {list.length} layer thành bộ clipart mới
        </CtButton>
      )}
      {box && (
        <div className="grid grid-cols-4 gap-1.5">
          <CtField label="X">
            <CtNumber value={round(box.x)} onChange={(x) => placeBox({ ...box, x })} />
          </CtField>
          <CtField label="Y">
            <CtNumber value={round(box.y)} onChange={(y) => placeBox({ ...box, y })} />
          </CtField>
          <CtField label="W">
            <CtNumber value={round(box.w)} min={4} onChange={(w) => w > 0 && placeBox({ ...box, w, h: (box.h * w) / Math.max(1, box.w) })} />
          </CtField>
          <CtField label="H">
            <CtNumber value={round(box.h)} min={4} onChange={(h) => h > 0 && placeBox({ ...box, h, w: (box.w * h) / Math.max(1, box.h) })} />
          </CtField>
        </div>
      )}

      {t0 && (
        <div className="space-y-3 border-t pt-3">
          <div className="text-xs font-semibold">Chữ — áp cho cả {texts.length} layer chữ</div>
          <CtField label="Font">
            <FontSelect family={t0.fontFamily} fontUrl={t0.fontUrl} mixed={!same("fontFamily") || !same("fontUrl")} onChange={(fontFamily, fontUrl) => setText({ fontFamily, fontUrl })} />
          </CtField>
          <div className="grid grid-cols-2 gap-2">
            <CtField label={`Cỡ chữ (px)${same("fontSize") ? "" : " · khác nhau"}`}>
              <CtNumber value={Math.round(t0.fontSize)} min={4} onChange={(v) => setFontSize(Math.max(4, v))} />
            </CtField>
            <CtField label={`Độ đậm${same("fontWeight") ? "" : " · khác"}`}>
              <CtNumber value={t0.fontWeight} step={100} min={100} max={900} onChange={(v) => setText({ fontWeight: v })} />
            </CtField>
            <CtField label={`Giãn chữ %${same("letterSpacing") ? "" : " · khác"}`}>
              <CtNumber value={t0.letterSpacing} onChange={(v) => setText({ letterSpacing: v })} />
            </CtField>
            <CtField label={`Dày viền${same("strokeWidth") ? "" : " · khác"}`}>
              <CtNumber value={t0.strokeWidth} min={0} onChange={(v) => setText({ strokeWidth: Math.max(0, v) })} />
            </CtField>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <CtField label={`Màu${same("color") ? "" : " · khác"}`}>
              <input type="color" className="h-8 w-full rounded border border-input bg-transparent" value={t0.color} onChange={(e) => setText({ color: e.target.value })} />
            </CtField>
            <CtField label={`Viền${same("strokeColor") ? "" : " · khác"}`}>
              <input type="color" className="h-8 w-full rounded border border-input bg-transparent" value={t0.strokeColor} onChange={(e) => setText({ strokeColor: e.target.value })} />
            </CtField>
          </div>
          <CtField label={`Uốn cong: ${same("curve") ? t0.curve : `${t0.curve} (khác nhau)`}`}>
            <input
              type="range"
              min={-100}
              max={100}
              className="w-full accent-sky-500"
              value={t0.curve}
              onChange={(e) => {
                const curve = Number(e.target.value);
                // Bent by hand: a brim's fixed circle (arcRadius, arcTilt) gives way to the slider, as on one layer.
                design.live((st) => ({ ...st, regions: mapTexts((r) => ({ ...r, config: { ...r.config, text: { ...r.config.text, curve, arcRadius: undefined, arcTilt: undefined } } }))(st) }));
              }}
              onPointerUp={() => design.checkpoint()}
            />
          </CtField>
          <div className="grid grid-cols-2 gap-2">
            <CtField label="Căn lề">
              <CtSelect<CtTextAlign>
                value={same("align") ? t0.align : ("" as CtTextAlign)}
                placeholder="(khác nhau)"
                onChange={(align) => setText({ align })}
                options={[{ value: "left", label: "Trái" }, { value: "center", label: "Giữa" }, { value: "right", label: "Phải" }]}
              />
            </CtField>
            <div className="flex items-end pb-1.5">
              <CtCheckbox checked={t0.uppercase} onChange={(v) => setText({ uppercase: v })} label="IN HOA" />
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5 border-t pt-3">
        <CtButton size="sm" variant="ghost" className="text-destructive" onClick={removeAll}>
          <Trash2 className="h-3.5 w-3.5" /> Xoá {list.length} layer
        </CtButton>
      </div>
    </div>
  );
}

/** The version's picture frame on the artboard: position, size, turn; fit / fill the artboard. */
function MainFrameProps({ layer, onChange }: { layer: NonNullable<InspectorProps["mainLayer"]>; onChange: (f: CtMainFrame) => void }) {
  const f = layer.frame;
  const { w: bw, h: bh } = layer.board;
  const aspect = layer.asset.width / Math.max(1, layer.asset.height);
  const [lock, setLock] = useState(true);
  const set = (patch: Partial<CtMainFrame>) => onChange({ ...f, ...patch });
  const round = (v: number) => Math.round(v * 10) / 10;
  const fit = (cover: boolean) => {
    const s = cover ? Math.max(bw / layer.asset.width, bh / layer.asset.height) : Math.min(bw / layer.asset.width, bh / layer.asset.height);
    const w = layer.asset.width * s;
    const h = layer.asset.height * s;
    onChange({ x: (bw - w) / 2, y: (bh - h) / 2, w, h, rotation: 0 });
  };
  return (
    <div className="space-y-3 p-3">
      <div>
        <div className="text-xs font-semibold">Ảnh nền của version</div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <CtField label="X">
          <CtNumber value={round(f.x)} onChange={(x) => set({ x })} />
        </CtField>
        <CtField label="Y">
          <CtNumber value={round(f.y)} onChange={(y) => set({ y })} />
        </CtField>
        <CtField label="Rộng">
          <CtNumber value={round(f.w)} min={4} onChange={(w) => set(lock ? { w, h: w / aspect } : { w })} />
        </CtField>
        <CtField label="Cao">
          <CtNumber value={round(f.h)} min={4} onChange={(h) => set(lock ? { h, w: h * aspect } : { h })} />
        </CtField>
        <CtField label="Xoay °">
          <CtNumber value={round(f.rotation)} onChange={(rotation) => set({ rotation })} />
        </CtField>
        <CtField label="Tỉ lệ">
          <CtNumber value={Math.round((f.w / Math.max(1, layer.asset.width)) * 1000) / 10} onChange={(pct) => set({ w: (layer.asset.width * pct) / 100, h: (layer.asset.height * pct) / 100 })} />
        </CtField>
      </div>
      <CtCheckbox checked={lock} onChange={setLock} label="Giữ tỉ lệ ảnh" />
      <div className="flex flex-wrap gap-1.5">
        <CtButton size="sm" onClick={() => fit(false)}>
          Vừa khung
        </CtButton>
        <CtButton size="sm" onClick={() => fit(true)}>
          Phủ kín khung
        </CtButton>
        <CtButton size="sm" onClick={() => set({ x: (bw - f.w) / 2, y: (bh - f.h) / 2 })}>
          Canh giữa
        </CtButton>
        <CtButton size="sm" variant="ghost" onClick={() => onChange({ x: 0, y: 0, w: bw, h: bh, rotation: 0 })}>
          Reset
        </CtButton>
      </div>
    </div>
  );
}

function LayerButton({
  label,
  shortcut,
  danger,
  onClick,
  children,
}: {
  label: string;
  shortcut?: string[];
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <CtTooltip label={label} shortcut={shortcut} side="left">
      <button
        className={cx("rounded p-0.5 hover:bg-background", danger && "text-destructive")}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
      >
        {children}
      </button>
    </CtTooltip>
  );
}

function RegionProps(props: InspectorProps & { region: CtRegion; ink: CtLayerInk }) {
  const { design, region } = props;
  const b = shapeBounds(region.shape);
  const set = (fn: (r: CtRegion) => CtRegion) => design.commit((s) => updateRegion(s, region.id, (r) => fn(normalizeRegion(r))));
  const setBounds = (patch: Partial<typeof b>) => set((r) => ({ ...r, shape: fitZoneToBounds(r.shape, r.kind, { ...b, ...patch }) }));
  /** A text zone's band: its turn (the canvas handle) and its height (the letters are never taller than it). */
  const band = region.kind === "text" ? textBand(region.shape) : null;
  const setRotation = (rotation: number) => set((r) => ({ ...r, shape: bandShape({ ...textBand(r.shape), rotation }) }));
  /** A bigger size than the band holds grows the band (around its centre), so the number always shows on the canvas. */
  const setFontSize = (fontSize: number) =>
    set((r) => {
      const cur = textBand(r.shape);
      const shape = fontSize > cur.h ? bandShape({ ...cur, h: Math.ceil(fontSize * 1.15) }) : r.shape;
      return { ...r, shape, config: { ...r.config, text: { ...r.config.text, fontSize } } };
    });
  const cfg = region.config;
  const setText = (patch: Partial<typeof cfg.text>) => {
    set((r) => ({ ...r, config: { ...r.config, text: { ...r.config.text, ...patch } } }));
    // A sample still showing the old default text follows the new one (e.g. "SOPHIA" → "25/12/2026" on a date zone).
    const sample = props.selection[region.id];
    const isDate = (patch.format ?? cfg.text.format) === "date";
    if (patch.defaultText !== undefined && sample?.kind === "text" && (sample.text === cfg.text.defaultText || !sample.text || (isDate && !isValidDate(sample.text)))) {
      props.onSampleText(region.id, patch.defaultText);
    }
  };

  return (
    <div className="space-y-4 p-3">
      <CtField label="Tên layer">
        <CtInput value={region.name} onChange={(e) => set((r) => ({ ...r, name: e.target.value }))} />
      </CtField>

      <div className="grid grid-cols-4 gap-1.5">
        {(["x", "y", "w", "h"] as const).map((k) => (
          <CtField key={k} label={k.toUpperCase()}>
            <CtNumber value={Math.round(b[k])} onChange={(v) => setBounds({ [k]: v })} />
          </CtField>
        ))}
      </div>
      {band && (
        <div className="grid grid-cols-2 gap-1.5">
          <CtField label="Cỡ chữ (px)">
            <CtNumber value={cfg.text.fontSize} min={4} onChange={(v) => setFontSize(Math.max(4, v))} />
          </CtField>
          <CtField label="Xoay °">
            <CtNumber value={Math.round(band.rotation * 10) / 10} step={1} onChange={(v) => setRotation(v)} />
          </CtField>
          <p className="col-span-2 text-[11px] text-muted-foreground">Chữ dài hơn khung tự thu nhỏ cho vừa — muốn chữ to hơn thì kéo khung rộng ra. Xoay: kéo nút tròn trên khung (Shift: từng 15°).</p>
        </div>
      )}
      {!cfg.materialFrame && (
        <CtField label="Nhóm">
          <CtSelect<"both" | "preview" | "print">
            value={cfg.printOnly ? "print" : cfg.previewOnly ? "preview" : "both"}
            onChange={(v) => set((r) => ({ ...r, config: { ...r.config, printOnly: v === "print" || undefined, previewOnly: v === "preview" || undefined } }))}
            options={[
              { value: "both", label: "Thiết kế (preview + file in)" },
              { value: "preview", label: "Preview (preview only)" },
              { value: "print", label: "Print (Order only)" },
            ]}
          />
        </CtField>
      )}
      {props.sheetOverflow && !cfg.materialFrame && !cfg.fill && (
        <label
          className="flex items-start gap-2 text-[11px]"
          title={
            props.sheetOverflow === "hood"
              ? "Luật chăn có nón: phần layer nhô lên trên mép trên ô thân được in xuống 2 mảnh nón."
              : "Tờ khuôn nhiều mảnh: phần layer nhô lên trên mép trên tờ hiện lại từ mép dưới tờ lên, đúng vị trí ngang của nó — rơi vào mảnh nào (nón, túi…) thì in ở mảnh đó."
          }
        >
          <input type="checkbox" className="mt-0.5 accent-sky-500" checked={!cfg.noHood} onChange={(e) => set((r) => ({ ...r, config: { ...r.config, noHood: e.target.checked ? undefined : true } }))} />
          {props.sheetOverflow === "hood" ? "Phần tràn lên trên mép khuôn → in xuống 2 mảnh nón" : "Phần tràn lên trên mép khuôn → hiện ở dưới tờ, cùng vị trí"}
        </label>
      )}
      {outsideSafe(props.print ?? null, region, props.ink.get(region.id)) && (
        <p className="flex items-start gap-1.5 rounded bg-amber-500/10 p-2 text-[11px] text-amber-700 dark:text-amber-400">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Ngoài vùng in an toàn — có thể bị cắt khi in.
        </p>
      )}
      {region.kind === "photo" && region.config.photo.frame.enabled && (
        <ZoneTiltField
          region={region}
          onChange={(tilt) =>
            set((r) => {
              const f = r.config.photo.frame;
              // An auto frame follows the tilt by itself; a frame placed by hand is turned to it, where it is.
              const frame = f.auto ? { ...f, tilt } : { ...f, tilt, rotation: tilt ?? orientedBox(r.shape).rotation };
              return { ...r, config: { ...r.config, photo: { ...r.config.photo, frame } } };
            })
          }
        />
      )}
      {region.shape.type === "rect" && region.kind === "photo" && (
        <CtField label="Bo góc (px)">
          <CtNumber
            value={region.shape.radius}
            min={0}
            onChange={(v) => set((r) => (r.shape.type === "rect" ? { ...r, shape: { ...r.shape, radius: Math.max(0, v) } } : r))}
          />
        </CtField>
      )}

      {region.kind === "text" && (
        <div className="space-y-3 border-t pt-3">
          <CtField label="Chữ này">
            <CtSelect<CtTextMode>
              value={textMode(region)}
              onChange={(mode) => setText({ mode })}
              options={[
                { value: "input", label: "Khách nhập" },
                { value: "fixed", label: "Cố định" },
                { value: "list", label: "Khách chọn trong danh sách" },
                // Older designs only.
                ...(textMode(region) === "options" ? [{ value: "options" as const, label: "Khách chọn option" }] : []),
              ]}
            />
          </CtField>
          {textMode(region) !== "fixed" && (
            <CtField label="Nhãn cho khách">
              <CtInput value={cfg.text.label} onChange={(e) => setText({ label: e.target.value })} />
            </CtField>
          )}
          {textMode(region) === "fixed" && (
            <CtField label="Chữ (cố định)">
              <CtInput value={cfg.text.defaultText} onChange={(e) => setText({ defaultText: e.target.value })} />
            </CtField>
          )}
          {textMode(region) === "list" && (
            <CtField label="Danh sách chữ (mỗi dòng 1 lựa chọn)">
              <CtTextarea
                rows={3}
                value={cfg.text.choices.join("\n")}
                placeholder={"New Driver\nBaby on Board"}
                onChange={(e) => setText({ choices: e.target.value.split("\n").map((l) => l.trimStart()).filter((l, i, all) => l !== "" || i === all.length - 1) })}
                onBlur={(e) => setText({ choices: e.target.value.split("\n").map((l) => l.trim()).filter(Boolean) })}
              />
            </CtField>
          )}
          {textMode(region) === "input" && (
            <>
              <CtField label="Kiểu nhập">
                <CtSelect<CtTextFormat>
                  value={cfg.text.format ?? "text"}
                  onChange={(format) =>
                    setText(format === "date" ? { format, maxChars: 10, placeholder: "dd/mm/yyyy", defaultText: /^\d{2}\/\d{2}\/\d{4}$/.test(cfg.text.defaultText) ? cfg.text.defaultText : "25/12/2026" } : { format })
                  }
                  options={[
                    { value: "text", label: "Chữ tự do" },
                    { value: "date", label: "Ngày (dd/mm/yyyy)" },
                  ]}
                />
              </CtField>
              <div className="grid grid-cols-2 gap-2">
                <CtField label="Chữ mặc định">
                  <CtInput value={cfg.text.defaultText} onChange={(e) => setText({ defaultText: e.target.value })} />
                </CtField>
                <CtField label="Tối đa ký tự">
                  <CtNumber value={cfg.text.maxChars} min={1} onChange={(v) => setText({ maxChars: Math.max(1, Math.round(v)) })} />
                </CtField>
              </div>
              <CtField label="Placeholder">
                <CtInput value={cfg.text.placeholder} onChange={(e) => setText({ placeholder: e.target.value })} />
              </CtField>
            </>
          )}
          <CtField label="Font">
            <FontSelect family={cfg.text.fontFamily} fontUrl={cfg.text.fontUrl} onChange={(fontFamily, fontUrl) => setText({ fontFamily, fontUrl })} />
          </CtField>
          <div className="grid grid-cols-2 gap-2">
            <CtField label="Độ đậm">
              <CtNumber value={cfg.text.fontWeight} step={100} min={100} max={900} onChange={(v) => setText({ fontWeight: v })} />
            </CtField>
            <CtField label="Giãn chữ %">
              <CtNumber value={cfg.text.letterSpacing} onChange={(v) => setText({ letterSpacing: v })} />
            </CtField>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <CtField label="Màu">
              <input type="color" className="h-8 w-full rounded border border-input bg-transparent" value={cfg.text.color} onChange={(e) => setText({ color: e.target.value })} />
            </CtField>
            <CtField label="Viền">
              <input type="color" className="h-8 w-full rounded border border-input bg-transparent" value={cfg.text.strokeColor} onChange={(e) => setText({ strokeColor: e.target.value })} />
            </CtField>
            <CtField label="Dày viền">
              <CtNumber value={cfg.text.strokeWidth} min={0} onChange={(v) => setText({ strokeWidth: Math.max(0, v) })} />
            </CtField>
          </div>
          <TextColorBy
            region={region}
            regions={design.state.regions}
            items={design.state.items}
            assets={props.assets}
            value={cfg.text.colorBy}
            onChange={(colorBy) => setText({ colorBy })}
          />
          <CtField label={`Uốn cong: ${cfg.text.curve}`}>
            <input
              type="range"
              min={-100}
              max={100}
              className="w-full accent-sky-500"
              value={cfg.text.curve}
              onChange={(e) =>
                design.live((s) =>
                  updateRegion(s, region.id, (r) => {
                    const n = normalizeRegion(r);
                    // Bent by hand: the brim's fixed circle (arcRadius, arcTilt) gives way to the slider.
                    return { ...n, config: { ...n.config, text: { ...n.config.text, curve: Number(e.target.value), arcRadius: undefined, arcTilt: undefined } } };
                  }),
                )
              }
              onPointerUp={() => design.checkpoint()}
            />
          </CtField>
          <div className="grid grid-cols-2 gap-2">
            <CtField label="Căn lề">
              <CtSelect<CtTextAlign>
                value={cfg.text.align}
                onChange={(align) => setText({ align })}
                options={[{ value: "left", label: "Trái" }, { value: "center", label: "Giữa" }, { value: "right", label: "Phải" }]}
              />
            </CtField>
            <div className="flex items-end pb-1.5">
              <CtCheckbox checked={cfg.text.uppercase} onChange={(v) => setText({ uppercase: v })} label="IN HOA" />
            </div>
          </div>
        </div>
      )}

      {region.kind === "photo" && <PhotoProps key={region.id} {...props} />}
      {region.kind === "image" && <ImageProps {...props} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Customer photo zone
// ---------------------------------------------------------------------------

function PhotoProps(props: InspectorProps & { region: CtRegion }) {
  const { design, region, selection, onPhotoSelection, onPhotoBusy } = props;
  const cfg = region.config;
  const set = (patch: Partial<typeof cfg.photo>) =>
    design.commit((s) => updateRegion(s, region.id, (r) => { const n = normalizeRegion(r); return { ...n, config: { ...n.config, photo: { ...n.config.photo, ...patch } } }; }));
  const cur = selection[region.id];
  const sel: CtPhotoSelection = cur?.kind === "photo" ? cur : { kind: "photo", url: null, transform: { ...IDENTITY_TRANSFORM } };
  /** The test photo's size: an auto frame takes its shape. */
  const photoSize = useImageSize(sel.url);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const setT = (patch: Partial<CtTransform>) => onPhotoSelection(region.id, { ...sel, transform: { ...sel.transform, ...patch } });
  const styles = cfg.photo.styles;
  const [caps, setCaps] = useState<CtPhotoCapabilities | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // What customers get (CtPhotoConfig.mode / styles) vs the tab open here. The tab last picked is saved as the
  // zone's `mode` and opens again next time; a zone never given a tab opens with none (pick one first).
  const configured = photoMode(cfg.photo);
  // No "Free" tab since 2026-11-04 (asked): only AI tạo ảnh and Face are offered; an older free zone opens with none.
  const [tab, setTab] = useState<CtPhotoMode | null>(cfg.photo.mode && cfg.photo.mode !== "free" ? cfg.photo.mode : null);
  const [dialog, setDialog] = useState<CtAiStyle | "new" | null>(null);
  /** The shared library grid is shown only on demand (asked 2026-11-05: ticking a stranger's style by mistake). */
  const [showLib, setShowLib] = useState(false);
  const ai = useAiStyles();
  /** `${sourceUrl}|${style}|${cutout}|${fadeCrop}|${version}` → rendered blob URL, so flipping styles doesn't re-bill the AI. */
  const renders = useRef(new Map<string, string>());
  const label = (ref: CtPhotoStyleRef) => styleLabel(ref, ai.names);
  /** Only Face zones fit their frame to each photo (the trimmed head). Every other zone keeps the frame the editor
   * set by hand — by default the zone itself (asked 2026-11-11: no "Tự khớp" for AI styles; a doll's centred
   * picture fills its zone 1:1, an auto frame grew it ~153 % past the khuôn). */
  const faceZone = styleFamily(cfg.photo.defaultStyle) === "face";
  /** The default frame of this zone: auto for Face, the zone's own box otherwise. */
  const defaultFrame = (fr: CtPhotoFrame): CtPhotoFrame =>
    faceZone ? { ...IDENTITY_PHOTO_FRAME, auto: true, tilt: fr.tilt, ...(fr.head ? { head: true } : {}) } : { ...IDENTITY_PHOTO_FRAME, tilt: fr.tilt };
  /** A new test photo: Face gets a fresh auto frame; elsewhere the frame stays where the editor put it (shown again if it was deleted). */
  const resetFrame = () => {
    const fr = cfg.photo.frame;
    if (faceZone ? !fr.enabled || !fr.auto : !fr.enabled) set({ frame: defaultFrame(fr) });
  };

  useEffect(() => {
    ctApi.photoCapabilities().then(setCaps).catch(() => setCaps(null));
  }, []);

  /** The zone's AI styles still in the library (the first = the default one when none is set). */
  const pickedAi: CtPhotoStyleRef[] = styles.filter((s) => isAiStyleRef(s) && ai.styles.some((x) => aiStyleRef(x.id) === s));
  const selectedAi = pickedAi.includes(cfg.photo.defaultStyle) ? cfg.photo.defaultStyle : pickedAi[0];
  /** Built-in "Watercolor + Ink" first, then any built-in, then the first in the library. */
  const defaultAi = (): CtPhotoStyleRef | null => {
    const pick =
      ai.styles.find((s) => !s.user_id && /watercolor/i.test(s.name)) ?? ai.styles.find((s) => !s.user_id) ?? ai.styles[0];
    return pick ? aiStyleRef(pick.id) : null;
  };

  // The AI tab always has at least one style: the default one as soon as the tab is picked.
  useEffect(() => {
    if (tab !== "ai" || !ai.loaded || selectedAi) return;
    const ref = defaultAi();
    if (ref) set({ styles: [ref], defaultStyle: ref });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, ai.loaded, ai.styles, selectedAi]);

  /** The tabs are the mode: Free = no-AI filters, AI = one generative style, Face = face crop + colour filters. */
  const switchTab = (t: CtPhotoMode) => {
    setTab(t);
    if (t === configured) {
      // An older zone's family was only implied by its styles: save the pick.
      if (cfg.photo.mode !== t) set({ mode: t });
      return;
    }
    const same = styles.filter((s) => styleFamily(s) === t);
    if (t === "ai") {
      const ref = selectedAi ?? defaultAi();
      // No auto frame outside Face: a frame left fitting a head goes back to the zone's own box.
      const frame = cfg.photo.frame.auto ? { frame: { ...IDENTITY_PHOTO_FRAME, tilt: cfg.photo.frame.tilt } } : {};
      set(ref ? { mode: t, styles: pickedAi.length ? pickedAi : [ref], defaultStyle: ref, ...frame } : { mode: t, ...frame });
    } else {
      const list: CtPhotoStyleRef[] = t === "face" ? CT_FACE_STYLES.map((s) => s.id) : same.length ? same : ["original"];
      // A face is a trimmed head cut-out: "contain" keeps its ears / chin inside the frame, which fits itself to the head.
      set({ mode: t, styles: list, defaultStyle: list[0], ...(t === "face" ? { fit: "contain" as const, frame: { ...IDENTITY_PHOTO_FRAME, auto: true } } : {}) });
    }
  };

  /**
   * Free styles: any number, customer picks from a dropdown (catalog order).
   * AI styles: any number (≥ 1, library order), customer picks by demo picture.
   * The families don't mix (lib/design.ts normalizePhotoConfig enforces it too).
   */
  const toggleStyle = (ref: CtPhotoStyleRef, on: boolean) => {
    if (isAiStyleRef(ref)) {
      const next: CtPhotoStyleRef[] = ai.styles.map((x) => aiStyleRef(x.id)).filter((s) => (s === ref ? on : pickedAi.includes(s)));
      if (next.length === 0) return;
      set({ mode: "ai", styles: next, defaultStyle: next.includes(cfg.photo.defaultStyle) ? cfg.photo.defaultStyle : next[0] });
      return;
    }
    const family = styleFamily(ref);
    const catalog = family === "face" ? CT_FACE_STYLES : CT_FREE_STYLES;
    const next: CtPhotoStyleRef[] = catalog.map((s) => s.id).filter((s) => (s === ref ? on : styles.includes(s)));
    if (next.length === 0) return;
    set({ styles: next, defaultStyle: next.includes(cfg.photo.defaultStyle) ? cfg.photo.defaultStyle : next[0] });
  };

  const version = (ref: CtPhotoStyleRef) => (isAiStyleRef(ref) ? ai.styles.find((s) => aiStyleRef(s.id) === ref)?.updated_at ?? "" : "");

  /** Render the test photo in `style` exactly like the storefront would (same caching rules). */
  /** A zone style that writes the customer's name ([NAME] in its prompt / its tick). */
  const asksName = (ref: CtPhotoStyleRef) => {
    const st = isAiStyleRef(ref) ? ai.styles.find((x) => aiStyleRef(x.id) === ref) : undefined;
    return st ? aiStyleAsksName(st.params, st.prompt) : false;
  };
  /** The customer only types a name, drawn by the zone's AI style — no upload (CtPhotoConfig.input "name"). */
  const nameOnly = cfg.photo.input === "name";
  const zoneAsksName = nameOnly || styles.some(asksName);
  const nameCfg = photoNameConfig(cfg.photo);
  const setName = (patch: Partial<CtPhotoNameConfig>) => set({ name: { ...nameCfg, ...patch } });
  /** The name the test photo is drawn with (like a customer typing it on the product page). */
  const [testName, setTestName] = useState("");
  const [testNameUsed, setTestNameUsed] = useState("");
  /** Upload pressed with no test name: the field says so (asked 2026-11-11 — a name style is never tried without one). */
  const [nameMissing, setNameMissing] = useState(false);
  const typedName = testName.replace(/\s+/g, " ").trim().slice(0, nameCfg.maxChars);

  const getRender = async (sourceUrl: string, style: CtPhotoStyleRef): Promise<string> => {
    const name = asksName(style) ? typedName : "";
    const key = `${sourceUrl}|${style}|${cfg.photo.cutout}|${cfg.photo.fadeCrop}|${version(style)}|${name}`;
    const cached = renders.current.get(key);
    if (cached) return cached;
    const engine = styleEngine(style);
    let url: string;
    if (engine === "none" && !cfg.photo.cutout) url = sourceUrl;
    else if (engine === "local" && cfg.photo.cutout) {
      // Filter the cut-out "Real photo" instead of cutting out again.
      const base = await fetch(await getRender(sourceUrl, "original")).then((r) => r.blob());
      url = URL.createObjectURL(await processPhoto({ source: base, style, cutout: false, endpoint: ctApi.photoEndpoint(region.product_id) }));
    } else {
      const source = await fetch(sourceUrl).then((r) => r.blob());
      // Like the store: on a khuôn with 2+ safe areas in the zone each figure is centred on its own (lib/face-center).
      const centerOn = isAiStyleRef(style) ? faceTargets(props.print ?? design.state.config.print, shapeBounds(region.shape)) : null;
      url = URL.createObjectURL(await processPhoto({ source, style, cutout: cfg.photo.cutout, fadeCrop: cfg.photo.fadeCrop, centerOn, endpoint: ctApi.photoEndpoint(region.product_id), ...(name ? { fields: { name } } : {}) }));
    }
    if (asksName(style)) setTestNameUsed(name);
    renders.current.set(key, url);
    return url;
  };

  /** A name-only zone's test: the typed name drawn with `style`, like a customer pressing OK. */
  const renderName = async (style: CtPhotoStyleRef | undefined) => {
    if (!style || !isAiStyleRef(style)) return setError("Chọn 1 style AI trước.");
    if (!typedName) {
      setNameMissing(true);
      document.getElementById(`ct-test-name-${region.id}`)?.focus();
      return;
    }
    setError(null);
    const text = `Đang vẽ tên “${typedName}” bằng ${label(style)} (AI, ~30–60 giây)…`;
    setWorking(text);
    onPhotoBusy(region.id, text);
    try {
      const key = `name|${style}|${cfg.photo.cutout}|${version(style)}|${typedName}`;
      let url = renders.current.get(key);
      if (!url) {
        url = URL.createObjectURL(await processName({ style, cutout: cfg.photo.cutout, endpoint: ctApi.photoEndpoint(region.product_id), fields: { name: typedName } }));
        renders.current.set(key, url);
      }
      setTestNameUsed(typedName);
      onPhotoSelection(region.id, { kind: "photo", url, transform: { ...IDENTITY_TRANSFORM }, style, sourceUrl: null });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Vẽ tên thất bại");
    } finally {
      setWorking(null);
      onPhotoBusy(region.id, null);
    }
  };

  const renderTest = async (sourceUrl: string, style: CtPhotoStyleRef, base: CtPhotoSelection) => {
    setError(null);
    const text = needsServer(style, cfg.photo.cutout) ? `Đang xử lý ${label(style)}${isAiStyleRef(style) ? " (AI, ~30–60 giây)" : ""}…` : "Đang lọc…";
    setWorking(text);
    onPhotoBusy(region.id, text);
    try {
      const url = await getRender(sourceUrl, style);
      onPhotoSelection(region.id, { ...base, url, style, sourceUrl });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Xử lý ảnh thất bại");
    } finally {
      setWorking(null);
      onPhotoBusy(region.id, null);
    }
  };

  const warn = [
    caps && styles.some(isAiStyleRef) && !caps.aiStyles ? "Style AI chưa dùng được trên server này." : "",
    caps && cfg.photo.cutout && !caps.cutout ? "Tách nền chưa dùng được trên server này." : "",
    caps && tab === "face" && !caps.faceDetect ? "Tìm khuôn mặt chưa dùng được trên server này." : "",
    ai.error ?? "",
  ].filter(Boolean);

  return (
    <div className="space-y-3 border-t pt-3">
      <CtField label="Khách đưa vào">
        <CtSelect<"photo" | "name">
          value={nameOnly ? "name" : "photo"}
          onChange={(v) => {
            if (v === "name") {
              // A name is drawn by an AI style: the AI tab, the zone's lettering fits whole.
              setTab("ai");
              const ref = selectedAi ?? defaultAi();
              set({ input: "name", mode: "ai", fit: "contain", ...(ref ? { styles: pickedAi.length ? pickedAi : [ref], defaultStyle: ref } : {}) });
            } else set({ input: undefined });
          }}
          options={[
            { value: "photo", label: "Upload ảnh (ảnh khách → style)" },
            { value: "name", label: "Chỉ nhập tên (AI vẽ tên theo style)" },
          ]}
        />
      </CtField>
      {nameOnly && (
        <p className="rounded bg-sky-500/10 px-2 py-1 text-[11px] leading-snug text-sky-700 dark:text-sky-400">
          Khách gõ tên rồi bấm OK, AI vẽ tên bằng style của vùng này (prompt + ảnh tham chiếu) và đặt vào vùng. Không có nút upload ảnh. Prompt dùng [NAME] cho tên khách; ảnh tham chiếu là image 1, 2…
        </p>
      )}
      <CtField label="Nhãn cho khách">
        <CtInput value={cfg.photo.label} onChange={(e) => set({ label: e.target.value })} />
      </CtField>
      <CtField label="Fit ảnh">
        <CtSelect<"cover" | "contain">
          value={cfg.photo.fit}
          onChange={(fit) => set({ fit })}
          options={[{ value: "cover", label: "Cover — phủ kín vùng" }, { value: "contain", label: "Contain — thấy toàn ảnh" }]}
        />
      </CtField>
      <CtCheckbox checked={cfg.photo.required} onChange={(v) => set({ required: v })} label={nameOnly ? "Bắt buộc tạo tên (bấm OK) trước khi thêm vào giỏ" : "Bắt buộc upload trước khi thêm vào giỏ"} />
      {/* Several photos in this one zone (CtPhotoConfig.multi, 2026-12-01) — API POST products/:id/photo-multi, MCP set_photo_multi. */}
      {!nameOnly && styles.some(isAiStyleRef) && (
        <div className="space-y-1.5">
          <CtCheckbox checked={cfg.photo.multi === true} onChange={(v) => set({ multi: v ? true : undefined, maxPhotos: v ? cfg.photo.maxPhotos : undefined })} label="Cho khách tải nhiều ảnh (AI nhận tất cả, vẽ 1 bức)" />
          {cfg.photo.multi && (
            <CtField label={`Tối đa số ảnh (1–${CT_PHOTO_MULTI_MAX}, trống = ${CT_PHOTO_MULTI_MAX})`}>
              <CtInput type="number" min={1} max={CT_PHOTO_MULTI_MAX} value={cfg.photo.maxPhotos ?? ""} onChange={(e) => set({ maxPhotos: e.target.value ? Math.min(CT_PHOTO_MULTI_MAX, Math.max(1, Math.round(Number(e.target.value)))) : undefined })} />
            </CtField>
          )}
          {cfg.photo.multi && (
            <CtCheckbox checked={cfg.photo.exactPhotos === true} onChange={(v) => set({ exactPhotos: v ? true : undefined })} label="Bắt buộc tải đủ đúng số ảnh này (thiếu thì báo khách, không cho Add to cart)" />
          )}
          {cfg.photo.multi && <p className="text-[11px] leading-snug text-muted-foreground">Ảnh khách là image 1..N theo thứ tự tải, ảnh tham chiếu của style nằm sau. {cfg.photo.exactPhotos ? "Khách luôn gửi đủ số ảnh trên." : "Không tick: khách gửi ít hơn cũng được — prompt phải tự xử lý khi có 1 ảnh và khi có nhiều ảnh."}</p>}
        </div>
      )}
      {zoneAsksName && (
        <div className="space-y-2 rounded-md border p-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Ô nhập tên cho khách</div>
          <p className="text-[10px] leading-snug text-muted-foreground">
            {nameOnly ? "Ô khách gõ tên trên trang sản phẩm, cạnh nút OK." : "Style của vùng này dùng tên khách ([NAME] trong prompt / tick). Ô hiện trên trang sản phẩm, ngay trên nút upload ảnh."}
          </p>
          <CtField label="Nhãn ô tên">
            <CtInput value={nameCfg.label} placeholder="Name" onChange={(e) => setName({ label: e.target.value })} />
          </CtField>
          <CtField label="Chữ gợi ý trong ô">
            <CtInput value={nameCfg.placeholder} placeholder="Enter a name" onChange={(e) => setName({ placeholder: e.target.value })} />
          </CtField>
          <CtField label="Tối đa ký tự">
            <CtInput type="number" min={1} max={40} value={nameCfg.maxChars} onChange={(e) => setName({ maxChars: Number(e.target.value) || 1 })} />
          </CtField>
          {/* A name-only zone has one "required" tick (above): it asks for the drawn name. */}
          {!nameOnly && <CtCheckbox checked={nameCfg.required} onChange={(v) => setName({ required: v })} label="Bắt buộc nhập tên trước khi thêm vào giỏ" />}
        </div>
      )}

      {!hasTestPhoto(cur) ? null : cfg.photo.frame?.enabled !== false ? (
        <PhotoFrameFields
          frame={resolvePhotoFrame(cfg.photo, region.shape, photoSize)}
          auto={cfg.photo.frame?.auto ?? false}
          onReset={() => set({ frame: defaultFrame(cfg.photo.frame) })}
          onChange={(frame) => set({ frame })}
        />
      ) : (
        <CtButton size="sm" variant="outline" className="w-full" onClick={() => set({ frame: defaultFrame(cfg.photo.frame) })}>
          <Frame className="h-3.5 w-3.5" /> Thêm khung ảnh
        </CtButton>
      )}

      {/* Subject cut-out is always applied; the cropped-edge fade unless ticked off (noFade — API photo-fade, MCP set_photo_fade). */}
      {!nameOnly && (
        <CtCheckbox checked={cfg.photo.noFade !== true} onChange={(v) => set({ noFade: v ? undefined : true, fadeCrop: v })} label="Làm mờ mép ảnh chỗ khung cắt (bỏ tick khi ảnh phủ kín ô, vd lưới 9 ô)" />
      )}
      <div className="space-y-2.5 rounded-md border p-2.5">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Style cho khách chọn</span>
        <div className={cx("grid rounded-md bg-muted p-0.5 text-xs", nameOnly ? "grid-cols-1" : "grid-cols-2")}>
          {(nameOnly ? (["ai"] as const) : (["ai", "face"] as const)).map((t) => {
            // The badge marks the family customers get, even while no tab is open.
            const n = configured === t ? styles.length : 0;
            return (
              <button
                key={t}
                type="button"
                onClick={() => switchTab(t)}
                className={cx("rounded px-2 py-1 font-medium", tab === t ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                {t === "ai" ? "AI tạo ảnh" : "Face"}
                {n > 0 && <span className="ml-1 rounded-full bg-sky-500/15 px-1.5 text-[10px] text-sky-600">{n}</span>}
              </button>
            );
          })}
        </div>

        {tab === null || tab === "free" ? (
          <p className="rounded border border-dashed p-2 text-center text-[11px] text-muted-foreground">
            Khách đang thấy: {configured ? styles.map(label).join(", ") : "ảnh gốc"}
          </p>
        ) : tab === "face" ? (
          <div className="space-y-1.5">
            <div className="flex flex-wrap gap-1">
              {CT_FACE_STYLES.map((s) => (
                <span key={s.id} className="rounded-full border px-2 py-0.5 text-[11px]" title={s.hint}>
                  {s.label.replace(/^Face · /, "")}
                </span>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <span className="whitespace-nowrap text-[11px] font-medium">{showLib ? `Thư viện chung · ${ai.styles.length} style` : `Của artwork · ${pickedAi.length}`}</span>
              <div className="flex gap-1">
                <CtButton size="sm" variant={showLib ? "primary" : "outline"} onClick={() => setShowLib((v) => !v)} title={showLib ? "Về style của artwork này" : "Mở thư viện chung để thêm / bỏ style"}>
                  {showLib ? "Xong" : "Thư viện chung"}
                </CtButton>
                <CtButton size="sm" variant="primary" onClick={() => setDialog("new")}>
                  <Plus className="h-3.5 w-3.5" /> Thêm mới
                </CtButton>
              </div>
            </div>
            {!showLib && (
              <div className="space-y-1.5">
                {pickedAi.length === 0 && !ai.loading && (
                  <p className="rounded border border-dashed p-2 text-center text-[11px] text-muted-foreground">Chưa có style — bấm Thêm mới (prompt + ảnh tham chiếu riêng) hoặc chọn từ Thư viện chung.</p>
                )}
                {pickedAi.map((ref) => {
                  const st = ai.styles.find((x) => aiStyleRef(x.id) === ref);
                  if (!st) return null;
                  return (
                    <div key={st.id} className={cx("flex gap-2 rounded-md border p-1.5", ref === selectedAi && "border-sky-500")}>
                      <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded bg-[repeating-conic-gradient(#f1f1f1_0_25%,#fff_0_50%)] bg-[length:12px_12px]">
                        {aiStyleTileUrl(st.params) ? <img src={aiStyleTileUrl(st.params)} alt={st.name} className="h-full w-full object-contain" /> : <span className="px-1 text-center text-[9px] text-muted-foreground">chưa có demo</span>}
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-1">
                          <span className="truncate text-[11px] font-semibold">{st.name}</span>
                          {ref === selectedAi && <span className="shrink-0 rounded bg-sky-500 px-1 text-[9px] font-semibold text-white">Mặc định</span>}
                          <span className="ml-auto flex shrink-0 gap-1">
                            <button type="button" className="rounded border px-1 text-[10px] hover:bg-accent" onClick={() => setDialog(st)}>
                              {st.can_edit ? "Sửa" : "Xem"}
                            </button>
                            {pickedAi.length > 1 && (
                              <button type="button" className="rounded border px-1 text-[10px] text-muted-foreground hover:bg-accent" title="Bỏ khỏi artwork này (style vẫn còn trong thư viện)" onClick={() => toggleStyle(ref, false)}>
                                Bỏ
                              </button>
                            )}
                          </span>
                        </div>
                        <p className="line-clamp-3 whitespace-pre-line text-[10px] leading-snug text-muted-foreground" title={st.prompt}>
                          {st.prompt || "(chưa có prompt)"}
                        </p>
                        {st.params.refUrls.length > 0 && (
                          <div className="flex gap-1">
                            {st.params.refUrls.map((u) => (
                              <img key={u} src={u} alt="ảnh tham chiếu" title="Ảnh tham chiếu" className="h-8 w-8 rounded border object-cover" />
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {showLib && ai.styles.length === 0 && !ai.loading && <p className="rounded border border-dashed p-2 text-center text-[11px] text-muted-foreground">Chưa có style AI nào.</p>}
            {showLib && ai.styles.length > 0 && (
              <div className="grid grid-cols-3 gap-1.5">
                {ai.styles.map((st) => {
                  const ref = aiStyleRef(st.id);
                  const on = pickedAi.includes(ref);
                  return (
                    <div key={st.id} className={cx("relative overflow-hidden rounded-md border text-left", on ? "border-sky-500 ring-1 ring-sky-500" : "opacity-70 hover:opacity-100")}>
                      <button type="button" className="block w-full" title={on ? "Bỏ style này" : "Cho khách chọn style này"} onClick={() => toggleStyle(ref, !on)}>
                        <div className="flex aspect-square items-center justify-center bg-[repeating-conic-gradient(#f1f1f1_0_25%,#fff_0_50%)] bg-[length:12px_12px]">
                          {aiStyleTileUrl(st.params) ? <img src={aiStyleTileUrl(st.params)} alt={st.name} className="h-full w-full object-contain" /> : <span className="px-1 text-center text-[10px] text-muted-foreground">chưa có demo</span>}
                        </div>
                        <div className="truncate px-1 py-0.5 text-[10px] font-medium">{st.name}</div>
                      </button>
                      {on && <span className="absolute left-1 top-1 rounded bg-sky-500 px-1 text-[9px] font-semibold text-white">{ref === selectedAi ? "Mặc định" : "Bật"}</span>}
                      <button type="button" className="absolute right-1 top-1 rounded bg-background/80 px-1 text-[9px] hover:bg-background" title={st.can_edit ? "Sửa prompt / tạo ảnh demo" : "Xem style"} onClick={() => setDialog(st)}>
                        {st.can_edit ? "Sửa" : "Xem"}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            {pickedAi.length > 1 && (
              <div className="grid grid-cols-2 gap-2">
                <CtField label="Nhãn cho khách">
                  <CtInput value={cfg.photo.styleLabel} placeholder="Choose style" onChange={(e) => set({ styleLabel: e.target.value })} />
                </CtField>
                <CtField label="Mặc định">
                  <CtSelect<CtPhotoStyleRef> value={selectedAi ?? pickedAi[0]} onChange={(defaultStyle) => set({ defaultStyle })} options={pickedAi.map((id) => ({ value: id, label: label(id) }))} />
                </CtField>
              </div>
            )}
          </div>
        )}

        {tab === "face" && styles.length > 1 && !styles.some(isAiStyleRef) && (
          <div className="grid grid-cols-2 gap-2">
            <CtField label="Nhãn dropdown">
              <CtInput value={cfg.photo.styleLabel} placeholder="Choose style" onChange={(e) => set({ styleLabel: e.target.value })} />
            </CtField>
            <CtField label="Mặc định">
              <CtSelect<CtPhotoStyleRef>
                value={cfg.photo.defaultStyle}
                onChange={(defaultStyle) => set({ defaultStyle })}
                options={styles.map((id) => ({ value: id, label: label(id) }))}
              />
            </CtField>
          </div>
        )}
        {warn.map((w) => (
          <p key={w} className="rounded bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-400">{w}</p>
        ))}
      </div>
      <AiStyleDialog key={dialog === null ? "closed" : dialog === "new" ? "new" : dialog.id} target={dialog} onClose={() => setDialog(null)} onSaved={(st) => !styles.includes(aiStyleRef(st.id)) && dialog === "new" && toggleStyle(aiStyleRef(st.id), true)} />

      {nameOnly ? (
        <div className="space-y-2 rounded-md border p-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Thử tên khách</div>
          <div className="flex gap-1.5">
            <CtInput
              id={`ct-test-name-${region.id}`}
              value={testName}
              maxLength={nameCfg.maxChars}
              placeholder={nameCfg.placeholder || "vd Sophia"}
              className={nameMissing ? "border-amber-500 ring-1 ring-amber-500" : undefined}
              onChange={(e) => {
                setTestName(e.target.value);
                if (e.target.value.trim()) setNameMissing(false);
              }}
              onKeyDown={(e) => e.key === "Enter" && working === null && void renderName(sel.style && isAiStyleRef(sel.style) ? sel.style : selectedAi)}
            />
            <CtButton size="sm" variant="primary" disabled={working !== null} onClick={() => void renderName(sel.style && isAiStyleRef(sel.style) ? sel.style : selectedAi)}>
              OK
            </CtButton>
            {sel.url && (
              <CtButton size="sm" variant="ghost" disabled={working !== null} onClick={() => onPhotoSelection(region.id, { kind: "photo", url: null, transform: { ...IDENTITY_TRANSFORM } })}>
                <X className="h-3.5 w-3.5" /> Bỏ
              </CtButton>
            )}
          </div>
          {nameMissing && <p className="rounded bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-400">Nhập tên để thử.</p>}
          {pickedAi.length > 1 && (
            <CtField label="Style">
              <CtSelect<CtPhotoStyleRef>
                value={sel.style && pickedAi.includes(sel.style) ? sel.style : (selectedAi ?? pickedAi[0])}
                disabled={working !== null}
                onChange={(style) => void renderName(style)}
                options={pickedAi.map((id) => ({ value: id, label: label(id) }))}
              />
            </CtField>
          )}
          {sel.url && testNameUsed && <p className="text-[11px] text-muted-foreground">Đang thử: “{testNameUsed}”</p>}
          {working && (
            <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" /> {working}
            </p>
          )}
          {error && <p className="text-[11px] text-destructive">{error}</p>}
        </div>
      ) : (
      <div className="space-y-2 rounded-md border p-2.5">
        <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Thử ảnh khách</div>
        {zoneAsksName && (
          <CtField label={`Tên để thử (${nameCfg.label || "Name"})`}>
            <div className="flex gap-1.5">
              <CtInput
                id={`ct-test-name-${region.id}`}
                value={testName}
                maxLength={nameCfg.maxChars}
                placeholder="vd Minh — nhập trước khi upload"
                className={nameMissing ? "border-amber-500 ring-1 ring-amber-500" : undefined}
                onChange={(e) => {
                  setTestName(e.target.value);
                  if (e.target.value.trim()) setNameMissing(false);
                }}
              />
              {sel.sourceUrl && sel.style && asksName(sel.style) && typedName !== testNameUsed && (
                <CtButton size="sm" variant="primary" disabled={working !== null} onClick={() => sel.sourceUrl && sel.style && void renderTest(sel.sourceUrl, sel.style, sel)}>
                  Vẽ lại với tên này
                </CtButton>
              )}
            </div>
          </CtField>
        )}
        {zoneAsksName && nameMissing && <p className="rounded bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-400">Nhập tên để thử trước khi upload ảnh — style này ghép tên khách vào ảnh.</p>}
        <div className="flex gap-1.5">
          <CtButton
            size="sm"
            variant="primary"
            disabled={working !== null}
            onClick={() => {
              if (tab === null) return setError("Chọn 1 style trước.");
              // A style that writes the name: the test photo needs one, like a customer's would.
              if (zoneAsksName && !typedName) {
                setNameMissing(true);
                document.getElementById(`ct-test-name-${region.id}`)?.focus();
                return;
              }
              fileRef.current?.click();
            }}
          >
            <Upload className="h-3.5 w-3.5" /> {sel.url ? "Đổi ảnh test" : "Upload ảnh test"}
          </CtButton>
          {(sel.url || sel.sourceUrl) && (
            <CtButton size="sm" variant="ghost" disabled={working !== null} onClick={() => {
                // The frame goes with the photo; the next upload works out a new one. Customers get the auto frame.
                if (faceZone) resetFrame();
                onPhotoSelection(region.id, { kind: "photo", url: null, transform: { ...IDENTITY_TRANSFORM } });
              }}>
              <X className="h-3.5 w-3.5" /> Bỏ
            </CtButton>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            const sourceUrl = URL.createObjectURL(f);
            // A new photo always gets a fresh child frame — also after the frame was deleted: worked out again from the
            // zone (its outline, tilt) and this photo on a Face zone; elsewhere the editor's frame stays. The zone's tilt
            // is the zone's: it stays.
            resetFrame();
            // The raw upload never goes into the frame: the zone stays empty (with a spinner) until the processed photo is ready.
            const base: CtPhotoSelection = { kind: "photo", url: null, transform: { ...IDENTITY_TRANSFORM }, style: cfg.photo.defaultStyle, sourceUrl };
            onPhotoSelection(region.id, base);
            void renderTest(sourceUrl, cfg.photo.defaultStyle, base);
          }}
        />
        {sel.sourceUrl && styles.length > 1 && (
          <CtField label="Style">
            <CtSelect<CtPhotoStyleRef>
              value={sel.style ?? "original"}
              disabled={working !== null}
              onChange={(style) => sel.sourceUrl && void renderTest(sel.sourceUrl, style, sel)}
              options={styles.map((id) => ({ value: id, label: label(id) }))}
            />
          </CtField>
        )}
        {working && (
          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" /> {working}
          </p>
        )}
        {error && <p className="text-[11px] text-destructive">{error}</p>}
        {sel.url && (
          <div className="grid grid-cols-2 gap-x-2 gap-y-1.5 pt-1">
            <RangeField label={`Zoom ${Math.round(sel.transform.scale * 100)}%`} min={20} max={400} value={sel.transform.scale * 100} onChange={(v) => setT({ scale: v / 100 })} />
            <RangeField label={`Xoay ${Math.round(sel.transform.rotation)}°`} min={-180} max={180} value={sel.transform.rotation} onChange={(v) => setT({ rotation: v })} />
            <RangeField label="Ngang" min={-100} max={100} value={sel.transform.offsetX * 100} onChange={(v) => setT({ offsetX: v / 100 })} />
            <RangeField label="Dọc" min={-100} max={100} value={sel.transform.offsetY * 100} onChange={(v) => setT({ offsetY: v / 100 })} />
          </div>
        )}
      </div>
      )}
    </div>
  );
}

/**
 * The zone's child frame (CtPhotoFrame) as numbers — the same frame Object mode (↵ / double-click) drags on the canvas.
 * `frame` is the frame in use (worked out for the test photo when auto); editing a number pins it (auto off).
 */
function PhotoFrameFields({ frame, auto, onChange, onReset }: { frame: CtPhotoFrame; auto: boolean; onChange: (f: CtPhotoFrame) => void; onReset: () => void }) {
  const set = (patch: Partial<CtPhotoFrame>) => onChange({ ...frame, ...patch, auto: false });
  const pct = (v: number) => Math.round(v * 1000) / 10;
  const moved = frame.offsetX !== 0 || frame.offsetY !== 0 || frame.scaleX !== 1 || frame.scaleY !== 1 || frame.rotation !== 0 || frame.padding !== 0;
  return (
    <div className="space-y-2 rounded-md border p-2.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Khung ảnh</span>
        {!auto && moved && (
          <button type="button" className="text-[11px] text-sky-600 hover:underline" onClick={onReset}>
            Đặt lại
          </button>
        )}
      </div>
      <div className="grid grid-cols-3 gap-2">
        <CtField label="Độ nghiêng °">
          <CtNumber value={frame.rotation} step={1} min={-180} max={180} onChange={(rotation) => set({ rotation })} />
        </CtField>
        <CtField label="Rộng %">
          <CtNumber value={pct(frame.scaleX)} step={1} min={2} max={2000} onChange={(v) => set({ scaleX: v / 100 })} />
        </CtField>
        <CtField label="Cao %">
          <CtNumber value={pct(frame.scaleY)} step={1} min={2} max={2000} onChange={(v) => set({ scaleY: v / 100 })} />
        </CtField>
        <CtField label="Ngang %">
          <CtNumber value={pct(frame.offsetX)} step={1} min={-500} max={500} onChange={(v) => set({ offsetX: v / 100 })} />
        </CtField>
        <CtField label="Dọc %">
          <CtNumber value={pct(frame.offsetY)} step={1} min={-500} max={500} onChange={(v) => set({ offsetY: v / 100 })} />
        </CtField>
        <CtField label="Lề %">
          <CtNumber value={pct(frame.padding)} step={1} min={0} max={45} onChange={(v) => set({ padding: Math.min(0.45, Math.max(0, v / 100)) })} />
        </CtField>
      </div>
    </div>
  );
}

/**
 * The zone's own tilt (CtPhotoFrame.tilt) — what the child frame turns by. Empty = read from the outline
 * (a quad drawn on a tilted helmet); the value read is shown as the placeholder.
 */
function ZoneTiltField({ region, onChange }: { region: CtRegion; onChange: (tilt: number | null) => void }) {
  const tilt = region.config.photo.frame.tilt;
  const detected = orientedBox(region.shape).rotation;
  return (
    <CtField label="Độ nghiêng vùng °">
      <div className="flex gap-1.5">
        <CtNumber value={tilt ?? detected} step={1} min={-180} max={180} onChange={(v) => onChange(Math.round(v * 10) / 10)} />
        {tilt !== null && (
          <CtButton size="sm" variant="ghost" onClick={() => onChange(null)}>
            Tự động
          </CtButton>
        )}
      </div>
    </CtField>
  );
}

function RangeField({ label, min, max, value, onChange }: { label: string; min: number; max: number; value: number; onChange: (v: number) => void }) {
  return (
    <CtField label={label}>
      <input type="range" min={min} max={max} value={value} className="w-full accent-sky-500" onChange={(e) => onChange(Number(e.target.value))} />
    </CtField>
  );
}

// ---------------------------------------------------------------------------
// Custom layer: the pictures in it
// ---------------------------------------------------------------------------

function ImageProps(props: InspectorProps & { region: CtRegion }) {
  const { design, region, assets } = props;
  const cfg = region.config.image;
  const items = design.state.items.filter((i) => i.region_id === region.id).sort((a, c) => a.sort_order - c.sort_order);
  const byId = new Map(assets.map((a) => [a.id, a]));
  const leader = cfg.follows ? design.state.regions.find((r) => r.id === cfg.follows) : undefined;
  return (
    <div className="space-y-2 border-t pt-3">
      {leader && <p className="text-[11px] text-muted-foreground">Đổi theo layer “{leader.name}”</p>}
      <ColorLayerTexts
        region={region}
        regions={design.state.regions}
        items={design.state.items}
        assets={assets}
        onLink={(links) =>
          design.commit((st) =>
            links.reduce(
              (acc, l) => updateRegion(acc, l.textId, (r) => { const n = normalizeRegion(r); return { ...n, config: { ...n.config, text: { ...n.config.text, colorBy: l.colorBy } } }; }),
              st,
            ),
          )
        }
      />
      {items.length > 0 && (
        <>
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Ảnh ({items.length})</div>
          {items.map((it) => (
            <GroupCard key={it.id} {...props} item={it} sub={byId.get(it.asset_id)} />
          ))}
        </>
      )}
    </div>
  );
}

function GroupCard(props: InspectorProps & { region: CtRegion; item: CtRegionItem; sub: CtAsset | undefined }) {
  const { design, region, item, sub, assets, activeItemId, selection } = props;
  const active = item.id === activeItemId;
  if (!sub) return null;
  const options = [sub, ...variantsOf(assets, sub.id)];
  const cur = selection[region.id];
  const shown = cur?.kind === "image" ? cur.assetId : null;
  const t = item.transform;
  const cfg = region.config.image;
  const hidden = new Set(cfg.hiddenAssetIds);
  const offered = options.filter((o) => !hidden.has(o.id));
  const def = defaultRegionSelection(region, design.state.items, assets);
  const defId = def.kind === "image" ? def.assetId : null;
  const isDefault = options.some((o) => o.id === defId);
  /** This option is what customers see first (and what the canvas shows). */
  const makeDefault = (id: string) => {
    if (id !== defId) design.commit((s) => updateRegion(s, region.id, (r) => { const n = normalizeRegion(r); return { ...n, config: { ...n.config, image: { ...n.config.image, defaultAssetId: id } } }; }));
    props.onPreviewOption(region.id, id);
  };

  const setT = (patch: Partial<CtTransform>) => design.commit((s) => updateItem(s, item.id, (i) => ({ ...i, transform: { ...i.transform, ...patch } })));
  const toggleHidden = (id: string) =>
    design.commit((s) =>
      updateRegion(s, region.id, (r) => {
        const n = normalizeRegion(r);
        const list = n.config.image.hiddenAssetIds;
        return { ...n, config: { ...n.config, image: { ...n.config.image, hiddenAssetIds: list.includes(id) ? list.filter((x) => x !== id) : [...list, id] } } };
      }),
    );

  return (
    <div
      className={cx(
        "cursor-pointer rounded-md border p-2 transition-colors hover:border-orange-400/70",
        isDefault && "border-orange-500 bg-orange-500/5 ring-1 ring-orange-500",
        active && "border-rose-500 ring-1 ring-rose-500",
      )}
      onClick={(e) => {
        // The whole card picks this group as the default (its shown option, else its first offered one).
        if ((e.target as HTMLElement).closest("button,input,label")) return;
        if (!isDefault) makeDefault((offered.find((o) => o.id === shown) ?? offered[0] ?? sub).id);
      }}
    >
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-xs font-medium" title={sub.name}>
          {cfg.groupNames[item.id]?.trim() || sub.name || "(không tên)"}
        </span>
        {isDefault && <span className="shrink-0 rounded bg-orange-500 px-1.5 text-[10px] font-medium leading-4 text-white">Mặc định</span>}
        <CtTooltip label="Chỉnh vị trí / scale / xoay trên canvas" shortcut={["Enter"]}>
          <button className={cx("rounded p-1 hover:bg-accent", active && "bg-rose-500/15 text-rose-500")} onClick={() => props.onActiveItem(active ? null : item.id)}>
            <Move className="h-3.5 w-3.5" />
          </button>
        </CtTooltip>
        <CtTooltip label="Gỡ ảnh khỏi layer (clipart vẫn trong thư viện)">
          <button className="rounded p-1 text-destructive hover:bg-accent" onClick={() => design.commit((s) => ({ ...s, items: s.items.filter((i) => i.id !== item.id) }))}>
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </CtTooltip>
      </div>

      <div className="mt-2 grid grid-cols-5 gap-1">
        {options.map((o) => {
          const isHidden = hidden.has(o.id);
          return (
            <div key={o.id} className="group relative">
              <CtTooltip label={o.name || "(không tên)"}>
                <button
                  className={cx("block aspect-square w-full overflow-hidden rounded border", defId === o.id && "ring-2 ring-orange-500", shown === o.id && defId !== o.id && "ring-2 ring-sky-500", isHidden && "opacity-30")}
                  style={CHECKER_STYLE}
                  onClick={() => (isHidden ? props.onPreviewOption(region.id, o.id) : makeDefault(o.id))}
                >
                  <OptionThumb url={o.meta.thumb ?? o.url} label={o.name} className="h-full w-full object-contain" />
                </button>
              </CtTooltip>
              <button
                className="absolute right-0 top-0 hidden rounded bg-black/60 p-0.5 text-white group-hover:block"
                onClick={() => toggleHidden(o.id)}
                aria-label={isHidden ? "Hiện với khách" : "Ẩn với khách"}
              >
                {isHidden ? <EyeOff className="h-2.5 w-2.5" /> : <Eye className="h-2.5 w-2.5" />}
              </button>
              {cfg.display === "swatch" && (
                <input
                  type="color"
                  className="mt-0.5 h-3 w-full cursor-pointer rounded-sm border-0 bg-transparent p-0"
                  value={o.meta.swatch ?? "#cccccc"}
                  onChange={(e) => props.onSetSwatch(o, e.target.value)}
                  aria-label="Màu swatch"
                />
              )}
            </div>
          );
        })}
      </div>

      {active && (
        <div className="mt-2 space-y-2 border-t pt-2">
          <div className="grid grid-cols-4 gap-1.5">
            <CtField label="X %">
              <CtNumber value={t.offsetX * 100} onChange={(v) => setT({ offsetX: v / 100 })} />
            </CtField>
            <CtField label="Y %">
              <CtNumber value={t.offsetY * 100} onChange={(v) => setT({ offsetY: v / 100 })} />
            </CtField>
            <CtField label="Scale">
              <CtNumber value={t.scale} step={0.05} onChange={(v) => setT({ scale: Math.max(0.01, v) })} />
            </CtField>
            <CtField label="Xoay °">
              <CtNumber value={t.rotation} onChange={(v) => setT({ rotation: v })} />
            </CtField>
          </div>
          <CtButton size="sm" onClick={() => setT({ ...IDENTITY_TRANSFORM })}>
            Reset vị trí
          </CtButton>
        </div>
      )}
    </div>
  );
}

/**
 * Nothing selected: every layer the customer can change, its options as chips — pick them to make an artwork (asked
 * 2026-10-10: a v2 set's options work from the right sidebar). Picking only changes what the editor shows (the
 * design content), never the product's defaults. The whole artwork is one (every version inside, 2026-11-07): no
 * extra artwork per combination any more.
 */
/**
 * One customer choice of the artwork: its pictures, and how the site shows them (asked 2026-11-10): "Clipart" = the
 * pictures, "Màu" = a square of each clipart's colour (config.image.display "swatch", the colour in asset.meta.swatch —
 * read from the clipart when it has none, changed with the pen on each square).
 */
function OptionRow(props: InspectorProps & { region: CtRegion; options: CtAsset[]; shown: string | null }) {
  const { design, region: r, options, shown } = props;
  const swatch = r.config.image.display === "swatch";
  const [reading, setReading] = useState(false);
  const setDisplay = (display: CtOptionDisplay) =>
    design.commit((st) => updateRegion(st, r.id, (x) => { const n = normalizeRegion(x); return { ...n, config: { ...n.config, image: { ...n.config.image, display } } }; }));
  /** Each clipart's colour from its picture — only the ones with none, unless `all`. */
  const readColours = async (all: boolean) => {
    setReading(true);
    try {
      for (const o of options) {
        if (!all && o.meta.swatch) continue;
        const c = await dominantColor(o.meta.thumb ?? o.url).catch(() => null);
        if (c) props.onSetSwatch(o, c);
      }
    } finally {
      setReading(false);
    }
  };
  const pick = (display: CtOptionDisplay) => {
    if (display === r.config.image.display) return;
    setDisplay(display);
    if (display === "swatch") void readColours(false);
  };
  return (
    <div>
      <div className="mb-1 flex items-center gap-1 text-[11px]">
        <span className="truncate font-medium">{layerLabel(r.name)}</span>
        <span className="text-muted-foreground">({options.length})</span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {swatch && (
            <CtTooltip label="Lấy lại màu từ clipart (mọi ô)">
              <button className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50" disabled={reading} onClick={() => void readColours(true)}>
                {reading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
              </button>
            </CtTooltip>
          )}
          <span className="flex overflow-hidden rounded border" title="Khách thấy gì ở lựa chọn này trên site">
            {(
              [
                ["image", "Clipart"],
                ["swatch", "Màu"],
              ] as Array<[CtOptionDisplay, string]>
            ).map(([d, label]) => (
              <button key={d} className={cx("px-1.5 py-0.5 text-[10px] font-medium", (d === "swatch") === swatch ? "bg-sky-500 text-white" : "text-muted-foreground hover:bg-accent")} onClick={() => pick(d)}>
                {label}
              </button>
            ))}
          </span>
        </span>
      </div>
      <div className="grid grid-cols-6 gap-1">
        {options.map((o) => (
          <div key={o.id} className="group relative">
            <CtTooltip label={o.name || "(không tên)"}>
              <button
                className={cx("block aspect-square w-full overflow-hidden rounded border", shown === o.id && "ring-2 ring-sky-500")}
                style={swatch && o.meta.swatch ? { background: o.meta.swatch } : CHECKER_STYLE}
                onClick={() => props.onPreviewOption(r.id, o.id)}
              >
                {!(swatch && o.meta.swatch) && <OptionThumb url={o.meta.thumb ?? o.url} label={o.name} className="h-full w-full object-contain" />}
              </button>
            </CtTooltip>
            {swatch && (
              <label className="absolute bottom-0.5 right-0.5 hidden cursor-pointer rounded bg-black/60 p-0.5 text-white group-hover:block" title="Đổi màu ô này">
                <Pencil className="h-2.5 w-2.5" />
                <input type="color" className="sr-only" value={o.meta.swatch ?? "#cccccc"} onChange={(e) => props.onSetSwatch(o, e.target.value)} />
              </label>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function ArtworkOptions(props: InspectorProps) {
  const { design, assets, selection } = props;
  const regions = formOrder(design.state.regions).filter((r) => !r.config.materialFrame && !isLinkedLayer(r, design.state.regions));
  const rows = regions
    .map((raw) => {
      const r = normalizeRegion(raw);
      if (r.kind === "text") return { r, options: [] as CtAsset[] };
      if (r.kind !== "image") return null;
      const hidden = new Set(r.config.image.hiddenAssetIds);
      const options = design.state.items
        .filter((i) => i.region_id === r.id)
        .sort((a, b) => a.sort_order - b.sort_order)
        .flatMap((i) => {
          const sub = assets.find((a) => a.id === i.asset_id);
          return sub ? [sub, ...variantsOf(assets, sub.id)] : [];
        })
        .filter((o) => !hidden.has(o.id));
      return options.length >= 2 ? { r, options } : null;
    })
    .filter((x): x is { r: CtRegion; options: CtAsset[] } => x !== null);

  return (
    <div className="space-y-3 p-3">
      <div>
        <div className="text-xs font-semibold">Chọn option để xem</div>
      </div>
      {rows.length === 0 && <p className="text-[11px] text-muted-foreground">Chưa có option.</p>}
      {rows.map(({ r, options }) => {
        const cur = selection[r.id];
        if (r.kind === "text")
          return (
            <CtField key={r.id} label={layerLabel(r.name)}>
              <CtInput value={cur?.kind === "text" ? cur.text : ""} placeholder={r.config.text.placeholder} onChange={(e) => props.onSampleText(r.id, e.target.value)} />
            </CtField>
          );
        const shown = cur?.kind === "image" ? cur.assetId : null;
        return <OptionRow key={r.id} {...props} region={r} options={options} shown={shown} />;
      })}
    </div>
  );
}
