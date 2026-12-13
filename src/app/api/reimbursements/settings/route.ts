import type { NextRequest } from "next/server";
import { handle } from "@/lib/server/http";
import { POLICY_URL, SETTING_LABEL } from "@/lib/reimb/checks";
import { reimbSettings, saveReimbSettings } from "@/lib/server/reimb";

/** Settings → Amazon → Reimbursements: Amazon's waiting periods and claim windows (yours to keep in step with the policy). */
export const GET = handle(async () => Response.json({ settings: await reimbSettings(), labels: SETTING_LABEL, policyUrl: POLICY_URL }));

export const PUT = handle(async (req: NextRequest) => {
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  return Response.json({ settings: await saveReimbSettings(b), labels: SETTING_LABEL, policyUrl: POLICY_URL });
});
