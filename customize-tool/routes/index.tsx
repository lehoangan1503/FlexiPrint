/**
 * Page components. The host mounts them with one-line route files:
 *
 *   src/app/customize-tool/page.tsx        → export { CustomizeListPage as default }
 *   src/app/customize-tool/[id]/page.tsx   → export { CustomizeEditorPage as default }
 *   src/app/products/[id]/deploy/page.tsx  → export { CustomizeDeployPage as default }
 *
 * Kept outside src/app so the whole module moves as one folder.
 */

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { CT_CONFIG } from "../config";
import { ctSession } from "../server/supabase";
import { CustomizeProductList } from "../components/product-list";
import { CustomizeEditor } from "../components/editor/editor";
import { DeployPage } from "../components/deploy/deploy-page";
import { CharProjectView } from "../components/char/char-project";
import { ImportPage } from "../components/char/import-page";
import { ImportStatus } from "../components/char/import-status";
import { isAdmin } from "../server/ai-styles";
import { BaseProductView } from "../components/base/base-product-page";
import { GuidePage } from "../components/guide/guide-page";
import { StudiosView, StudioView } from "../components/studio/studios-page";
import { NewsArticleView, NewsList } from "../components/news/news-pages";
import { NEWS, newsArticle } from "../news";

export async function CustomizeListPage() {
  const session = await ctSession();
  if (!session) redirect(CT_CONFIG.loginPath);
  return (
    <div className="min-h-screen bg-background">
      <header className="sticky top-0 z-20 border-b bg-card/80 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-7xl items-center gap-3 px-4 sm:px-6 lg:px-8">
          <Link href={CT_CONFIG.homePath} className="rounded p-1.5 hover:bg-accent">
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <h1 className="text-lg font-semibold">Customize Tool</h1>
          <ImportStatus />
        </div>
      </header>
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <CustomizeProductList currentUserId={session.user.id} admin={await isAdmin(session)} />
      </main>
    </div>
  );
}

export async function CustomizeEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await ctSession();
  if (!session) redirect(CT_CONFIG.loginPath);
  const { id } = await params;
  // Keyed: ‹ › in the top bar moves to another product — nothing of the last one's editor state is kept.
  return <CustomizeEditor key={id} productId={id} />;
}

export async function CustomizeDeployPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await ctSession();
  if (!session) redirect(CT_CONFIG.loginPath);
  const { id } = await params;
  return <DeployPage productId={id} />;
}

/** The library is a tab of the dashboard since 2026-11-03 (components/library/library-tab.tsx): the old pages
 * (/library, /templates, the /v2 list) send there, keeping the sub-tab and the open set. */
function libraryUrl(lib?: string | null, set?: string | null): string {
  const q = new URLSearchParams({ tab: "library" });
  if (lib) q.set("lib", lib);
  if (set) q.set("set", set);
  return `${CT_CONFIG.homePath}?${q}`;
}

export async function CustomizePrintTemplatesPage() {
  // Khuôn in live in the Product base tab since 2026-11-07.
  redirect(`${CT_CONFIG.homePath}?tab=bases`);
}

export async function CustomizeLibraryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
  redirect(libraryUrl(one(q.tab), one(q.set)));
}

export async function CharListPage() {
  redirect(libraryUrl());
}

export async function CharProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await ctSession();
  if (!session) redirect(CT_CONFIG.loginPath);
  const { id } = await params;
  return <CharProjectView projectId={id} currentUserId={session.user.id} admin={await isAdmin(session)} />;
}

/** Import bộ: folders uploading, imports the server builds (asked 2026-11-02). */
export async function CharImportPage() {
  const session = await ctSession();
  if (!session) redirect(CT_CONFIG.loginPath);
  return <ImportPage />;
}

/** Product base (asked 2026-11-07): src/app/base-products/[id]/page.tsx → export { BaseProductPage as default }. */
export async function BaseProductPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await ctSession();
  if (!session) redirect(CT_CONFIG.loginPath);
  const { id } = await params;
  return <BaseProductView baseId={id} />;
}

/** Studio 3D (asked 2026-12-15): src/app/studios/page.tsx → export { StudiosPage as default }. */
export async function StudiosPage() {
  const session = await ctSession();
  if (!session) redirect(CT_CONFIG.loginPath);
  return <StudiosView />;
}

/** src/app/studios/[id]/page.tsx → export { StudioPage as default }. */
export async function StudioPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await ctSession();
  if (!session) redirect(CT_CONFIG.loginPath);
  const { id } = await params;
  return <StudioView studioId={id} />;
}

/** The team's guide (asked 2026-11-07): src/app/huong-dan/page.tsx → export { CustomizeGuidePage as default }. */
export async function CustomizeGuidePage() {
  const session = await ctSession();
  if (!session) redirect(CT_CONFIG.loginPath);
  return <GuidePage />;
}

/** Bài viết / hướng dẫn (asked 2026-11-17): src/app/news/page.tsx → export { NewsListPage as default }. */
export async function NewsListPage() {
  const session = await ctSession();
  if (!session) redirect(CT_CONFIG.loginPath);
  return <NewsList articles={NEWS} />;
}

/** src/app/news/[slug]/page.tsx → export { NewsArticlePage as default }. */
export async function NewsArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const session = await ctSession();
  if (!session) redirect(CT_CONFIG.loginPath);
  const { slug } = await params;
  const article = newsArticle(slug);
  if (!article) notFound();
  return <NewsArticleView article={article} />;
}
