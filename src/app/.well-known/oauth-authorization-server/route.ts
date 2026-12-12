import { authorizationServerMetadata } from "@/lib/server/mcpAuth";
import { json, preflight } from "@/lib/server/mcpHttp";

/** RFC 8414: the authorization server's metadata (endpoints, PKCE S256, public clients). */
export const GET = () => json(authorizationServerMetadata());
export const OPTIONS = preflight;
