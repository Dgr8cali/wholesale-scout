import { handle } from "@/lib/server/http";
import { changeLog } from "@/lib/server/adsApply";

export const GET = handle(async () => Response.json({ rows: await changeLog() }));
