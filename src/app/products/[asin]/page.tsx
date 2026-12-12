import { notFound, redirect } from "next/navigation";
import { ProductPage } from "@/components/products/ProductPage";
import { isMyProduct } from "@/lib/server/myProducts";

export const dynamic = "force-dynamic";

/**
 * A product of mine: its page. An ASIN that isn't one of mine (a product found while sourcing, as
 * the old /products/[asin] links to the wholesale analysis were) goes to its Sourced products page.
 */
export default async function Page({ params, searchParams }: { params: Promise<{ asin: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { asin: raw } = await params;
  const asin = decodeURIComponent(raw).toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(asin)) notFound();
  if (!(await isMyProduct(asin))) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(await searchParams)) for (const x of [v].flat()) if (x != null) q.append(k, x);
    redirect(`/sourced-products/${asin}${q.size ? `?${q}` : ""}`);
  }
  return <ProductPage asin={asin} />;
}
