"use client";

/**
 * «Thời gian vẽ ảnh» (asked 2027-01-02): every AI picture a store's customer asked for, newest first — the seconds they
 * waited, which image API drew it and which failed on the way; on top, each API's usual time. Pictures open in
 * CtLightbox. Same data as the MCP list_photo_times.
 */

import { useEffect, useMemo, useState } from "react";
import { ctApi } from "../lib/api-client";
import type { CtPhotoLogList, CtPhotoLogRow } from "../types";
import { CtButton, CtLightbox } from "./ui";

/** YYYY-MM-DD in the viewer's own time zone. */
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const sec = (ms: number | null) => (ms === null ? "—" : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} giây`);
const ROUTE: Record<string, string> = { apimart: "APIMart", openai: "OpenAI", cpa: "CPA" };
const routeName = (r: string) => ROUTE[r] ?? r;
const STATUS: Record<CtPhotoLogRow["status"], string> = { running: "Đang vẽ", done: "Xong", failed: "Lỗi", lost: "Mất do máy chủ khởi động lại" };

export function PhotoTimesTab() {
  const [from, setFrom] = useState(() => day(new Date(Date.now() - 6 * 86400000)));
  const [to, setTo] = useState(() => day(new Date()));
  const [site, setSite] = useState("");
  const [status, setStatus] = useState("");
  const [list, setList] = useState<CtPhotoLogList | null>(null);
  const [error, setError] = useState("");
  const [asked, setAsked] = useState(0);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    if (!from || !to) return;
    ctApi
      .listPhotoTimes({ from: new Date(`${from}T00:00:00`).toISOString(), to: new Date(`${to}T23:59:59.999`).toISOString() })
      .then((r) => live && (setList(r), setError("")))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [from, to, asked]);

  const sites = useMemo(() => [...new Set((list?.rows ?? []).map((r) => r.site).filter((s): s is string => !!s))].sort(), [list]);
  const rows = useMemo(() => (list?.rows ?? []).filter((r) => (!site || r.site === site) && (!status || r.status === status)), [list, site, status]);
  const images = useMemo(() => rows.filter((r) => r.photo_url).map((r) => ({ id: r.id, url: r.photo_url as string, name: `${r.sku ?? r.product_name ?? ""} · ${r.style_name ?? ""}` })), [rows]);
  const field = "h-10 rounded-md border bg-background px-2 text-foreground";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="mb-1 block text-muted-foreground">Từ ngày</span>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={field} />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-muted-foreground">Đến ngày</span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={field} />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-muted-foreground">Store</span>
          <select value={site} onChange={(e) => setSite(e.target.value)} className={field}>
            <option value="">Tất cả</option>
            {sites.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-muted-foreground">Kết quả</span>
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={field}>
            <option value="">Tất cả</option>
            {(Object.keys(STATUS) as Array<CtPhotoLogRow["status"]>).map((k) => (
              <option key={k} value={k}>
                {STATUS[k]}
              </option>
            ))}
          </select>
        </label>
        <CtButton variant="outline" onClick={() => setAsked((n) => n + 1)}>
          Tải lại
        </CtButton>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}

      {!!list?.stats.length && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.stats.map((s) => (
            <div key={`${s.route}|${s.model}`} className="rounded-lg border p-3 text-sm">
              <p className="font-medium">{routeName(s.route)}</p>
              <p className="break-words text-muted-foreground">{s.model}</p>
              <p className="mt-2 text-2xl font-semibold">{sec(s.median_ms)}</p>
              <p className="text-muted-foreground">
                thường gặp · {s.pictures} ảnh · 9/10 ảnh xong trong {sec(s.p90_ms)} · lâu nhất {sec(s.max_ms)}
              </p>
              {s.failed_tries > 0 && <p className="mt-1 font-medium text-destructive">{s.failed_tries} lần vẽ hỏng</p>}
            </div>
          ))}
        </div>
      )}

      <p className="text-sm text-muted-foreground">
        {list ? `${rows.length} ảnh` : "Đang tải…"}
        {list?.capped ? " (chỉ đọc 500 ảnh mới nhất, hãy chọn khoảng ngày ngắn hơn)" : ""} · Tính từ lúc máy chủ nhận ảnh khách đến lúc ảnh vẽ xong.
      </p>
      {list && !rows.length && <p className="text-sm text-muted-foreground">Không có ảnh nào trong khoảng này.</p>}
      {rows.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {rows.map((r) => {
            const index = images.findIndex((i) => i.id === r.id);
            return (
              <li key={r.id} className="flex gap-3 p-3">
                {index >= 0 ? (
                  <button type="button" onClick={() => setOpen(index)} className="h-16 w-16 shrink-0 overflow-hidden rounded-md border bg-muted" aria-label="Xem ảnh đã vẽ">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={images[index].url} alt="" loading="lazy" className="h-full w-full object-contain" />
                  </button>
                ) : (
                  <div className="h-16 w-16 shrink-0 rounded-md border bg-muted" />
                )}
                <div className="min-w-0 flex-1 text-sm">
                  <p className="break-words font-medium">
                    {r.product_name || "(sản phẩm đã xoá)"}
                    {r.sku && r.sku !== r.product_name && <span className="text-muted-foreground"> · {r.sku}</span>}
                  </p>
                  <p className="break-words text-muted-foreground">
                    {new Date(r.created_at).toLocaleString("vi-VN")} · {r.site ?? "không rõ store"} · {r.style_name} · {r.photos ? `${r.photos} ảnh khách` : "chỉ tên"}
                  </p>
                  <p className="mt-1 break-words">
                    {r.cached
                      ? "Ảnh đã vẽ trước đó, trả lại ngay"
                      : r.draws.map((d, i) => (
                          <span key={i} className={d.ok ? "" : "text-destructive"}>
                            {i > 0 && " → "}
                            {routeName(d.route)} {sec(d.ms)}
                            {!d.ok && ` (hỏng: ${d.error ?? "không rõ"})`}
                          </span>
                        ))}
                  </p>
                  {r.error && <p className="mt-1 break-words text-destructive">{r.error}</p>}
                </div>
                <div className="shrink-0 text-right text-sm">
                  <p className="text-base font-semibold tabular-nums">{sec(r.total_ms)}</p>
                  <p className={r.status === "failed" || r.status === "lost" ? "max-w-28 text-destructive" : "text-muted-foreground"}>{STATUS[r.status]}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <CtLightbox images={images} index={open} onIndex={setOpen} />
    </div>
  );
}
