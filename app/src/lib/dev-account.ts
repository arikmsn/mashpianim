import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { recordLogin } from "@/lib/login-record";

// Provisioning and server-side sign-in for the synthetic test accounts, shared by
// /api/auth/dev-login (non-production) and /api/qa/agent-login (production monitoring).
// It never touches real accounts: only accounts flagged `dev_account` in the auth
// metadata are created or signed in, and no password or secret ever leaves the server.

export interface DevRoleConfig {
  email: string;
  phone: string;
  fullName: string;
  type: "creator" | "brand";
  redirect: string;
}

export const DEV_ROLE_CONFIG: Record<string, DevRoleConfig> = {
  creator: { email: "creator@mashpian.online", phone: "+972500000001", fullName: "יוצר תוכן (בדיקה)", type: "creator", redirect: "/feed" },
  brand: { email: "brand@mashpian.online", phone: "+972500000002", fullName: "מפרסם (בדיקה)", type: "brand", redirect: "/brand" },
};

export type DevSignInResult =
  | { ok: true; dbUserId: string; type: "creator" | "brand"; redirect: string }
  | { ok: false; status: number; error: string };

export async function signInDevAccount(supabaseAdmin: SupabaseClient, role: string, config: DevRoleConfig): Promise<DevSignInResult> {
  const { data: existingUsers } = await supabaseAdmin.auth.admin.listUsers({ perPage: 200 });
  let authUser = existingUsers?.users?.find((u) => u.email === config.email);

  if (authUser && authUser.user_metadata?.dev_account !== true) {
    // Never take over an account that was not created by this endpoint
    return { ok: false, status: 409, error: "חשבון הבדיקה אינו זמין" };
  }

  // One-time password used only for the server-side sign-in below; never returned
  const oneTimePassword = crypto.randomUUID();

  if (authUser) {
    const { error } = await supabaseAdmin.auth.admin.updateUserById(authUser.id, { password: oneTimePassword });
    if (error) {
      return { ok: false, status: 500, error: "שגיאה בהכנת חשבון הבדיקה" };
    }
  } else {
    const { data: newUser, error: createError } = await supabaseAdmin.auth.admin.createUser({
      email: config.email,
      password: oneTimePassword,
      email_confirm: true,
      user_metadata: { role, dev_account: true },
    });
    if (createError || !newUser.user) {
      return { ok: false, status: 500, error: "שגיאה ביצירת חשבון הבדיקה" };
    }
    authUser = newUser.user;
  }

  // Ensure the app user row and role profile exist for the test account
  const { data: existingDbUser } = await supabaseAdmin
    .from("users")
    .select("id, type")
    .eq("auth_user_id", authUser.id)
    .maybeSingle();

  let dbUserId: string;
  if (existingDbUser) {
    dbUserId = (existingDbUser as any).id;
    if ((existingDbUser as any).type !== config.type) {
      await (supabaseAdmin.from("users") as any)
        .update({ type: config.type, full_name: config.fullName, is_active: true })
        .eq("id", dbUserId);
    }
  } else {
    const { data: newDbUser, error: insertError } = await (supabaseAdmin.from("users") as any)
      .insert({
        auth_user_id: authUser.id,
        phone: config.phone,
        email: config.email,
        full_name: config.fullName,
        type: config.type,
        is_active: true,
        onboarding_completed: true,
      })
      .select("id")
      .single();
    if (insertError) {
      console.error("[dev-account] insert user error:", insertError);
      return { ok: false, status: 500, error: "שגיאה ביצירת פרופיל הבדיקה" };
    }
    dbUserId = newDbUser.id;
  }

  if (config.type === "creator") {
    const { data: existing } = await supabaseAdmin.from("creator_profiles").select("id").eq("user_id", dbUserId).maybeSingle();
    if (!existing) {
      await (supabaseAdmin.from("creator_profiles") as any).insert({
        user_id: dbUserId,
        bio: "חשבון בדיקה ליוצר תוכן",
        categories: ["אופנה", "לייפסטייל"],
        level: "creator",
      });
    }
  } else if (config.type === "brand") {
    const { data: existing } = await supabaseAdmin.from("brand_profiles").select("id").eq("user_id", dbUserId).maybeSingle();
    if (!existing) {
      await (supabaseAdmin.from("brand_profiles") as any).insert({
        user_id: dbUserId,
        shop_name: "מותג בדיקה",
        category: "טכנולוגיה",
        categories: ["טכנולוגיה"],
        website_url: "https://example.com",
        description: "חשבון בדיקה למפרסם",
        // Same start as a real business (0 credits, see lib/credits.ts); for QA load a package from /admin/brands
        total_credits: 0,
        used_credits: 0,
      });
    }
  }

  // Establish the session on the server so the secret never leaves it
  const userClient = await createServerClient();
  const { error: signInError } = await userClient.auth.signInWithPassword({
    email: config.email,
    password: oneTimePassword,
  });
  if (signInError) {
    console.error("[dev-account] sign-in error:", signInError.message);
    return { ok: false, status: 500, error: "שגיאה בכניסה לחשבון הבדיקה" };
  }

  await recordLogin(supabaseAdmin, dbUserId);
  return { ok: true, dbUserId, type: config.type, redirect: config.redirect };
}
