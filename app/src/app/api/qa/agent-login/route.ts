import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { checkRateLimit, rateLimitedResponse, clientIp, RATE_LIMITS } from "@/lib/rate-limit";
import { setActiveRoleCookie } from "@/lib/active-role";
import { DEV_ROLE_CONFIG, signInDevAccount } from "@/lib/dev-account";
import { qaAgentLoginEnabled, isPlausibleToken, safeInternalPath } from "@/lib/qa-agent";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || "https://www.mashpian.online";

// Automated-QA agent login (owner, 2026-12-27): a monitoring agent walks the business purchase
// flow on production (up to SUMIT's payment page, never a charge). Phone-OTP login is not
// automatable, so this route signs the agent into the synthetic QA BRAND account only.
//
// GET /api/qa/agent-login?token=<one-time token>&next=/brand/billing
//
// The agent mints the token itself right before the run: random 32+ chars, sha256 hash inserted
// into `qa_agent_tokens` (service role only, migration 028) with a short expiry. No standing
// secret exists anywhere.
//
// Safety:
// - One-time: the row is burned atomically on first use; expired or used tokens are 404.
// - Can only ever reach the `dev_account`-flagged QA brand account — never a real user.
// - Same per-IP rate budget as dev-login; `next` must be an internal path.
// - Kill switch: QA_AGENT_LOGIN=off makes the route a 404.
export async function GET(request: NextRequest) {
  if (!qaAgentLoginEnabled({ QA_AGENT_LOGIN: process.env.QA_AGENT_LOGIN })) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const supabaseUrl = process.env.NEXT_SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SEC_KEY;
  if (!supabaseUrl || !supabaseServiceKey) {
    return NextResponse.json({ error: "המערכת לא מוגדרת" }, { status: 503 });
  }

  try {
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

    const limit = await checkRateLimit(supabaseAdmin, "qa-agent:ip", clientIp(request.headers), RATE_LIMITS.devLoginIp);
    if (!limit.allowed) return rateLimitedResponse(limit);

    const token = request.nextUrl.searchParams.get("token");
    if (!isPlausibleToken(token)) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const tokenHash = createHash("sha256").update(token).digest("hex");

    // Burn the token atomically: only a row that is still unused and unexpired is claimed
    const { data: burned, error: burnError } = await (supabaseAdmin.from("qa_agent_tokens") as any)
      .update({ used_at: new Date().toISOString() })
      .eq("token_hash", tokenHash)
      .is("used_at", null)
      .gt("expires_at", new Date().toISOString())
      .select("id");
    if (burnError) {
      console.error("[qa-agent-login] token lookup error:", burnError.message);
      return NextResponse.json({ error: "שגיאה בבדיקת הטוקן" }, { status: 500 });
    }
    if (!burned || burned.length === 0) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    const config = DEV_ROLE_CONFIG.brand;
    const result = await signInDevAccount(supabaseAdmin, "brand", config);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    const next = safeInternalPath(request.nextUrl.searchParams.get("next"), config.redirect);
    const response = NextResponse.redirect(new URL(next, APP_URL));
    setActiveRoleCookie(response, result.type);
    return response;
  } catch (err) {
    console.error("[qa-agent-login] error:", err);
    return NextResponse.json({ error: "שגיאה בכניסת סוכן הבדיקה" }, { status: 500 });
  }
}
