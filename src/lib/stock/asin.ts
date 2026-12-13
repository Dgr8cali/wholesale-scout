/**
 * The ASIN a stock item stands for: its own `asin`, else the ASIN SP-API reports for its SKU
 * (amazon_inventory, SKU compared without case). Every view that matches stock to a product
 * (the product page, All products, the restock planner) goes through this, so they agree.
 */
export function resolveItemAsin(item: { asin: string | null; sku: string }, inv: { sku: string; asin: string | null }[]): { asin: string | null; from: "item" | "sku" | null } {
  if (item.asin) return { asin: item.asin, from: "item" };
  const sku = item.sku.trim().toUpperCase();
  const row = sku ? inv.find((r) => r.asin && r.sku.trim().toUpperCase() === sku) : undefined;
  return row?.asin ? { asin: row.asin, from: "sku" } : { asin: null, from: null };
}
