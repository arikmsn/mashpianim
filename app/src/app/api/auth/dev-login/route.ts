import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { devLoginEnabled, resolveDevRole } from "@/lib/authz";
import { checkRateLimit, rateLimitedResponse, clientIp, RATE_LIMITS } from "@/lib/rate-limit";
import { setActiveRoleCookie } from "@/lib/active-role";
import { DEV_ROLE_CONFIG, signInDevAccount } from "@/lib/dev-account";

// Test-account login for non-production environments only.
// It never touches real accounts: only synthetic accounts flagged `dev_account` are created or signed in,
// the session is established server-side, and no password or secret is ever returned.
// The shared provisioning lives in lib/dev-account.ts (also used by /api/qa/agent-login).

export async function POST(request: NextRequest) {
  if (!devLoginEnabled(process.env)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const adminPhone = process.env.ADMIN_LOGIN_PHONE;
  const adminPassword = process.env.ADMIN_LOGIN_PASSWORD;
  if (!adminPhone || !adminPassword) {
    return NextResponse.json({ error: "כניסת בדיקה לא מוגדרת" }, { status: 403 });
  }

  const supabaseUrl = process.env.NEXT_SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SEC_KEY;
  if (!supabaseUrl || !supabaseServiceKey) {
    return NextResponse.json({ error: "המערכת לא מוגדרת" }, { status: 503 });
  }

  try {
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

    // Brute-force control (SEC-07): 10 attempts per IP per 15 minutes
    const limit = await checkRateLimit(supabaseAdmin, "dev-login:ip", clientIp(request.headers), RATE_LIMITS.devLoginIp);
    if (!limit.allowed) return rateLimitedResponse(limit);

    const { phone, password, role } = await request.json();
    const normalizedPhone = String(phone || "").replace(/[-\s]/g, "").replace(/^0/, "+972");

    if (normalizedPhone !== adminPhone || password !== adminPassword) {
      return NextResponse.json({ error: "מספר טלפון או סיסמה שגויים" }, { status: 401 });
    }

    if (!role) {
      return NextResponse.json({ success: true, step: "choose_role" });
    }

    const config = resolveDevRole(role, DEV_ROLE_CONFIG);
    if (!config) {
      return NextResponse.json({ error: "תפקיד לא תקין" }, { status: 400 });
    }

    const result = await signInDevAccount(supabaseAdmin, role, config);
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }

    const response = NextResponse.json({ success: true, role, redirect: result.redirect });
    setActiveRoleCookie(response, result.type);
    return response;
  } catch (err) {
    console.error("[dev-login] error:", err);
    return NextResponse.json({ error: "שגיאה בכניסת בדיקה" }, { status: 500 });
  }
}
