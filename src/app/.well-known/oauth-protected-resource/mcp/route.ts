import { protectedResourceMetadata } from "@/lib/server/mcpAuth";
import { json, preflight } from "@/lib/server/mcpHttp";

/** RFC 9728's path-suffixed form, for /mcp. */
export const GET = () => json(protectedResourceMetadata());
export const OPTIONS = preflight;
