import "server-only";
/**
 * One way to read, write and archive any ad entity, whatever its ad type: Sponsored Products through the
 * SP v3 calls, Sponsored Brands and Display through theirs (src/lib/adsapi/sbsd.ts), both read back in
 * SP's shape. Apply now, undo and direct edits go through here.
 */
import type { AdsEntity } from "../ads/apply";
import { isSbSdEntity, sbsdArchive, sbsdList, sbsdWrite } from "../adsapi/sbsd";
import { spDelete, spList, spWrite, type ItemResult, type SpContext, type SpEntity } from "../adsapi/sp";

/**
 * The live entities by ID. SB targets can only be listed by campaign: `campaignIds` says which (without
 * them, every SB target of the account is read and the IDs picked out).
 */
export async function listEntities(ctx: SpContext, entity: AdsEntity, ids: string[], campaignIds?: string[]): Promise<Map<string, Record<string, unknown>>> {
  if (!ids.length) return new Map();
  if (!isSbSdEntity(entity)) return spList(ctx, entity as SpEntity, ids);
  if (entity === "sbTargets") return sbsdList(ctx, entity, { ids, ...(campaignIds?.length ? { campaignIds } : {}) });
  return sbsdList(ctx, entity, { ids });
}

/** Write SP-shaped bodies; `live` (the entities as read) gives an SB keyword or target update its campaign and ad group. */
export async function writeEntities(ctx: SpContext, entity: AdsEntity, method: "PUT" | "POST", bodies: Record<string, unknown>[], live?: Map<string, Record<string, unknown>>): Promise<ItemResult[]> {
  return isSbSdEntity(entity) ? sbsdWrite(ctx, entity, method, bodies, live) : spWrite(ctx, entity as SpEntity, method, bodies);
}

/** Archive by ID (how something created is taken back). */
export async function archiveEntities(ctx: SpContext, entity: AdsEntity, ids: string[]): Promise<ItemResult[]> {
  return isSbSdEntity(entity) ? sbsdArchive(ctx, entity, ids) : spDelete(ctx, entity as SpEntity, ids);
}
