import { handle } from "@/lib/server/http";
import { myProducts } from "@/lib/server/myProducts";

export const maxDuration = 120;

/** All products: every Amazon product of mine with its listing, ads, stock, 30-day profit and alerts. Read-only. */
export const GET = handle(async () => Response.json(await myProducts()));
