import { connectedApps } from "@/lib/server/mcpAuth";
import { handle } from "@/lib/server/http";

/** Settings → Security → Connected apps: the apps you've approved (no token or hash). */
export const GET = handle(async () => Response.json({ apps: await connectedApps() }));
