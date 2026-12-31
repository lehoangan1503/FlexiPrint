"use client";

/**
 * «Giỏ hàng khách» (asked 2026-12-21): every storefront Add to cart of a customised product, newest first — the
 * preview the customer made, the print file, the options. Also kept for checkouts left before the email (Shopify
 * keeps nothing then). Which cart became an order is matched in Internal System (Abandoned Checkouts →
 * «Giỏ chưa có email»). Pictures open in CtLightbox (‹ › through the row's files).
 */

import { useEffect, useMemo, useState } from "react";
import { ctApi } from "../lib/api-client";
import type { CtCart } from "../types";
import { serverPrints } from "../lib/server-print";
import { CtButton, CtLightbox } from "./ui";

const day = (d: Date) => d.toISOString().slice(0, 10);

export function CartsTab() {
  const [from, setFrom] = useState(() => day(new Date(Date.now() - 6 * 86400000)));
  const [to, setTo] = useState(() => day(new Date()));
  const [carts, setCarts] = useState<CtCart[] | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<{ images: Array<{ url: string; name: string }>; index: number } | null>(null);

  const [asked, setAsked] = useState(0);
  const waiting = !!carts?.some((c) => c.print_status === "pending");

  // A file being drawn: look again until it is there.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setAsked((n) => n + 1), 10_000);
    return () => clearInterval(timer);
  }, [waiting]);

  const remake = (id: string) =>
    ctApi
      .remakeCartPrint(id)
      .then(() => (setError(""), setAsked((n) => n + 1)))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));

  useEffect(() => {
    let live = true;
    ctApi
      .listCarts({ from, to: `${to}T23:59:59.999Z` })
      .then((r) => live && (setCarts(r.carts), setError("")))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [from, to, asked]);

  const rows = useMemo(() => carts ?? [], [carts]);
  const filesOf = (c: CtCart) => [
    ...c.preview_urls.filter(Boolean).map((url, i) => ({ url, name: `Preview ${i + 1}` })),
    // Its url is known before the file is drawn.
    ...(c.print_status === "pending" || c.print_status === "failed" ? [] : c.print_urls).filter(Boolean).map((url, i) => ({ url, name: `File in ${i + 1}` })),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="mb-1 block text-muted-foreground">Từ ngày</span>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-10 rounded-md border bg-background px-2" />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-muted-foreground">Đến ngày</span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-10 rounded-md border bg-background px-2" />
        </label>
        <p className="text-sm text-muted-foreground">
          {carts ? `${rows.length} lần Add to cart` : "Đang tải…"} · Đối chiếu đã mua hay chưa: Internal System → Abandoned Checkouts → «Giỏ chưa có email».
        </p>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {carts && !rows.length && <p className="text-sm text-muted-foreground">Không có giỏ nào trong khoảng này.</p>}
      <ul className="divide-y rounded-lg border">
        {rows.map((c) => {
          const files = filesOf(c);
          const opts = c.properties.filter(([k]) => !k.startsWith("_"));
          return (
            <li key={c.id} className="flex flex-col gap-3 p-3 sm:flex-row">
              <div className="flex shrink-0 gap-2">
                {files.map((f, i) => (
                  <button key={f.url} type="button" onClick={() => setOpen({ images: files, index: i })} className="h-20 w-20 overflow-hidden rounded-md border bg-muted" title={f.name} aria-label={`Xem ${f.name}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={f.url} alt={f.name} loading="lazy" className="h-full w-full object-contain" />
                  </button>
                ))}
              </div>
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-medium">
                  {c.product_name || "(không tên)"} {c.sku && <span className="text-muted-foreground">· {c.sku}</span>}
                </p>
                <p className="text-muted-foreground">
                  {new Date(c.created_at).toLocaleString("vi-VN")} · {c.store?.name ?? c.store_id ?? "—"}
                </p>
                {c.print_status === "pending" ? (
                  <p className="mt-1">Đang tạo file in…</p>
                ) : c.print_status === "failed" || !c.print_urls.some(Boolean) ? (
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <span className="font-medium text-destructive">Thiếu file in{c.print_error ? `: ${c.print_error}` : ""}</span>
                    {serverPrints(c.product_id) && (
                      <CtButton size="sm" variant="outline" onClick={() => void remake(c.id)}>
                        Tạo lại file in
                      </CtButton>
                    )}
                  </div>
                ) : null}
                {opts.length > 0 && (
                  <p className="mt-1 break-words text-muted-foreground">{opts.map(([k, v]) => `${k}: ${v}`).join(" · ")}</p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <CtLightbox images={open?.images ?? []} index={open ? open.index : null} onIndex={(i) => setOpen(i === null || !open ? null : { ...open, index: i })} />
    </div>
  );
}
