// The add / edit product form: its values, its validation and its draft.
//
// Owner, 2026-12-31 (STATUS item 30): a business lost the new-product form three times — the save handler wiped it
// on every failure, and a click outside the dialog wiped it too. The draft lives in the client cache (sessionStorage),
// so it survives a failed save, a dismissed dialog and a page reload, dies with the tab, and is dropped with the rest
// of the cache on every fresh login (login-client.tsx clears the cache before the new session starts) — so also when
// another user signs in on the same browser (QA-01). Pure except the three draft functions.
import { clearCache, readCache, writeCache } from "./client-cache.ts";

export const OTHER_CATEGORY = "אחר";

export interface ProductFormValues {
  name: string;
  description: string;
  price: string;
  brief: string;
  briefTypes: string[];
  imageUrl: string;
  shippingPolicy: string;
  category: string;
  categoryCustom: string;
  productType: "physical" | "digital";
  digitalAccessType: string;
  digitalAccessInstructions: string;
  digitalAccessDurationDays: string;
}

export const EMPTY_PRODUCT_FORM: ProductFormValues = {
  name: "",
  description: "",
  price: "",
  brief: "",
  briefTypes: [],
  imageUrl: "",
  shippingPolicy: "free",
  category: "",
  categoryCustom: "",
  productType: "physical",
  digitalAccessType: "",
  digitalAccessInstructions: "",
  digitalAccessDurationDays: "",
};

const FORM_KEYS = Object.keys(EMPTY_PRODUCT_FORM) as (keyof ProductFormValues)[];

// Two forms hold the same values (key order and unknown keys ignored)
export function isSameForm(a: ProductFormValues, b: ProductFormValues): boolean {
  return FORM_KEYS.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

// Hebrew message for the first problem that would make the server refuse the product, or null when it can be saved.
// The server answers "שם ומחיר חובה" (400) to a 0 price as well — this says what to fix.
export function validateProductForm(form: ProductFormValues): string | null {
  if (!form.name.trim()) return "כתבו את שם המוצר";
  const price = Number(form.price);
  if (!String(form.price).trim() || !Number.isFinite(price) || price <= 0) return "כתבו שווי מוצר גדול מ-0 (בש״ח)";
  if (form.category === OTHER_CATEGORY && !form.categoryCustom.trim()) return "כתבו את הקטגוריה האחרת או בחרו מהרשימה";
  if (form.productType === "digital" && !form.digitalAccessType) return "בחרו סוג גישה למוצר הדיגיטלי (קישור, קוד, הזמנה או קובץ)";
  if (form.productType === "digital" && form.digitalAccessDurationDays.trim() && !(Number(form.digitalAccessDurationDays) > 0)) {
    return "תקופת הגישה צריכה להיות מספר ימים חיובי, או להישאר ריקה";
  }
  // https only (the API stores the link as it is and the app serves it inside an https page); the message has no
  // "://" because an RTL paragraph would render it as "//:https"
  if (form.imageUrl.trim() && !/^https:\/\//i.test(form.imageUrl.trim())) return "קישור התמונה צריך להתחיל ב-https";
  return null;
}

// --- Draft -------------------------------------------------------------------------------------------------------

export const PRODUCT_DRAFT_KEY = "product-draft";

export interface ProductDraft {
  form: ProductFormValues;
  // The picked picture itself cannot be stored; the restore banner asks for it again
  hadImage: boolean;
  savedAt: string;
}

// Keeps only the known fields, each with the expected shape, so an older or damaged draft cannot break the form
function pickFormValues(raw: unknown): ProductFormValues {
  const form: ProductFormValues = { ...EMPTY_PRODUCT_FORM, briefTypes: [] };
  if (!raw || typeof raw !== "object") return form;
  const source = raw as Record<string, unknown>;
  for (const key of FORM_KEYS) {
    const value = source[key];
    if (key === "briefTypes") {
      if (Array.isArray(value)) form.briefTypes = value.filter((v): v is string => typeof v === "string");
    } else if (key === "productType") {
      if (value === "physical" || value === "digital") form.productType = value;
    } else if (typeof value === "string") {
      form[key] = value;
    }
  }
  return form;
}

export function readProductDraft(): ProductDraft | null {
  const raw = readCache<unknown>(PRODUCT_DRAFT_KEY);
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<ProductDraft>;
  const form = pickFormValues(candidate.form);
  const hadImage = candidate.hadImage === true;
  if (isSameForm(form, EMPTY_PRODUCT_FORM) && !hadImage) return null;
  return { form, hadImage, savedAt: typeof candidate.savedAt === "string" ? candidate.savedAt : "" };
}

export function writeProductDraft(form: ProductFormValues, hadImage: boolean): void {
  const draft: ProductDraft = { form, hadImage, savedAt: new Date().toISOString() };
  writeCache(PRODUCT_DRAFT_KEY, draft);
}

export function clearProductDraft(): void {
  clearCache(PRODUCT_DRAFT_KEY);
}
