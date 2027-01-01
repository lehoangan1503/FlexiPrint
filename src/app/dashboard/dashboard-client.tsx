"use client";

import { useEffect, useState } from "react";
import { BookOpen, Box } from "lucide-react";
import type { UserProfile } from "@/types/auth";
import { UserDropdown } from "@/components/user-dropdown";
import { FirstLoginDialog } from "@/components/first-login-dialog";
import { ThemeToggle } from "@/components/theme-toggle";
import { ScrollEdgeButtons } from "@/components/scroll-edge-buttons";
import { CustomizeProductList } from "../../../customize-tool/components/product-list";
import { ImportStatus } from "../../../customize-tool/components/char/import-status";
import { LibraryTab } from "../../../customize-tool/components/library/library-tab";
import { BaseProductsTab } from "../../../customize-tool/components/base/base-products-tab";
import { ImportButton } from "../../../customize-tool/components/char/import-button";
import { StoreSwitch } from "../../../customize-tool/components/store-switch";
import { CartsTab } from "../../../customize-tool/components/carts-tab";
import { PhotoTimesTab } from "../../../customize-tool/components/photo-times-tab";

/**
 * The dashboard's tabs (asked 2026-11-07, like Teeinblue): Sản phẩm (what is sold = artwork + product base: mockups,
 * price, Shopify) · Artwork (whole designs: layers, options, khuôn, preview, print file) · Product base (the blank
 * products: variants + price, khuôn + phôi) · Thư viện (clipart sets, fonts). The tab is in the address (?tab=…).
 * The store switch (2026-11-10, migration 032): Sản phẩm + Artwork are the picked store's; Product base + Thư viện are
 * shared by every store. Giỏ hàng khách (2026-12-21): every storefront Add to cart, every store.
 * Thời gian vẽ ảnh (2027-01-02): how long each customer picture took, by image API.
 */
type DashboardTab = "products" | "artwork" | "bases" | "library" | "carts" | "photos";
const TABS: Array<[DashboardTab, string]> = [
  ["products", "Sản phẩm"],
  ["artwork", "Artwork"],
  ["bases", "Product base"],
  ["library", "Thư viện"],
  ["carts", "Giỏ hàng khách"],
  ["photos", "Thời gian vẽ ảnh"],
];
const isTab = (v: string | null): v is DashboardTab => TABS.some(([k]) => k === v);

export function DashboardClient({ profile, isSuperAdmin }: { profile: UserProfile; isSuperAdmin: boolean }) {
  const [askNickname, setAskNickname] = useState(!profile.nickname);
  const [current, setCurrent] = useState(profile);
  const [tab, setTab] = useState<DashboardTab>("products");
  /** The store the user works on — null until the server said which (the lists wait for it). */
  const [store, setStore] = useState<string | null>(null);
  // After the first paint: the address is only known in the browser.
  useEffect(() => {
    const id = setTimeout(() => {
      const q = new URLSearchParams(window.location.search);
      const t = q.get("tab");
      if (isTab(t)) setTab(t);
    }, 0);
    return () => clearTimeout(id);
  }, []);
  const pick = (t: DashboardTab) => {
    setTab(t);
    const url = new URL(window.location.href);
    url.search = t === "products" ? "" : `?tab=${t}`;
    window.history.replaceState(null, "", url);
  };
  const admin = isSuperAdmin || profile.role === "admin";

  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-20 border-b bg-card/80 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-2 px-3 sm:gap-3 sm:px-6 lg:px-8">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="" className="h-7 w-7 shrink-0" />
          <h1 className="hidden text-lg font-semibold sm:block">FlexiPrint</h1>
          <StoreSwitch onChange={(st) => setStore(st.id)} />
          <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
            <a href="/studios" className="flex h-10 min-w-10 items-center justify-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground" title="Studio 3D — cảnh Blender để chụp mockup" aria-label="Studio 3D">
              <Box className="h-4 w-4" />
              <span className="hidden sm:inline">Studio 3D</span>
            </a>
            <a href="/news" className="flex h-10 min-w-10 items-center justify-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground" title="Bài viết · hướng dẫn" aria-label="Hướng dẫn">
              <BookOpen className="h-4 w-4" />
              <span className="hidden sm:inline">Hướng dẫn</span>
            </a>
            <ImportStatus />
            <ThemeToggle />
            <UserDropdown key={current.nickname ?? ""} profile={current} isSuperAdmin={isSuperAdmin} />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-3 py-4 sm:px-6 sm:py-6 lg:px-8">
        <nav className="-mx-3 mb-6 flex gap-5 overflow-x-auto border-b px-3 [scrollbar-width:none] sm:mx-0 sm:gap-6 sm:px-0">
          {TABS.map(([k, label]) => (
            <button
              key={k}
              onClick={() => pick(k)}
              className={`-mb-px shrink-0 whitespace-nowrap border-b-2 pb-2.5 text-base font-semibold sm:text-lg ${tab === k ? "border-foreground text-foreground" : "border-transparent text-foreground/70 hover:text-foreground"}`}
            >
              {label}
            </button>
          ))}
        </nav>
        {tab === "products" ? (
          store !== null && <CustomizeProductList key={`products-${store}`} kind="product" currentUserId={profile.user_id} admin={admin} />
        ) : tab === "artwork" ? (
          store !== null && <CustomizeProductList key={`artwork-${store}`} kind="artwork" currentUserId={profile.user_id} admin={admin} actions={<ImportButton />} />
        ) : tab === "bases" ? (
          <BaseProductsTab admin={admin} />
        ) : tab === "carts" ? (
          <CartsTab />
        ) : tab === "photos" ? (
          <PhotoTimesTab />
        ) : (
          <LibraryTab currentUserId={profile.user_id} admin={admin} />
        )}
      </main>
      <ScrollEdgeButtons />
      <FirstLoginDialog
        open={askNickname}
        onComplete={(nickname) => {
          setAskNickname(false);
          if (nickname) setCurrent({ ...current, nickname });
        }}
      />
    </div>
  );
}
