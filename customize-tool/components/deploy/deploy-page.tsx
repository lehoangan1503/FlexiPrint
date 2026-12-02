"use client";

/**
 * Deploy sản phẩm (/products/:id/deploy) — the editor's "Deploy" button.
 *
 * One click: the saved design is published as the next storefront template, then the Shopify product is
 * created / updated (server/shopify.ts): title, description, status, the chosen price table as options + priced
 * variants (Size × Pack), the metafields flexi2-product.liquid reads, and the chosen mockups as product images.
 *
 * Also lists what the customer will be asked (lib/option-audit.ts), so a field without a label or an empty custom
 * layer is caught before it is live.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowLeft, Check, CheckCircle2, ExternalLink, Info, Link2, Loader2, Pencil, Plus, Rocket, Save, Star, X } from "lucide-react";
import { CT_CONFIG } from "../../config";
import type {
  CtBaseOption,
  CtBaseProductRow,
  CtAsset,
  CtCustomerNote,
  CtCustomerPhoto,
  CtDeployResponse,
  CtPriceTable,
  CtProduct,
  CtProductBundle,
  CtShopifyCollection,
  CtShopifyCollectionRule,
  CtShopifyInfo,
  CtShopifyProductSummary,
  CtShopifyStatus,
  CtStore,
  CtTemplate,
} from "../../types";
import { CT_CUSTOMER_PHOTO_MAX } from "../../types";
import { ctApi } from "../../lib/api-client";
import { buildTemplate } from "../../lib/template";
import { normalizeRegion } from "../../lib/design";
import { isAiStyleRef } from "../../lib/photo-styles";
import { suggestCollections } from "../../lib/collections";
import { effectivePicks, pickedMockups, productMockups, type CtMockupPicks } from "../../lib/deploy-media";
import { normalizeProductConfig } from "../../lib/design";
import { DEFAULT_CUSTOMER_NOTE, DEFAULT_CUSTOMER_PHOTO, liveDraft } from "../../lib/deploy-draft";
import { normalizeSku, shopifyHandle, skuProblem, twinProblem, variantSku } from "../../lib/sku";
import { autoTags, manualTags } from "../../lib/auto-tags";
import { SortableMockups } from "../sortable-mockups";
import { ZoomThumbs } from "../zoom-thumbs";
import { auditOptions, type CtAuditLevel } from "../../lib/option-audit";
import { cellOptionValues, effectiveOptions, formatUsd, priceCells, priceTableFor, shopifyOptions, variantProblems } from "../../lib/pricing";
import { CHECKER_STYLE, CtButton, CtCheckbox, CtField, CtInput, CtSelect, CtTextarea, cx } from "../ui";
import { PriceTableEditor } from "./price-table-editor";
import { PriceGrid } from "./variant-ui";
import { ContentAgent } from "./content-agent";
import { PreviewBoxCard } from "./preview-box-card";
import { ImportStatus } from "../char/import-status";

const STATUS_OPTIONS: Array<{ value: CtShopifyStatus; label: string }> = [
  { value: "ACTIVE", label: "Active — bán ngay" },
  { value: "DRAFT", label: "Draft — ẩn khỏi store" },
  { value: "ARCHIVED", label: "Archived" },
];

interface Form {
  title: string;
  descriptionHtml: string;
  status: CtShopifyStatus;
  vendor: string;
  productType: string;
  tags: string;
}

export function DeployPage({ productId }: { productId: string }) {
  const [bundle, setBundle] = useState<CtProductBundle | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [info, setInfo] = useState<CtShopifyInfo | null>(null);
  /** The product's store (migration 032): it is deployed there, its collections are that shop's. */
  const [store, setStore] = useState<CtStore | null>(null);
  const [tables, setTables] = useState<CtPriceTable[]>([]);
  const [tableId, setTableId] = useState<string>("");
  /** The product's base product: its price table is the one deployed, not picked here. */
  const [base, setBase] = useState<CtBaseProductRow | null>(null);
  const [editing, setEditing] = useState<CtPriceTable | "new" | null>(null);
  const [form, setForm] = useState<Form>({ title: "", descriptionHtml: "", status: "ACTIVE", vendor: "", productType: "", tags: "" });
  /** The product's mockup order + unticked ones (shared with the editor's "Ảnh sản phẩm", saved at once). */
  const [picks, setPicks] = useState<CtMockupPicks>({ mockupOrder: [], mockupOff: [] });
  /** Images added by hand on Shopify (not our mockups) the user unticked: taken off at deploy. */
  const [dropForeign, setDropForeign] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CtDeployResponse | null>(null);
  const [collections, setCollections] = useState<CtShopifyCollection[]>([]);
  /** Collections the product joins (badges); `primary` = the breadcrumb's. */
  const [picked, setPicked] = useState<string[]>([]);
  const [primary, setPrimary] = useState<string | null>(null);
  // "Phôi AI có ảnh khách" (2026-11-10): off by default, stored on the product at deploy.
  const [customerPhoi, setCustomerPhoi] = useState(false);
  // "Popup nhiều ảnh" (2026-11-26): saved at once (POST products/:id/multi-photo), not at deploy.
  const [multiPhoto, setMultiPhoto] = useState(false);
  const [multiSaving, setMultiSaving] = useState(false);
  const [multiError, setMultiError] = useState<string | null>(null);
  // The customer note box on the Shopify page (asked 2026-11-20) and the Lưu nháp state.
  const [note, setNote] = useState<CtCustomerNote>({ ...DEFAULT_CUSTOMER_NOTE });
  // The customer photo button (2026-11-30): uploaded as is, its link in the order.
  const [photo, setPhoto] = useState<CtCustomerPhoto>({ ...DEFAULT_CUSTOMER_PHOTO });
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftAt, setDraftAt] = useState<string | null>(null);
  /** The SKU box (its own field, asked 2026-11-24): what is typed, saved on blur / Enter / before a deploy. */
  const [skuDraft, setSkuDraft] = useState("");
  const [skuSaving, setSkuSaving] = useState(false);
  const [skuError, setSkuError] = useState<string | null>(null);

  // The Tags box holds the hand-typed tags only; the auto ones (lib/auto-tags.ts) are shown under it and added at deploy.
  const fill = useCallback((p: CtShopifyProductSummary | null, fallbackTitle: string, lastAuto?: string[]) => {
    setForm({
      title: p?.title ?? fallbackTitle,
      descriptionHtml: p?.descriptionHtml ?? "",
      status: p?.status ?? "ACTIVE",
      vendor: p?.vendor ?? "",
      productType: p?.productType ?? "",
      tags: manualTags(p?.tags ?? [], lastAuto).join(", "),
    });
    setPicked(p?.collectionIds ?? []);
    setPrimary(p?.primaryCollectionId ?? p?.collectionIds[0] ?? null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    ctApi
      .getBundle(productId)
      .then((b) =>
        Promise.all([
          b,
          ctApi.listPriceTables().catch(() => [] as CtPriceTable[]),
          ctApi.shopifyInfo(productId).catch((e: Error) => ({ configured: true, shop: null, product: null, error: e.message })),
          ctApi.listCollections(b.product.store_id).catch(() => [] as CtShopifyCollection[]),
          ctApi.listBaseProducts().catch(() => [] as CtBaseProductRow[]),
          ctApi.listStores().catch(() => null),
        ]),
      )
      .then(([b, list, shop, cols, bases, stores]) => {
        if (cancelled) return;
        setBundle(b);
        setSkuDraft(b.product.sku ?? "");
        setStore(stores?.stores.find((x) => x.id === (b.product.store_id ?? stores.stores[0]?.id)) ?? null);
        setCustomerPhoi(b.product.config?.customerPhoi === true);
        setMultiPhoto(b.product.config?.multiPhoto === true);
        setNote(normalizeProductConfig(b.product.config).customerNote);
        setPhoto(normalizeProductConfig(b.product.config).customerPhoto);
        setTables(list);
        setInfo(shop);
        setCollections(cols);
        const link = b.product.shopify ?? null;
        // A product's base product owns its variants + prices (2026-11-07); an older product: the table it was deployed
        // with, else the one of its material (never just the newest — 2026-10-30).
        const own = bases.find((x) => x.id === b.product.base_product_id) ?? null;
        setBase(own);
        setTableId(
          own?.config.priceTableId ??
            (link?.priceTableId && list.some((t) => t.id === link.priceTableId) ? link.priceTableId : (priceTableFor(list, b.product.config?.material?.id ?? "")?.id ?? "")),
        );
        fill(shop.product, link?.title ?? b.product.name, link?.autoTags);
        if (!shop.product && own) setForm((f) => ({ ...f, productType: f.productType || own.config.productType, descriptionHtml: f.descriptionHtml || own.config.description }));
        // Not on Shopify yet: it starts in the collections that fit it (no twin collections — 2026-10-30).
        if (!shop.product) {
          const fit = suggestCollections(cols, { title: link?.title ?? b.product.name });
          if (fit.length) {
            setPicked(fit.map((c) => c.id));
            setPrimary(fit[0].id);
          }
        }
        // What is on Shopify now is ticked, in its order; the rest unticked (asked 2026-11-19). Saved picks win.
        const mine = productMockups(b.assets, b.product.id);
        setPicks(effectivePicks(mine, normalizeProductConfig(b.product.config), link?.media));
        // A draft saved ahead (Lưu nháp, or an agent's save_deploy_draft) fills the page until it is deployed.
        const draft = liveDraft(b.product);
        setDraftAt(draft?.savedAt ?? null);
        if (draft) {
          setForm((f) => ({
            title: draft.title || f.title,
            descriptionHtml: draft.descriptionHtml || f.descriptionHtml,
            status: draft.status,
            vendor: draft.vendor || f.vendor,
            productType: draft.productType || f.productType,
            tags: draft.tags.length ? manualTags(draft.tags, link?.autoTags).join(", ") : f.tags,
          }));
          const known = draft.collectionIds.filter((id) => cols.some((c) => c.id === id));
          if (known.length) {
            setPicked(known);
            setPrimary(draft.primaryCollectionId && known.includes(draft.primaryCollectionId) ? draft.primaryCollectionId : known[0]);
          }
        }
      })
      .catch((e: Error) => !cancelled && setLoadError(e.message));
    return () => {
      cancelled = true;
    };
  }, [productId, fill]);

  const template = useMemo((): { tpl: CtTemplate | null; error: string | null } => {
    if (!bundle) return { tpl: null, error: null };
    try {
      return {
        tpl: buildTemplate({ product: bundle.product, assets: bundle.assets, regions: bundle.regions, items: bundle.items, version: (bundle.product.published_version ?? 0) + 1, publishedAt: new Date().toISOString() }),
        error: null,
      };
    } catch (e) {
      return { tpl: null, error: e instanceof Error ? e.message : "Không dựng được template" };
    }
  }, [bundle]);
  const audit = useMemo(() => (template.tpl ? auditOptions(template.tpl) : null), [template.tpl]);
  // The tick is only for products where the customer uploads a photo that an AI style redraws (the 2-step generation).
  const aiPhoto = useMemo(
    () => (bundle?.regions ?? []).map(normalizeRegion).some((r) => r.kind === "photo" && r.config.photo.styles.some(isAiStyleRef)),
    [bundle],
  );
  const photoSlots = useMemo(() => (bundle?.regions ?? []).filter((r) => r.kind === "photo").length, [bundle]);

  const table = tables.find((t) => t.id === tableId) ?? null;
  // The variants are the base's (2026-11-24); a product without a base / a base without options: the table's.
  const options = table ? effectiveOptions(table.config, base?.config.options) : [];
  const problems = table ? variantProblems(table.config, base?.config.options) : [];
  const pictures = useMemo(() => (bundle ? productMockups(bundle.assets, bundle.product.id, picks) : []), [bundle, picks]);
  const media = useMemo(() => pickedMockups(pictures, picks), [pictures, picks]);
  // Images on the Shopify product that no deploy put there (added by hand on Shopify).
  const foreign = useMemo(() => {
    const ours = new Set(Object.values(bundle?.product.shopify?.media ?? {}));
    return (info?.product?.media ?? []).filter((m) => !ours.has(m.id) && m.url);
  }, [bundle, info]);
  const savePicks = (mockupOrder: string[], mockupOff: string[]) => {
    if (!bundle) return;
    const prev = picks;
    setPicks({ mockupOrder, mockupOff });
    ctApi
      .updateProduct(bundle.product.id, { mockupOrder, mockupOff })
      .then((p) => setBundle((b) => (b ? { ...b, product: p } : b)))
      .catch((e: Error) => {
        setPicks(prev);
        setError(`Không lưu được thứ tự ảnh: ${e.message}`);
      });
  };

  if (loadError) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3">
        <p className="text-sm text-destructive">{loadError}</p>
        <Link href={CT_CONFIG.basePath} className="text-sm underline">
          Quay lại danh sách
        </Link>
      </div>
    );
  }
  if (!bundle) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  }

  const product = bundle.product;
  const link = product.shopify ?? null;
  const linked = info?.product ?? null;
  // The SKU is its own field (lib/sku.ts, asked 2026-11-24): none, or off n0x-POD-yyy, never goes to Shopify.
  const twins = info?.skuTwins ?? [];
  // Two products never share an SKU; the server says which (server/sku-twins.ts) and refuses to save a twin.
  const skuTyped = skuDraft.trim();
  const skuDirty = skuTyped !== (product.sku ?? "");
  const sku = normalizeSku(skuTyped);
  const badSku = skuProblem(skuTyped) ?? (skuDirty ? null : twinProblem(product.sku, twins));
  // What the variants get: the SKU + size / pack (the first two as examples).
  const skuSamples = sku && table
    ? priceCells(table.config, options).slice(0, 2).map((c) => variantSku(sku, cellOptionValues(table.config, options, c).map((o) => o.value)))
    : [];
  const handle = sku && form.title.trim() ? shopifyHandle(form.title.trim(), sku) : null;
  const pickedHandles = picked.map((id) => collections.find((c) => c.id === id)?.handle ?? "").filter(Boolean);
  const willTag = autoTags(sku, pickedHandles);
  const canDeploy = Boolean(!badSku && !skuSaving && table && !problems.length && template.tpl && form.title.trim() && info?.configured !== false);

  /** Save the SKU box when it changed: the product as saved, or null when the server refused it (shown under the box). */
  const saveSku = async (): Promise<CtProduct | null> => {
    if (!skuDirty) return product;
    setSkuSaving(true);
    setSkuError(null);
    try {
      const p = await ctApi.updateProduct(product.id, { sku: skuTyped });
      setBundle((b) => (b ? { ...b, product: p } : b));
      setSkuDraft(p.sku ?? "");
      setInfo(await ctApi.shopifyInfo(product.id).catch(() => info));
      return p;
    } catch (e) {
      setSkuError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setSkuSaving(false);
    }
  };

  const deploy = async () => {
    if (!table) return;
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      if (!(await saveSku())) return;
      const r = await ctApi.deploy(product.id, {
        priceTableId: table.id,
        title: form.title.trim(),
        descriptionHtml: form.descriptionHtml,
        status: form.status,
        vendor: form.vendor,
        productType: form.productType,
        tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean),
        mediaAssetIds: media,
        removeShopifyMediaIds: dropForeign,
        // Always the linked product, or a new one: deploying onto another existing product was dropped (2026-11-03).
        shopifyProductId: null,
        collectionIds: picked,
        primaryCollectionId: primary && picked.includes(primary) ? primary : (picked[0] ?? null),
        ...(aiPhoto ? { customerPhoi } : {}),
        customerNote: note,
        customerPhoto: photo,
      });
      setDraftAt(null);
      setResult(r);
      setBundle({ ...bundle, product: r.product });
      setDropForeign([]);
      setInfo(await ctApi.shopifyInfo(product.id).catch(() => info));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Deploy thất bại");
    } finally {
      setRunning(false);
    }
  };

  const saveDraft = async () => {
    setSavingDraft(true);
    setError(null);
    try {
      const p = await ctApi.updateProduct(product.id, {
        deployDraft: {
          title: form.title.trim(),
          descriptionHtml: form.descriptionHtml,
          status: form.status,
          vendor: form.vendor,
          productType: form.productType,
          tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean),
          collectionIds: picked,
          primaryCollectionId: primary && picked.includes(primary) ? primary : (picked[0] ?? null),
        },
        customerNote: note,
        customerPhoto: photo,
      });
      setBundle({ ...bundle, product: p });
      setDraftAt(normalizeProductConfig(p.config).deployDraft?.savedAt ?? new Date().toISOString());
    } catch (e) {
      setError(`Không lưu được nháp: ${e instanceof Error ? e.message : e}`);
    } finally {
      setSavingDraft(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-20 border-b bg-card/80 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4 sm:px-6">
          <Link href={`${CT_CONFIG.basePath}/${product.id}`} className="rounded p-1.5 hover:bg-accent" aria-label="Về editor">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold">{product.name}</h1>
            <div className="text-[11px] text-muted-foreground">
              {store && <span className="mr-1.5 rounded bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-800 dark:text-amber-300">Store {store.name}</span>}
              {link ? `Deploy lần cuối ${new Date(link.deployedAt).toLocaleString("vi-VN")}` : "Chưa deploy"}
            </div>
          </div>
          <span className="ml-auto" />
          <ImportStatus />
          {draftAt && <span className="hidden text-[11px] text-muted-foreground sm:inline">Nháp lưu {new Date(draftAt).toLocaleString("vi-VN")}</span>}
          <CtButton onClick={() => void saveDraft()} disabled={savingDraft || running} title="Lưu tên, mô tả, tag, collection, ô ghi chú vào sản phẩm — mở lại trang là có sẵn, chưa đưa lên Shopify">
            {savingDraft ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Lưu nháp
          </CtButton>
          <CtButton variant="primary" onClick={() => void deploy()} disabled={!canDeploy || running}>
            {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />}
            {link ? "Deploy cập nhật" : "Deploy lên Shopify"}
          </CtButton>
        </div>
      </header>

      <main className="mx-auto grid max-w-7xl gap-5 px-4 py-6 sm:px-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <div className="space-y-5">
          {(error || result) && <ResultBox error={error} result={result} />}

          {/* Shopify product */}
          <Card title="Sản phẩm Shopify">
            {info?.configured === false ? (
              <Notice level="warn" text="Chưa cấu hình Shopify trên server (SHOPIFY_STORE_DOMAIN, SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET)." />
            ) : info?.error ? (
              <Notice level="warn" text={info.error} />
            ) : null}
            <CtField label="SKU">
              <CtInput
                value={skuDraft}
                onChange={(e) => {
                  setSkuDraft(e.target.value);
                  setSkuError(null);
                }}
                onBlur={() => void saveSku()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void saveSku();
                }}
                disabled={skuSaving}
                placeholder="n06-POD-126"
                className="font-mono"
              />
            </CtField>
            {skuError ? (
              <Notice level="error" text={skuError} />
            ) : badSku ? (
              <Notice level="error" text={badSku} />
            ) : (
              <div className="text-xs text-muted-foreground">
                SKU: <span className="font-mono font-medium text-foreground">{sku}</span>
                {sku !== skuTyped && <> (sẽ lưu thành “{sku}”)</>}
                {skuSamples.length > 0 && skuSamples[0] !== sku && (
                  <> · variant: <span className="font-mono text-foreground">{skuSamples.join(", ")}</span>{priceCells(table!.config, options).length > 2 && " …"}</>
                )}
                {handle && (
                  <>
                    {" "}· handle: <span className="font-mono text-foreground">{handle}</span>
                    {link?.handle && link.handle !== handle && " (link cũ tự chuyển sang link mới)"}
                  </>
                )}
              </div>
            )}
            <div className="flex items-center gap-3 rounded-md border p-2.5">
              {linked?.imageUrl ? (
                <img src={linked.imageUrl} alt="" className="h-12 w-12 rounded object-cover" />
              ) : (
                <div className="flex h-12 w-12 items-center justify-center rounded bg-muted text-muted-foreground">
                  <Link2 className="h-5 w-5" />
                </div>
              )}
              <div className="min-w-0 flex-1 text-sm">
                {linked ? (
                  <>
                    <div className="truncate font-medium">{linked.title}</div>
                    {linked.storeUrl && (
                      <a href={linked.storeUrl} target="_blank" rel="noreferrer" className="block truncate py-1 text-xs text-sky-700 hover:underline dark:text-sky-400">
                        {linked.storeUrl}
                      </a>
                    )}
                    {link?.adminUrl && (
                      <a href={link.adminUrl} target="_blank" rel="noreferrer" className="block truncate py-1 text-xs text-muted-foreground hover:text-foreground hover:underline">
                        {link.adminUrl}
                      </a>
                    )}
                  </>
                ) : (
                  <>
                    <div className="font-medium">{link ? "Sản phẩm Shopify cũ không còn" : "Chưa có trên Shopify"}</div>
                    <div className="text-[11px] text-muted-foreground">Deploy sẽ tạo sản phẩm mới{info?.shop ? ` trên ${info.shop.domain}` : ""}.</div>
                  </>
                )}
              </div>
            </div>

            <div className="grid gap-3">
              {audit && (
                <ContentAgent
                  productId={product.id}
                  productName={product.name}
                  title={form.title}
                  descriptionHtml={form.descriptionHtml}
                  facts={[
                    ...audit.versions.flatMap((v) => (audit.versions.length > 1 ? [`Version "${v.name}": ${v.fields.join("; ") || "no customer field"}`] : v.fields)),
                    ...audit.lines.filter((l) => l.level === "ok").map((l) => l.text),
                    ...(table ? [`Price table: ${priceFacts(table, options)}`] : []),
                    ...(form.productType ? [`Product type: ${form.productType}`] : []),
                  ]}
                  imageUrls={media.map((id) => pictures.find((a) => a.id === id)?.url ?? "").filter(Boolean)}
                  onUse={(c) => setForm((f) => ({ ...f, title: c.title, descriptionHtml: c.descriptionHtml }))}
                />
              )}
              <CtField label="Tên sản phẩm">
                <CtInput value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="New Driver Custom State Car Plate Ornament" />
              </CtField>
              <CtField label="Mô tả (HTML)">
                <CtTextarea rows={5} value={form.descriptionHtml} onChange={(e) => setForm({ ...form, descriptionHtml: e.target.value })} placeholder="<p>Personalized ornament…</p>" />
              </CtField>
              <div className="grid gap-3 sm:grid-cols-3">
                <CtField label="Trạng thái">
                  <CtSelect<CtShopifyStatus> value={form.status} onChange={(status) => setForm({ ...form, status })} options={STATUS_OPTIONS} />
                </CtField>
                <CtField label="Vendor">
                  <CtInput value={form.vendor} onChange={(e) => setForm({ ...form, vendor: e.target.value })} placeholder={info?.shop?.name ?? ""} />
                </CtField>
                <CtField label="Loại sản phẩm (product type)">
                  <CtInput value={form.productType} onChange={(e) => setForm({ ...form, productType: e.target.value })} placeholder="Ornament" />
                </CtField>
              </div>
              <CollectionPicker
                store={product.store_id}
                collections={collections}
                picked={picked}
                primary={primary}
                onChange={(ids, p) => {
                  setPicked(ids);
                  setPrimary(p);
                }}
                onCreated={(c) => setCollections((list) => [...list, c].sort((a, b) => a.title.localeCompare(b.title)))}
              />
              <CtField label="Tags" hint="Cách nhau bằng dấu phẩy — tag tay; tag tự động ở dưới">
                <CtInput value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} placeholder="personalized, christmas" />
              </CtField>
              <div className="text-xs text-muted-foreground">
                Tag tự động khi deploy (SKU, mã nhân viên, collection):{" "}
                {willTag.length ? <span className="font-mono text-foreground">{willTag.join(", ")}</span> : "chưa có — điền SKU, chọn collection"}
              </div>
            </div>
          </Card>

          {/* Images */}
          {template.tpl && <PreviewBoxCard product={product} tpl={template.tpl} onSaved={(p) => setBundle({ ...bundle, product: p })} />}

          <Card
            title={`Ảnh sản phẩm (${media.length}/${pictures.length} đưa lên)`}
            hint={`Số trên ảnh = vị trí trên Shopify (1 là ảnh chính). Kéo ô tay cầm để đổi thứ tự, bấm số / ô vuông để chọn hoặc bỏ — lưu ngay vào sản phẩm, editor (Ảnh sản phẩm) và deploy hàng loạt dùng đúng thứ tự này. ${link ? "Ảnh đang có trên Shopify được tick sẵn; bỏ tick = deploy sẽ gỡ ảnh đó khỏi Shopify." : ""}${base?.config.mockup.sizeCharts.length ? ` Sau các ảnh này: ${base.config.mockup.sizeCharts.length} ảnh size chart của product base.` : ""}`}
          >
            {pictures.length === 0 ? (
              <p className="text-xs text-muted-foreground">Chưa có mockup — tạo ở tab Mockups trong editor. Không có ảnh, trang sản phẩm mở thẳng thiết kế live.</p>
            ) : (
              <>
              {media.length === 0 && link && <p className="mb-2 text-xs text-amber-700 dark:text-amber-400">Không chọn ảnh nào: deploy giữ nguyên ảnh đang có trên Shopify.</p>}
              <SortableMockups images={pictures.map((a) => ({ id: a.id, url: a.url, name: a.name }))} off={pictures.filter((a) => !media.includes(a.id)).map((a) => a.id)} onChange={savePicks} disabled={running} />
              </>
            )}
            {foreign.length > 0 && (
              <div className="mt-3 border-t pt-3">
                <div className="mb-1.5 text-xs font-medium">Ảnh thêm tay trên Shopify ({foreign.length - dropForeign.filter((id) => foreign.some((f) => f.id === id)).length} giữ lại)</div>
                <p className="mb-2 text-[11px] text-muted-foreground">Không phải mockup của FlexiPrint — giữ thì nằm sau các ảnh trên. Bấm ô góc trái để bỏ (gỡ khỏi Shopify khi deploy).</p>
                <ZoomThumbs
                  images={foreign.map((f) => ({ url: f.url ?? "", name: f.id }))}
                  className="grid grid-cols-4 gap-2 sm:grid-cols-6"
                  overlay={(_, i) => {
                    const id = foreign[i].id;
                    const keep = !dropForeign.includes(id);
                    return (
                      <button
                        type="button"
                        onClick={() => setDropForeign((d) => (keep ? [...d, id] : d.filter((x) => x !== id)))}
                        className={cx("absolute left-1 top-1 flex h-6 w-6 items-center justify-center rounded shadow ring-1", keep ? "bg-sky-600 text-white ring-sky-700" : "bg-white text-slate-700 ring-black/30")}
                        title={keep ? "Đang giữ — bấm để gỡ khỏi Shopify" : "Sẽ gỡ khi deploy — bấm để giữ"}
                      >
                        {keep ? <Check className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}
                      </button>
                    );
                  }}
                />
              </div>
            )}
          </Card>
        </div>

        <div className="space-y-5">
          {/* Price table */}
          <Card title="Bảng giá">
            {base ? (
              <p className="text-xs text-muted-foreground">
                Giá + biến thể theo product base{" "}
                <a href={`/base-products/${base.id}`} target="_blank" rel="noreferrer" className="font-medium text-foreground underline">
                  {base.name}
                </a>{" "}
                — đổi giá ở đó.
              </p>
            ) : (
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <CtField label="Chọn bảng giá">
                  <CtSelect
                    value={tableId}
                    onChange={setTableId}
                    placeholder={tables.length ? "Chọn bảng giá…" : "Chưa có bảng giá — tạo mới"}
                    options={tables.map((t) => ({ value: t.id, label: t.name }))}
                  />
                </CtField>
              </div>
              <CtButton size="sm" onClick={() => table && setEditing(table)} disabled={!table}>
                <Pencil className="h-3.5 w-3.5" /> Sửa
              </CtButton>
              <CtButton size="sm" variant="primary" onClick={() => setEditing("new")}>
                <Plus className="h-3.5 w-3.5" /> Tạo bảng giá
              </CtButton>
            </div>
            )}
            {table ? <PriceGrid cfg={table.config} options={options} /> : <p className="text-xs text-muted-foreground">Deploy cần 1 bảng giá: giá cho từng biến thể của base (× pack), mỗi ô là 1 variant Shopify.</p>}
            {problems.length > 0 && <Notice level="warn" text={problems.join(" ")} />}
          </Card>

          {aiPhoto && (
            <Card title="Ảnh khách upload">
              <CtCheckbox
                checked={customerPhoi}
                onChange={setCustomerPhoi}
                label="Phôi AI có ảnh khách"
                hint="Bật: sau khi AI vẽ ảnh khách theo style, server vẽ lại phôi (acrylic thật) có ảnh khách — trông thật hơn nhưng khách chờ thêm ~1–2 phút. Tắt: ảnh khách đặt lên ảnh phôi của version (~30–60 s). Cả 2 cách đều có loader, nút Buy More và chạy nền. Có hiệu lực sau khi bấm Deploy."
              />
              <PhoiDemo on={customerPhoi} />
              {customerPhoi && !(template.tpl?.config.versionPhoi.length ?? 0) && (
                <Notice level="warn" text="Sản phẩm chưa có phôi AI theo version trên base này — tick không có tác dụng." />
              )}
              <CtCheckbox
                checked={multiPhoto}
                disabled={multiSaving}
                onChange={async (on) => {
                  setMultiSaving(true);
                  setMultiError(null);
                  try {
                    const r = await ctApi.setMultiPhoto(product.id, on);
                    setMultiPhoto(on);
                    setBundle((b) => (b ? { ...b, product: r.product } : b));
                  } catch (e) {
                    setMultiError(e instanceof Error ? e.message : String(e));
                  } finally {
                    setMultiSaving(false);
                  }
                }}
                label="Popup nhiều ảnh"
                hint={`Bật: khách mở 1 popup chung cho cả ${photoSlots} ô ảnh — xem trước bên trái, danh sách ô bên phải, tải ảnh liên tục, AI chạy song song, không có màn chờ và nút Buy More. Lưu ngay, sản phẩm đã lên Shopify thì có hiệu lực luôn (không cần Deploy). Hợp với sản phẩm từ 3 ô ảnh.`}
              />
              {multiError && <Notice level="warn" text={multiError} />}
            </Card>
          )}

          <Card title="Nút tải ảnh cho khách">
            <CtCheckbox
              checked={photo.enabled}
              onChange={(enabled) => setPhoto({ ...photo, enabled })}
              label="Hiện nút cho khách tải ảnh lên trên trang Shopify"
              hint="Dùng cho sản phẩm thường (không có ô ảnh trong artwork): khách tải ảnh lên, ảnh giữ nguyên, không AI, không vẽ lên xem trước — link ảnh nằm trong đơn hàng, designer làm file in tay. Có hiệu lực từ lần deploy sau."
            />
            {photo.enabled && (
              <div className="grid gap-3 sm:grid-cols-2">
                <CtField label="Tên nút (khách thấy, tiếng Anh)">
                  <CtInput value={photo.label} onChange={(e) => setPhoto({ ...photo, label: e.target.value })} placeholder="Your pet's photo" />
                </CtField>
                <CtField label={`Số ảnh tối đa khách được tải (1–${CT_CUSTOMER_PHOTO_MAX})`}>
                  <CtInput type="number" min={1} max={CT_CUSTOMER_PHOTO_MAX} value={photo.maxPhotos} onChange={(e) => setPhoto({ ...photo, maxPhotos: Math.min(CT_CUSTOMER_PHOTO_MAX, Math.max(1, Math.round(Number(e.target.value) || 1))) })} />
                </CtField>
                <div className="flex items-end pb-1">
                  <CtCheckbox checked={photo.exact} onChange={(exact) => setPhoto({ ...photo, exact, required: exact || photo.required })} label="Phải tải đúng đủ số ảnh này mới Add to cart được" />
                </div>
                <div className="flex items-end pb-1">
                  <CtCheckbox checked={photo.required} onChange={(required) => setPhoto({ ...photo, required })} label="Bắt buộc tải ảnh mới Add to cart được" />
                </div>
              </div>
            )}
          </Card>

          <Card title="Ô ghi chú cho khách">
            <CtCheckbox
              checked={note.enabled}
              onChange={(enabled) => setNote({ ...note, enabled })}
              label="Hiện ô cho khách gõ ghi chú trên trang Shopify"
              hint="Khách gõ gì thì nằm trong đơn hàng, dưới tên sản phẩm. Không in lên sản phẩm — muốn in tên / lời chúc thì thêm lớp chữ cho khách gõ trong artwork. Có hiệu lực từ lần deploy sau."
            />
            {note.enabled && (
              <div className="grid gap-3 sm:grid-cols-2">
                <CtField label="Tên ô (khách thấy, tiếng Anh)">
                  <CtInput value={note.label} onChange={(e) => setNote({ ...note, label: e.target.value })} placeholder="Gift message" />
                </CtField>
                <CtField label="Chữ mờ gợi ý trong ô">
                  <CtInput value={note.placeholder} onChange={(e) => setNote({ ...note, placeholder: e.target.value })} placeholder="e.g. Happy birthday Mom!" />
                </CtField>
                <CtField label="Số ký tự tối đa">
                  <CtInput type="number" min={1} max={2000} value={note.maxChars} onChange={(e) => setNote({ ...note, maxChars: Number(e.target.value) || 1 })} />
                </CtField>
                <div className="flex items-end pb-1">
                  <CtCheckbox checked={note.required} onChange={(required) => setNote({ ...note, required })} label="Bắt buộc gõ mới Add to cart được" />
                </div>
              </div>
            )}
          </Card>

          {/* Customer options */}
          <Card title="Option cho khách (kiểm tra trước deploy)">
            {template.error && <Notice level="warn" text={template.error} />}
            {audit && (
              <>
                <div className="space-y-2">
                  {audit.versions.map((v, i) => (
                    <div key={i} className="rounded-md border p-2 text-xs">
                      <div className="mb-1 font-medium">
                        {audit.versions.length > 1 ? `Version “${v.name}”` : "Trang sản phẩm"}
                      </div>
                      {v.fields.length ? (
                        <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
                          {v.fields.map((f, k) => (
                            <li key={k}>{f}</li>
                          ))}
                        </ul>
                      ) : (
                        <div className="text-muted-foreground">Không có trường cho khách.</div>
                      )}
                    </div>
                  ))}
                </div>
                {/* Only what needs a look before deploying (the ok / info lines were noise, 2026-11-03). */}
                {audit.lines.some((l) => l.level === "warn") && (
                  <div className="space-y-1">
                    {audit.lines
                      .filter((l) => l.level === "warn")
                      .map((l, i) => (
                        <Notice key={i} level={l.level} text={l.text} />
                      ))}
                  </div>
                )}
              </>
            )}
          </Card>
        </div>
      </main>

      {editing && (
        <PriceTableEditor
          table={editing === "new" ? null : editing}
          options={base?.config.options}
          defaultName={base?.name}
          onClose={() => setEditing(null)}
          onSaved={(t) => {
            setTables((list) => [t, ...list.filter((x) => x.id !== t.id)]);
            setTableId(t.id);
            setEditing(null);
          }}
          onDeleted={(id) => {
            setTables((list) => list.filter((x) => x.id !== id));
            if (tableId === id) setTableId("");
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function priceFacts(t: CtPriceTable, options: CtBaseOption[]): string {
  const cells = priceCells(t.config, options).filter((c) => !c.missing);
  const lo = Math.min(...cells.map((c) => c.unit));
  const hi = Math.max(...cells.map((c) => c.unit));
  const parts = shopifyOptions(t.config, options).map((o) => `${o.name}: ${o.values.join(", ")}${o.pack ? " (each piece a different design)" : ""}`);
  return `${parts.join("; ")}${parts.length ? "; " : ""}${cells.length ? `${formatUsd(lo)}–${formatUsd(hi)} per piece` : "no price"}`;
}

/**
 * Collections: pick from the shop's list (or make one); each becomes a badge. Click a badge = the breadcrumb's
 * collection on the product page (★). Smart collections fill themselves by rules, so they can't be picked.
 */
/** A smart collection's rules in short: "tag family", "type Ornament / Christmas Ornament". */
function ruleText(c: CtShopifyCollection): string {
  const eq = c.rules.filter((r) => r.relation === "EQUALS");
  if (!eq.length) return "theo luật";
  const col = (r: CtShopifyCollectionRule) => (r.column === "TAG" ? "tag" : r.column === "TYPE" ? "loại" : r.column.toLowerCase());
  return `${col(eq[0])} ${eq.map((r) => r.condition).join(c.disjunctive ? " / " : " + ")}`;
}

function CollectionPicker({
  store,
  collections,
  picked,
  primary,
  onChange,
  onCreated,
}: {
  /** The product's store: a new collection is made there. */
  store?: string;
  collections: CtShopifyCollection[];
  picked: string[];
  primary: string | null;
  onChange: (ids: string[], primary: string | null) => void;
  onCreated: (c: CtShopifyCollection) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const byId = new Map(collections.map((c) => [c.id, c]));
  const first = primary && picked.includes(primary) ? primary : (picked[0] ?? null);
  const add = (id: string) => {
    if (!id || picked.includes(id)) return;
    onChange([...picked, id], first ?? id);
  };
  const create = async () => {
    const t = name.trim();
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      const c = await ctApi.createCollection(t, store);
      onCreated(c);
      add(c.id);
      setName("");
      setCreating(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Không tạo được collection");
    } finally {
      setBusy(false);
    }
  };
  return (
    <CtField
      label="Collections"
      hint="Bấm 1 badge để chọn collection hiện trên breadcrumb (★). Collection tự động: deploy tự gắn tag / loại sản phẩm theo luật của nó. Tạo mới chỉ khi không có cái nào hợp — trùng tên thì dùng lại cái cũ."
    >
      <div className="flex items-center gap-2">
        <div className="flex-1">
          <CtSelect
            value=""
            onChange={add}
            ariaLabel="Thêm vào collection"
            placeholder={collections.length ? "Thêm vào collection…" : "Store chưa có collection — tạo mới"}
            options={collections.filter((c) => !picked.includes(c.id)).map((c) => ({ value: c.id, label: c.smart ? `${c.title} (tự động — ${ruleText(c)})` : c.title }))}
          />
        </div>
        <CtButton size="sm" variant="outline" onClick={() => setCreating((v) => !v)}>
          <Plus className="h-3.5 w-3.5" /> Tạo collection
        </CtButton>
      </div>
      {creating && (
        <div className="flex items-center gap-2">
          <CtInput className="h-8" value={name} onChange={(e) => setName(e.target.value)} placeholder="vd. Christmas Ornaments" autoFocus onKeyDown={(e) => e.key === "Enter" && void create()} />
          <CtButton size="sm" variant="primary" onClick={() => void create()} disabled={busy || !name.trim()}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Tạo
          </CtButton>
        </div>
      )}
      {error && <div className="text-[11px] text-destructive">{error}</div>}
      {picked.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {picked.map((id) => {
            const c = byId.get(id);
            const star = id === first;
            return (
              <span
                key={id}
                className={cx(
                  "inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-xs",
                  star ? "border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300" : "hover:bg-accent",
                )}
                title={star ? "Đang hiện trên breadcrumb" : "Bấm để hiện collection này trên breadcrumb"}
                onClick={() => onChange(picked, id)}
              >
                {star && <Star className="h-3 w-3 fill-current" />}
                {c?.title ?? "(collection đã xoá)"}
                <button
                  className="-my-1 -mr-1.5 rounded-full p-1.5 hover:bg-black/10"
                  aria-label="Bỏ collection"
                  onClick={(e) => {
                    e.stopPropagation();
                    const rest = picked.filter((x) => x !== id);
                    onChange(rest, star ? (rest[0] ?? null) : first);
                  }}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            );
          })}
        </div>
      )}
    </CtField>
  );
}

/**
 * The two ways side by side (asked 2026-11-10): one cat photo, Santa Hat, on product 6aeef97e "Dog In Red Christmas
 * Truck", rendered by the live store page (Playwright) — static pictures in public/ct-guide, never made again.
 */
const PHOI_DEMO = {
  photo: "/ct-guide/phoi-demo-photo.jpg",
  off: { src: "/ct-guide/phoi-demo-off.jpg", label: "Không tick", note: "Ảnh khách đặt lên phôi · ~30–60 s" },
  on: { src: "/ct-guide/phoi-demo-on.jpg", label: "Tick", note: "Phôi vẽ lại có ảnh khách · thêm ~1–2 phút" },
} as const;

function PhoiDemo({ on }: { on: boolean }) {
  return (
    <div className="grid grid-cols-[minmax(0,0.6fr)_minmax(0,1fr)_minmax(0,1fr)] gap-2">
      <figure className="space-y-1">
        <img src={PHOI_DEMO.photo} alt="Ảnh khách upload" className="aspect-square w-full rounded-md border object-cover" />
        <figcaption className="text-center text-[10px] text-muted-foreground">Ảnh khách upload</figcaption>
      </figure>
      {([PHOI_DEMO.off, PHOI_DEMO.on] as const).map((d, i) => {
        const picked = (i === 1) === on;
        return (
          <figure key={d.src} className="space-y-1">
            <img src={d.src} alt={d.label} className={cx("aspect-square w-full rounded-md border object-cover", picked ? "border-sky-500 ring-2 ring-sky-500" : "opacity-60")} />
            <figcaption className="text-center text-[10px] leading-tight">
              <span className={cx("font-medium", picked ? "text-sky-700 dark:text-sky-400" : "text-foreground")}>{d.label}</span>
              <span className="block text-muted-foreground">{d.note}</span>
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}

function Card({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4">
      <div>
        <h2 className="text-sm font-semibold">{title}</h2>
        {hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function Notice({ level, text }: { level: CtAuditLevel | "error"; text: string }) {
  const Icon = level === "ok" ? CheckCircle2 : level === "info" ? Info : AlertTriangle;
  return (
    <div
      className={cx(
        "flex items-start gap-1.5 rounded-md px-2 py-1.5 text-xs",
        level === "ok" && "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
        level === "info" && "bg-sky-500/10 text-sky-700 dark:text-sky-400",
        level === "warn" && "bg-amber-500/10 text-amber-700 dark:text-amber-400",
        level === "error" && "bg-destructive/10 text-destructive",
      )}
    >
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{text}</span>
    </div>
  );
}

function ResultBox({ error, result }: { error: string | null; result: CtDeployResponse | null }) {
  if (error) return <Notice level="error" text={error} />;
  if (!result) return null;
  return (
    <div className="space-y-2 rounded-xl border border-emerald-500/50 bg-emerald-500/10 p-3 text-sm">
      <div className="flex items-center gap-2 font-medium text-emerald-700 dark:text-emerald-400">
        <Check className="h-4 w-4" /> Đã deploy: template v{result.publish.version} · Shopify {result.shopify.status.toLowerCase()}
      </div>
      <div className="flex flex-wrap gap-2">
        <a href={result.shopify.adminUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md border bg-background px-2.5 py-1 text-xs hover:bg-accent">
          <ExternalLink className="h-3.5 w-3.5" /> Shopify admin
        </a>
        <a href={result.shopify.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md border bg-background px-2.5 py-1 text-xs hover:bg-accent">
          <ExternalLink className="h-3.5 w-3.5" /> Trang sản phẩm
        </a>
        {result.previewUrl && (
          <a href={result.previewUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md border bg-background px-2.5 py-1 text-xs hover:bg-accent">
            <ExternalLink className="h-3.5 w-3.5" /> Xem trước (qua mật khẩu store)
          </a>
        )}
      </div>
      {result.warnings.map((w, i) => (
        <Notice key={i} level="warn" text={w} />
      ))}
    </div>
  );
}

