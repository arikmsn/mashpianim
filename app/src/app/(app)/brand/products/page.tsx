"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import { Card, Badge, Button, Modal, Input, Textarea, FilePicker, useToast } from "@/components/ui";
import { PRODUCT_CATEGORIES, CUSTOM_CATEGORY_MAX, displayCategory } from "@/lib/categories";
import { BRIEF_SECTIONS, hasBriefContent, type BriefData } from "@/lib/brief";
import { clearCache, swrFetch } from "@/lib/client-cache";
import { imageUploadErrorMessage } from "@/lib/uploads";
import { describePreparedImage, prepareImageForUpload } from "@/lib/image-prep";
import {
  EMPTY_PRODUCT_FORM,
  OTHER_CATEGORY,
  clearProductDraft,
  isSameForm,
  readProductDraft,
  validateProductForm,
  writeProductDraft,
  type ProductDraft,
  type ProductFormValues,
} from "@/lib/product-form";

interface Product {
  id: string;
  name: string;
  description: string;
  price: number;
  imageUrl: string | null;
  status: "active" | "paused";
  category: string;
  categoryCustom: string | null;
  brief: string;
  briefData: BriefData | null;
  shippingPolicy: string;
  applicantsCount: number;
  createdAt: string;
  productType: "physical" | "digital";
  digitalAccessType: string | null;
  digitalAccessInstructions: string | null;
  digitalAccessDurationDays: number | null;
}

const shippingLabels: Record<string, string> = {
  free: "משלוח חינם",
  pickup: "איסוף עצמי",
};

const OTHER = OTHER_CATEGORY;
const PRODUCTS_URL = "/api/products?brand=me";
// The product form asks only for the general brief direction; the full brief has its own screen
const briefTypes = BRIEF_SECTIONS[0];

const emptyForm: ProductFormValues = EMPTY_PRODUCT_FORM;

// The form as the edit dialog opens it for an existing product (also the baseline for "has anything changed?")
function formFromProduct(product: Product): ProductFormValues {
  return {
    name: product.name,
    description: product.description,
    price: String(product.price),
    brief: product.brief || "",
    briefTypes: Array.isArray(product.briefData?.see) ? product.briefData.see : [],
    imageUrl: product.imageUrl || "",
    shippingPolicy: product.shippingPolicy,
    category: product.categoryCustom ? OTHER : product.category || "",
    categoryCustom: product.categoryCustom || "",
    productType: product.productType || "physical",
    digitalAccessType: product.digitalAccessType || "",
    digitalAccessInstructions: product.digitalAccessInstructions || "",
    digitalAccessDurationDays: product.digitalAccessDurationDays ? String(product.digitalAccessDurationDays) : "",
  };
}

function ProductsSkeleton() {
  return (
    <div className="space-y-3">
      {[1, 2, 3].map((i) => (
        <div key={i} className="bg-white rounded-2xl p-4 border border-neutral-100">
          <div className="flex gap-3">
            <div className="w-20 h-20 bg-pink-100 rounded-xl animate-pulse" />
            <div className="flex-1 space-y-2">
              <div className="h-4 bg-neutral-200 rounded-lg w-3/4 animate-pulse" />
              <div className="h-3 bg-neutral-100 rounded-lg w-1/2 animate-pulse" />
              <div className="h-3 bg-neutral-100 rounded-lg w-1/3 animate-pulse" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function mapProduct(p: Record<string, unknown>): Product {
  return {
    id: p.id as string,
    name: p.name as string,
    description: (p.description as string) || "",
    price: Number(p.price) || 0,
    imageUrl: (p.image_url as string) || null,
    status: ((p.status as string) || "active") as "active" | "paused",
    brief: (p.brief as string) || "",
    briefData: (p.brief_data as BriefData) || null,
    shippingPolicy: (p.shipping_policy as string) || "free",
    category: (p.category as string) || "",
    categoryCustom: (p.category_custom as string) || null,
    applicantsCount: (p.matched_count as number) || 0,
    createdAt: (p.created_at as string) || "",
    productType: ((p.product_type as string) || "physical") as "physical" | "digital",
    digitalAccessType: (p.digital_access_type as string) || null,
    digitalAccessInstructions: (p.digital_access_instructions as string) || null,
    digitalAccessDurationDays: (p.digital_access_duration_days as number) || null,
  };
}

export default function BrandProductsPage() {
  const router = useRouter();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  // Product awaiting the "really delete?" confirmation
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  // After a new product is saved: offer the full brief screen
  const [briefPromptFor, setBriefPromptFor] = useState<Product | null>(null);
  const { toast } = useToast();

  const [formData, setFormData] = useState<ProductFormValues>({ ...emptyForm });
  // The picture as it will be uploaded (already checked and, if needed, downscaled in the browser)
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [imageInfo, setImageInfo] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [imagePreparing, setImagePreparing] = useState(false);
  // What went wrong with the last save attempt — shown inside the dialog, next to the buttons, so a failure never
  // closes the form (owner, 2026-12-31: a business lost the form three times)
  const [formError, setFormError] = useState<string | null>(null);
  // A draft restored from an earlier attempt in this tab (failed save, dismissed dialog, page reload)
  const [restoredDraft, setRestoredDraft] = useState<ProductDraft | null>(null);
  // The last picture uploaded successfully: a retry after a failed save reuses its URL instead of uploading again
  const uploadedImage = useRef<{ file: File; url: string } | null>(null);
  // Ignores the result of an image preparation that a newer pick (or a reset) has superseded
  const imagePickSeq = useRef(0);
  // The restored draft had a picture that cannot be restored: the flag stays in the draft until a new pick or removal
  const restoredHadImage = useRef(false);

  const isDirty = !!imageFile || !isSameForm(formData, editingProduct ? formFromProduct(editingProduct) : emptyForm);

  // Draft: every change to a new product's form goes to sessionStorage while the dialog is open (edits of an
  // existing product are not drafted — they would overwrite the new-product draft); an empty form clears it
  useEffect(() => {
    if (!showAddModal || editingProduct) return;
    if (isSameForm(formData, emptyForm)) clearProductDraft();
    else writeProductDraft(formData, !!imageFile || restoredHadImage.current);
  }, [formData, imageFile, showAddModal, editingProduct]);

  // The preview's object URL is released when it is replaced or when the page goes away
  useEffect(() => () => { if (imagePreview) URL.revokeObjectURL(imagePreview); }, [imagePreview]);

  function clearImagePick() {
    setImageFile(null);
    setImagePreview(null);
    setImageInfo(null);
    setImageError(null);
    setImagePreparing(false);
    uploadedImage.current = null;
    imagePickSeq.current += 1;
    restoredHadImage.current = false;
  }

  function resetForm() {
    setFormData({ ...emptyForm, briefTypes: [] });
    clearImagePick();
    setEditingProduct(null);
    setFormError(null);
    setRestoredDraft(null);
  }

  // "+ הוספת מוצר": an unfinished draft from this tab comes back with a notice; otherwise an empty form
  function openAddModal() {
    resetForm();
    const draft = readProductDraft();
    if (draft) {
      setFormData(draft.form);
      setRestoredDraft(draft);
    }
    restoredHadImage.current = !!draft?.hadImage;
    setShowAddModal(true);
  }

  function openEditModal(product: Product) {
    resetForm();
    setFormData(formFromProduct(product));
    setEditingProduct(product);
    setShowAddModal(true);
  }

  // A changed edit has no draft to fall back on: whatever would throw it away (Escape, the X, "ביטול", the link to
  // the brief screen) asks first. A new product never asks — it keeps its draft instead.
  function confirmDiscardEdit(): boolean {
    return !(editingProduct && isDirty) || window.confirm("לסגור בלי לשמור את השינויים?");
  }

  // Closing without saving keeps a new product's draft for the next time; nothing closes while a save is running
  function dismissModal() {
    if (saving || !confirmDiscardEdit()) return;
    setShowAddModal(false);
  }

  // "נקה טופס" on the restore notice: start over and forget the draft
  function discardDraft() {
    resetForm();
    clearProductDraft();
  }

  // A picked picture is checked and downscaled right away, so a file the browser cannot read or shrink is reported
  // before "הוספת מוצר" — the form stays as it is
  async function handleImagePicked(picked: File | null) {
    clearImagePick();
    // A new pick starts clean: an earlier failed upload's message must not sit above a picture that is ready, and
    // once the user touches the picture the restored draft's "pick it again" hint is over
    setFormError(null);
    setRestoredDraft((r) => (r?.hadImage ? { ...r, hadImage: false } : r));
    if (!picked) return;
    const seq = imagePickSeq.current;
    setImagePreparing(true);
    const result = await prepareImageForUpload(picked);
    if (seq !== imagePickSeq.current) return;
    setImagePreparing(false);
    if (!result.ok) {
      setImageError(result.error);
      return;
    }
    setImageFile(result.file);
    setImagePreview(URL.createObjectURL(result.file));
    setImageInfo(describePreparedImage(result));
    setFormData((p) => ({ ...p, imageUrl: "" }));
  }

  // Uploads the prepared picture through our API route (a 413 arrives from Vercel itself, without a JSON body)
  async function uploadProductImage(file: File): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
    const fd = new FormData();
    fd.append("image", file);
    const res = await fetch("/api/products/upload-image", { method: "POST", body: fd });
    const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
    if (!res.ok || !data.url) return { ok: false, error: imageUploadErrorMessage(res.status, data.error) };
    return { ok: true, url: data.url };
  }

  // After a successful save: close and start the next product from an empty form. Only a saved *new* product forgets
  // its draft — saving an edit must not throw away a new product's draft that may be waiting for its next open
  function closeAfterSave() {
    const savedNewProduct = !editingProduct;
    setShowAddModal(false);
    resetForm();
    if (savedNewProduct) clearProductDraft();
    clearCache(PRODUCTS_URL);
  }

  // The list renders from the client cache at once and refreshes from the network (lib/client-cache.ts)
  useEffect(() => {
    swrFetch<{ products?: Record<string, unknown>[] }>(PRODUCTS_URL, (data) => {
      setProducts((data.products || []).map((p) => mapProduct(p)));
      // Cached rows end the skeleton at once; the network refresh only updates the list
      setLoading(false);
    }).finally(() => setLoading(false));
  }, []);

  // "/brand/products?add=1" opens the add form straight away (the home's "add your first product" nudge,
  // owner 2026-11-23). Read from the URL on the client, after the first paint.
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (new URLSearchParams(window.location.search).get("add") !== "1") return;
    const t = setTimeout(() => openAddModal(), 50);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleSubmit() {
    const problem = validateProductForm(formData);
    if (problem) {
      setFormError(problem);
      return;
    }
    if (imagePreparing) {
      setFormError("התמונה עדיין בהכנה — עוד רגע ואפשר לשמור");
      return;
    }

    setFormError(null);
    setSaving(true);
    try {
      let imageUrl = formData.imageUrl.trim() || null;

      // The picked picture goes up first; after a failed save the same picture is not uploaded twice
      if (imageFile) {
        if (uploadedImage.current && uploadedImage.current.file === imageFile) {
          imageUrl = uploadedImage.current.url;
        } else {
          const uploaded = await uploadProductImage(imageFile);
          if (!uploaded.ok) {
            setFormError(uploaded.error);
            return;
          }
          uploadedImage.current = { file: imageFile, url: uploaded.url };
          imageUrl = uploaded.url;
        }
      }

      const isOther = formData.category === OTHER;
      // Only "מה רואים" is edited here; the other brief sections live on the brief screen and are kept
      const existingData: BriefData = editingProduct?.briefData ? { ...editingProduct.briefData } : {};
      const briefData: BriefData = { ...existingData, see: formData.briefTypes };
      if (formData.briefTypes.length === 0) delete briefData.see;
      const body: Record<string, unknown> = {
        name: formData.name.trim(),
        description: formData.description.trim(),
        price: Number(formData.price),
        brief: formData.brief.trim() || null,
        brief_data: Object.keys(briefData).length > 0 ? briefData : null,
        image_url: imageUrl,
        shipping_policy: formData.shippingPolicy,
        // "אחר" = the general feed bucket plus the brand's own label; empty = the server picks the brand's category
        ...(isOther ? { category: "כללי", category_custom: formData.categoryCustom.trim() } : formData.category ? { category: formData.category, category_custom: null } : { category_custom: null }),
        product_type: formData.productType,
        digital_access_type: formData.productType === "digital" ? formData.digitalAccessType || null : null,
        digital_access_instructions: formData.productType === "digital" ? formData.digitalAccessInstructions.trim() || null : null,
        digital_access_duration_days: formData.productType === "digital" && formData.digitalAccessDurationDays ? Number(formData.digitalAccessDurationDays) : null,
      };

      if (editingProduct) {
        const res = await fetch(`/api/products/${editingProduct.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (res.ok) {
          toast("המוצר עודכן בהצלחה", "success");
          closeAfterSave();
          setProducts((prev) =>
            prev.map((p) =>
              p.id === editingProduct.id
                ? {
                    ...p,
                    name: body.name as string,
                    description: body.description as string,
                    price: body.price as number,
                    brief: (body.brief as string) || "",
                    briefData: (body.brief_data as BriefData) || null,
                    imageUrl: (body.image_url as string) || null,
                    shippingPolicy: body.shipping_policy as string,
                    category: (body.category as string) || p.category,
                    categoryCustom: (body.category_custom as string) || null,
                    productType: (body.product_type as "physical" | "digital") || "physical",
                    digitalAccessType: (body.digital_access_type as string) || null,
                    digitalAccessInstructions: (body.digital_access_instructions as string) || null,
                    digitalAccessDurationDays: (body.digital_access_duration_days as number) || null,
                  }
                : p
            )
          );
        } else {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          setFormError(errData.error || "שגיאה בעדכון המוצר. מה שמילאתם נשאר — נסו שוב");
        }
      } else {
        const res = await fetch("/api/products", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (res.ok) {
          const data = await res.json();
          const createdAt = new Date().toISOString();
          const created: Product = {
            id: data.product?.id || `local-${createdAt}`,
            name: body.name as string,
            description: body.description as string,
            price: body.price as number,
            imageUrl: body.image_url as string | null,
            status: "active",
            brief: (body.brief as string) || "",
            briefData: (body.brief_data as BriefData) || null,
            shippingPolicy: body.shipping_policy as string,
            category: (data.product?.category as string) || (body.category as string) || "",
            categoryCustom: (data.product?.category_custom as string) || (body.category_custom as string) || null,
            applicantsCount: 0,
            createdAt,
            productType: (body.product_type as "physical" | "digital") || "physical",
            digitalAccessType: (body.digital_access_type as string) || null,
            digitalAccessInstructions: (body.digital_access_instructions as string) || null,
            digitalAccessDurationDays: (body.digital_access_duration_days as number) || null,
          };
          toast("המוצר נוסף בהצלחה!", "success");
          closeAfterSave();
          setProducts((prev) => [created, ...prev]);
          if (data.product?.id) setBriefPromptFor(created);
        } else {
          const errData = (await res.json().catch(() => ({}))) as { error?: string };
          setFormError(errData.error || "שגיאה בהוספת המוצר. מה שמילאתם נשאר — נסו שוב");
        }
      }
    } catch {
      setFormError("השמירה נכשלה (בעיית רשת?). מה שמילאתם נשאר — נסו שוב");
    } finally {
      // Only the saving flag: the dialog and its content stay until the save succeeds or the user closes it
      setSaving(false);
    }
  }

  async function toggleStatus(product: Product) {
    const newStatus = product.status === "active" ? "paused" : "active";
    try {
      const res = await fetch(`/api/products/${product.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      if (res.ok) {
        clearCache(PRODUCTS_URL);
        setProducts((prev) =>
          prev.map((p) => (p.id === product.id ? { ...p, status: newStatus } : p))
        );
        toast(newStatus === "active" ? "המוצר הופעל — מופיע שוב ליוצרים" : "המוצר הושהה — לא מוצג ליוצרים עד להפעלה", "success");
      } else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        toast(data.error || "שגיאה בעדכון הסטטוס", "error");
      }
    } catch {
      toast("שגיאה בעדכון הסטטוס", "error");
    }
  }

  async function deleteProduct(product: Product) {
    setDeleting(true);
    try {
      const res = await fetch(`/api/products/${product.id}`, { method: "DELETE" });
      if (res.ok) {
        clearCache(PRODUCTS_URL);
        setProducts((prev) => prev.filter((p) => p.id !== product.id));
        toast("המוצר נמחק", "success");
        setDeleteTarget(null);
      } else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        toast(data.error || "שגיאה במחיקה", "error");
      }
    } catch {
      toast("שגיאה במחיקה", "error");
    } finally {
      setDeleting(false);
    }
  }

  const placeholderColors = [
    "from-pink-200 to-rose-300",
    "from-purple-200 to-indigo-300",
    "from-amber-200 to-orange-300",
    "from-emerald-200 to-teal-300",
    "from-blue-200 to-cyan-300",
  ];

  return (
    <main className="min-h-screen bg-background pb-20">
      <header className="sticky top-0 z-30 bg-white/80 backdrop-blur-xl border-b border-neutral-100">
        <div className="max-w-2xl mx-auto px-4 py-4 flex items-center justify-between">
          <h1 className="text-2xl font-bold">המוצרים שלי</h1>
          <Button size="sm" onClick={openAddModal}>
            + הוספת מוצר
          </Button>
        </div>
      </header>

      <div className="max-w-2xl mx-auto px-4 py-4">
        {loading ? (
          <ProductsSkeleton />
        ) : products.length === 0 ? (
          <div className="text-center py-16 text-neutral-400">
            <span className="text-5xl block mb-4">📦</span>
            <p className="text-lg font-medium mb-2">אין מוצרים עדיין</p>
            <p className="text-sm mb-6">הוסיפו את המוצר הראשון שלכם ויוצרי תוכן ישלחו בקשות</p>
            <Button onClick={openAddModal}>+ הוספת מוצר ראשון</Button>
          </div>
        ) : (
          <div className="space-y-3">
            <AnimatePresence>
              {products.map((product, i) => {
                const colorIdx = i % placeholderColors.length;
                const hasBrief = hasBriefContent(product.briefData, product.brief);
                return (
                  <motion.div
                    key={product.id}
                    layout
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.95 }}
                    transition={{ delay: i * 0.05 }}
                  >
                    <Card padding="none" className="overflow-hidden">
                      <div className="flex">
                        {product.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={product.imageUrl}
                            alt={product.name}
                            className="w-24 h-24 object-cover"
                          />
                        ) : (
                          <div className={`w-24 h-24 bg-gradient-to-br ${placeholderColors[colorIdx]} flex items-center justify-center shrink-0`}>
                            <span className="text-3xl opacity-50">📦</span>
                          </div>
                        )}
                        <div className="flex-1 p-3 min-w-0">
                          <div className="flex items-start justify-between gap-2 mb-1">
                            <h3 className="font-bold text-sm truncate">{product.name}</h3>
                            <Badge
                              variant={product.status === "active" ? "success" : "default"}
                              size="sm"
                            >
                              {product.status === "active" ? "פעיל" : "מושהה"}
                            </Badge>
                          </div>
                          <div className="flex items-center gap-3 text-xs text-neutral-400 mb-2 flex-wrap">
                            <span>שווי ₪{product.price}</span>
                            {product.applicantsCount > 0 && <span>🎬 {product.applicantsCount} {product.applicantsCount === 1 ? "חיבור" : "חיבורים"}</span>}
                            <span>{product.productType === "digital" ? "📱 דיגיטלי" : shippingLabels[product.shippingPolicy] || product.shippingPolicy}</span>
                            {displayCategory(product.category, product.categoryCustom) && <span>🏷️ {displayCategory(product.category, product.categoryCustom)}</span>}
                          </div>
                          {/* Everyday actions on the right; pause / delete far left so a thumb never hits them by accident */}
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex gap-3">
                              <button
                                onClick={() => openEditModal(product)}
                                className="text-xs text-pink-600 font-medium"
                              >
                                עריכה
                              </button>
                              <button
                                onClick={() => router.push(`/brand/products/${product.id}/brief`)}
                                className={`text-xs font-medium ${hasBrief ? "text-pink-600" : "text-amber-600"}`}
                              >
                                {hasBrief ? "בריף" : "בריף ✎ חסר"}
                              </button>
                            </div>
                            <div className="flex gap-2.5">
                              <button
                                onClick={() => toggleStatus(product)}
                                className="text-[11px] text-neutral-400 hover:text-neutral-600 font-medium"
                              >
                                {product.status === "active" ? "השהיה" : "הפעלה"}
                              </button>
                              <button
                                onClick={() => setDeleteTarget(product)}
                                className="text-[11px] text-neutral-400 hover:text-red-500 font-medium"
                              >
                                מחיקה
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    </Card>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        )}
      </div>

      <Modal open={!!deleteTarget} onClose={() => !deleting && setDeleteTarget(null)} size="sm">
        <div className="text-center space-y-4">
          <span className="text-4xl block">🗑️</span>
          <div>
            <h3 className="text-lg font-bold">למחוק את &quot;{deleteTarget?.name}&quot;?</h3>
            <p className="text-sm text-neutral-500 mt-1">
              המוצר יוסר מהפיד ולא יופיע יותר ליוצרים. חיבורים שכבר נפתחו עליו ממשיכים כרגיל.
            </p>
          </div>
          <div className="flex gap-3">
            <Button variant="danger" fullWidth loading={deleting} onClick={() => deleteTarget && deleteProduct(deleteTarget)}>
              כן, למחוק
            </Button>
            <Button variant="ghost" fullWidth disabled={deleting} onClick={() => setDeleteTarget(null)}>
              ביטול
            </Button>
          </div>
        </div>
      </Modal>

      {/* A new product is saved — the detailed brief has its own screen */}
      <Modal open={!!briefPromptFor} onClose={() => setBriefPromptFor(null)} size="sm">
        <div className="text-center space-y-4">
          <span className="text-4xl block">📝</span>
          <div>
            <h3 className="text-lg font-bold">המוצר נשמר. רוצים למלא בריף מפורט?</h3>
            <p className="text-sm text-neutral-500 mt-1">
              אורך, סגנון, מה חייב להופיע, מה לא — היוצרים רואים את זה לפני שהם שולחים לב, וזה מעלה את איכות הסרטונים.
            </p>
          </div>
          <div className="flex gap-3">
            <Button fullWidth onClick={() => { const p = briefPromptFor; setBriefPromptFor(null); if (p) router.push(`/brand/products/${p.id}/brief`); }}>
              לבריף המפורט
            </Button>
            <Button variant="ghost" fullWidth onClick={() => setBriefPromptFor(null)}>
              אחר כך
            </Button>
          </div>
        </div>
      </Modal>

      {/* A stray click outside the dialog must not throw away what was typed (closeOnBackdrop); the X, Escape and
          "ביטול" still close it, and a new product's draft waits in sessionStorage for the next opening */}
      <Modal
        open={showAddModal}
        onClose={dismissModal}
        closeOnBackdrop={!isDirty && !saving}
        title={editingProduct ? "עריכת מוצר" : "הוספת מוצר חדש"}
        size="lg"
      >
        <div className="space-y-4 max-h-[60vh] overflow-y-auto">
          {restoredDraft && (
            <div role="status" className="flex items-start justify-between gap-3 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-900">
              <span>
                שחזרנו את מה שהתחלתם למלא.
                {restoredDraft.hadImage && !imageFile ? " את התמונה צריך לבחור שוב." : ""}
              </span>
              <button type="button" onClick={discardDraft} className="shrink-0 text-xs font-medium underline">
                נקה טופס
              </button>
            </div>
          )}
          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-1">שם המוצר *</label>
            <Input
              placeholder="למשל: סרום ויטמין C"
              value={formData.name}
              onChange={(e) => setFormData((p) => ({ ...p, name: e.target.value }))}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-1">תיאור</label>
            <Textarea
              placeholder="תארו את המוצר..."
              value={formData.description}
              onChange={(e) => setFormData((p) => ({ ...p, description: e.target.value }))}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-1">שווי מוצר (₪) *</label>
            <Input
              type="number"
              min={1}
              inputMode="decimal"
              placeholder="למשל: 120"
              value={formData.price}
              onChange={(e) => setFormData((p) => ({ ...p, price: e.target.value }))}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-1">סוג מוצר</label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setFormData((p) => ({ ...p, productType: "physical" }))}
                className={`flex-1 py-2.5 rounded-xl text-sm font-medium border transition-all ${
                  formData.productType === "physical"
                    ? "bg-pink-50 border-pink-300 text-pink-600"
                    : "bg-neutral-50 border-neutral-200 text-neutral-500"
                }`}
              >
                📦 פיזי
              </button>
              <button
                type="button"
                onClick={() => setFormData((p) => ({ ...p, productType: "digital" }))}
                className={`flex-1 py-2.5 rounded-xl text-sm font-medium border transition-all ${
                  formData.productType === "digital"
                    ? "bg-pink-50 border-pink-300 text-pink-600"
                    : "bg-neutral-50 border-neutral-200 text-neutral-500"
                }`}
              >
                📱 דיגיטלי
              </button>
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-1">קטגוריה</label>
            <div className="flex flex-wrap gap-2">
              {[...PRODUCT_CATEGORIES, OTHER].map((cat) => {
                const active = formData.category === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFormData((p) => ({ ...p, category: active ? "" : cat }))}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-all ${
                      active
                        ? "bg-pink-50 border-pink-300 text-pink-600"
                        : "bg-neutral-50 border-neutral-200 text-neutral-500"
                    }`}
                  >
                    {cat === OTHER ? "✎ אחר" : cat}
                  </button>
                );
              })}
            </div>
            {formData.category === OTHER ? (
              <Input
                className="mt-2"
                placeholder="כתבו קטגוריה משלכם (למשל: מוצרי טבע)"
                value={formData.categoryCustom}
                maxLength={CUSTOM_CATEGORY_MAX}
                onChange={(e) => setFormData((p) => ({ ...p, categoryCustom: e.target.value }))}
              />
            ) : (
              <p className="text-xs text-neutral-400 mt-1">
                {formData.category ? "הקטגוריה שבה המוצר יופיע בפיד היוצרים" : "לא נבחר — המוצר יוצג תחת הקטגוריה של העסק"}
              </p>
            )}
          </div>

          {formData.productType === "physical" ? (
            <div>
              <label className="block text-sm font-medium text-neutral-700 mb-1">מדיניות משלוח</label>
              <select
                value={formData.shippingPolicy}
                onChange={(e) => setFormData((p) => ({ ...p, shippingPolicy: e.target.value }))}
                className="w-full px-4 py-2.5 rounded-xl bg-neutral-50 border border-neutral-200 text-sm outline-none focus:border-pink-300 focus:ring-2 focus:ring-pink-500/10"
              >
                <option value="free">משלוח חינם</option>
                <option value="pickup">איסוף עצמי</option>
              </select>
            </div>
          ) : (
            <>
              <div>
                <label className="block text-sm font-medium text-neutral-700 mb-1">סוג גישה דיגיטלית *</label>
                <select
                  value={formData.digitalAccessType}
                  onChange={(e) => setFormData((p) => ({ ...p, digitalAccessType: e.target.value }))}
                  className="w-full px-4 py-2.5 rounded-xl bg-neutral-50 border border-neutral-200 text-sm outline-none focus:border-pink-300 focus:ring-2 focus:ring-pink-500/10"
                >
                  <option value="">בחרו סוג...</option>
                  <option value="link">קישור (לקורס, פלטפורמה)</option>
                  <option value="code">קוד גישה / קופון</option>
                  <option value="invite">הזמנה (אימייל/טלפון)</option>
                  <option value="file">קובץ (ebook, מדריך)</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-neutral-700 mb-1">הוראות גישה</label>
                <Textarea
                  placeholder="הסבירו ליוצר איך להשתמש במוצר הדיגיטלי..."
                  value={formData.digitalAccessInstructions}
                  onChange={(e) => setFormData((p) => ({ ...p, digitalAccessInstructions: e.target.value }))}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-neutral-700 mb-1">תקופת גישה (ימים, אופציונלי)</label>
                <Input
                  type="number"
                  placeholder="למשל: 30"
                  value={formData.digitalAccessDurationDays}
                  onChange={(e) => setFormData((p) => ({ ...p, digitalAccessDurationDays: e.target.value }))}
                />
              </div>
            </>
          )}

          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-1">תמונת מוצר</label>
            <FilePicker
              accept="image/*"
              file={imageFile}
              label={imagePreparing ? "מכינים את התמונה..." : "בחירת תמונה"}
              changeLabel="החלפת תמונה"
              disabled={imagePreparing || saving}
              onChange={handleImagePicked}
            />
            {imagePreview && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={imagePreview} alt="" className="mt-2 h-20 w-20 rounded-xl object-cover border border-neutral-100" />
            )}
            {imageInfo && <p className="text-xs text-neutral-500 mt-1">{imageInfo}</p>}
            {imageError && (
              <p role="alert" className="text-xs text-danger mt-1">
                {imageError}
              </p>
            )}
            <p className="text-xs text-neutral-400 mt-1">JPG, PNG או WebP; תמונה גדולה מוקטנת אוטומטית לפני ההעלאה.</p>
            {!imageFile && !imagePreparing && (
              <div className="mt-2">
                <p className="text-xs text-neutral-400 mb-1">או הדביקו קישור לתמונה:</p>
                <Input
                  type="url"
                  placeholder="https://..."
                  value={formData.imageUrl}
                  onChange={(e) => setFormData((p) => ({ ...p, imageUrl: e.target.value }))}
                />
              </div>
            )}
          </div>

          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-1">{briefTypes.title} <span className="text-neutral-400 font-normal">(כיוון כללי לבריף)</span></label>
            <div className="flex flex-wrap gap-2">
              {briefTypes.options.map((option) => {
                const active = formData.briefTypes.includes(option);
                return (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setFormData((p) => ({
                        ...p,
                        briefTypes: active ? p.briefTypes.filter((o) => o !== option) : [...p.briefTypes, option],
                      }))
                    }
                    className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-all ${
                      active ? "bg-pink-500 border-pink-500 text-white" : "bg-neutral-50 border-neutral-200 text-neutral-500"
                    }`}
                  >
                    {option}
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-neutral-400 mt-1">
              {editingProduct ? (
                <>
                  בריף מפורט (אורך, סגנון, מה חייב להופיע) —{" "}
                  <button type="button" className="text-pink-600 font-medium" onClick={() => { if (saving || !confirmDiscardEdit()) return; setShowAddModal(false); router.push(`/brand/products/${editingProduct.id}/brief`); }}>
                    לעריכה במסך הבריף ›
                  </button>
                </>
              ) : (
                "אחרי השמירה אפשר למלא בריף מפורט במסך נפרד."
              )}
            </p>
          </div>

          <div>
            <label className="block text-sm font-medium text-neutral-700 mb-1">הערות קצרות ליוצר/ת (אופציונלי)</label>
            <Textarea
              placeholder="דגש אחד או שניים — למשל: להראות את הסוגר המגנטי"
              value={formData.brief}
              rows={2}
              onChange={(e) => setFormData((p) => ({ ...p, brief: e.target.value }))}
            />
          </div>

          {formError && (
            <p role="alert" className="text-sm text-danger bg-danger-soft border border-danger/20 rounded-xl px-3 py-2">
              {formError}
            </p>
          )}

          <div className="flex gap-3 pt-2">
            <Button fullWidth loading={saving} disabled={imagePreparing} onClick={handleSubmit}>
              {editingProduct ? "עדכון מוצר" : "הוספת מוצר"}
            </Button>
            <Button variant="ghost" fullWidth disabled={saving} onClick={dismissModal}>
              ביטול
            </Button>
          </div>
        </div>
      </Modal>
    </main>
  );
}
