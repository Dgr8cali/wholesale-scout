import { protectedResourceMetadata } from "@/lib/server/mcpAuth";
import { json, preflight } from "@/lib/server/mcpHttp";

/** RFC 9728: the MCP endpoint's protected-resource metadata (where to get a token, which scopes). */
export const GET = () => json(protectedResourceMetadata());
export const OPTIONS = preflight;
