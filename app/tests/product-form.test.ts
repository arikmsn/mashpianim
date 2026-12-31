import { test, describe, beforeEach } from "node:test";
import assert from "node:assert/strict";
// Type only (erased), so the fake sessionStorage below is installed before the library loads
import type { ProductFormValues } from "../src/lib/product-form.ts";

// Minimal in-memory stand-in for the browser's sessionStorage (same as client-cache.test.ts)
class FakeStorage {
  map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return Array.from(this.map.keys())[i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}
const storage = new FakeStorage();
(globalThis as unknown as { sessionStorage: FakeStorage }).sessionStorage = storage;

const { clearCache, syncCacheOwner } = await import("../src/lib/client-cache.ts");
const {
  EMPTY_PRODUCT_FORM,
  OTHER_CATEGORY,
  PRODUCT_DRAFT_KEY,
  clearProductDraft,
  isSameForm,
  readProductDraft,
  validateProductForm,
  writeProductDraft,
} = await import("../src/lib/product-form.ts");

const filled = { ...EMPTY_PRODUCT_FORM, name: "סרום ויטמין C", price: "120", briefTypes: ["אנבוקסינג"] };

beforeEach(() => {
  clearCache();
  storage.clear();
});

describe("validateProductForm (what the server would refuse, said before the request)", () => {
  test("a name and a price above zero are the minimum", () => {
    assert.equal(validateProductForm(filled), null);
    assert.match(validateProductForm({ ...filled, name: "  " }) || "", /שם המוצר/);
    assert.match(validateProductForm({ ...filled, price: "" }) || "", /גדול מ-0/);
    assert.match(validateProductForm({ ...filled, price: "0" }) || "", /גדול מ-0/, "the server's `!price` refuses 0 as 'missing'");
    assert.match(validateProductForm({ ...filled, price: "-5" }) || "", /גדול מ-0/);
    assert.match(validateProductForm({ ...filled, price: "abc" }) || "", /גדול מ-0/);
    assert.equal(validateProductForm({ ...filled, price: "0.5" }), null);
  });

  test("the other category needs its text, a digital product needs its access type", () => {
    assert.match(validateProductForm({ ...filled, category: OTHER_CATEGORY, categoryCustom: "" }) || "", /קטגוריה/);
    assert.equal(validateProductForm({ ...filled, category: OTHER_CATEGORY, categoryCustom: "מוצרי טבע" }), null);
    assert.match(validateProductForm({ ...filled, productType: "digital", digitalAccessType: "" }) || "", /סוג גישה/);
    assert.equal(validateProductForm({ ...filled, productType: "digital", digitalAccessType: "link" }), null);
    assert.match(validateProductForm({ ...filled, productType: "digital", digitalAccessType: "link", digitalAccessDurationDays: "-3" }) || "", /ימים/);
    assert.equal(validateProductForm({ ...filled, productType: "digital", digitalAccessType: "code", digitalAccessDurationDays: "30" }), null);
  });

  test("a pasted image link must be a web address; a physical product ignores the digital fields", () => {
    assert.match(validateProductForm({ ...filled, imageUrl: "not a link" }) || "", /https/);
    assert.match(validateProductForm({ ...filled, imageUrl: "http://example.com/a.jpg" }) || "", /https/, "plain http is refused");
    assert.equal(validateProductForm({ ...filled, imageUrl: "https://example.com/a.jpg" }), null);
    assert.equal(validateProductForm({ ...filled, productType: "physical", digitalAccessType: "", digitalAccessDurationDays: "-3" }), null);
  });
});

describe("isSameForm", () => {
  test("compares values only (key order, unknown keys and array contents)", () => {
    assert.equal(isSameForm(EMPTY_PRODUCT_FORM, { ...EMPTY_PRODUCT_FORM, briefTypes: [] }), true);
    assert.equal(isSameForm(filled, { ...filled }), true);
    assert.equal(isSameForm(filled, { ...filled, briefTypes: [] }), false);
    assert.equal(isSameForm(filled, { ...filled, name: "אחר" }), false);
    const reordered = Object.fromEntries(Object.entries(filled).reverse()) as unknown as ProductFormValues;
    assert.equal(isSameForm(filled, { ...reordered, extra: "ignored" } as ProductFormValues), true, "key order and unknown keys do not matter");
  });
});

describe("product draft (sessionStorage through the client cache)", () => {
  test("round-trips the form and the had-a-picture flag through sessionStorage, as after a reload", () => {
    writeProductDraft(filled, true);
    const raw = storage.getItem(`mashpian:cache:${PRODUCT_DRAFT_KEY}`);
    assert.ok(raw, "written to sessionStorage under the cache prefix");
    // A reload starts with an empty in-memory cache and only the storage copy: drop both, put the raw entry back
    clearProductDraft();
    storage.setItem(`mashpian:cache:${PRODUCT_DRAFT_KEY}`, raw!);
    const draft = readProductDraft();
    assert.ok(draft);
    assert.deepEqual(draft.form, filled);
    assert.equal(draft.hadImage, true);
    assert.ok(draft.savedAt);
  });

  test("an empty form is no draft; clearing forgets it", () => {
    writeProductDraft({ ...EMPTY_PRODUCT_FORM }, false);
    assert.equal(readProductDraft(), null);
    writeProductDraft(filled, false);
    clearProductDraft();
    assert.equal(readProductDraft(), null);
    assert.equal(storage.getItem(`mashpian:cache:${PRODUCT_DRAFT_KEY}`), null);
  });

  test("another user signing in on the same browser drops the draft with the rest of the cache (QA-01)", () => {
    syncCacheOwner("aaaaaaaa-0000-0000-0000-000000000001");
    writeProductDraft(filled, false);
    assert.ok(readProductDraft());
    syncCacheOwner("bbbbbbbb-0000-0000-0000-000000000002");
    assert.equal(readProductDraft(), null);
  });

  test("a damaged or older draft is read defensively: unknown keys dropped, wrong shapes defaulted", () => {
    storage.setItem(`mashpian:cache:${PRODUCT_DRAFT_KEY}`, JSON.stringify({ form: { name: "x", price: 120, briefTypes: "nope", productType: "weird", extra: 1 }, hadImage: "yes" }));
    const draft = readProductDraft();
    assert.ok(draft);
    assert.equal(draft.form.name, "x");
    assert.equal(draft.form.price, "", "a number is not a form value");
    assert.deepEqual(draft.form.briefTypes, []);
    assert.equal(draft.form.productType, "physical");
    assert.equal("extra" in draft.form, false);
    assert.equal(draft.hadImage, false);

    clearCache();
    storage.setItem(`mashpian:cache:${PRODUCT_DRAFT_KEY}`, "[]");
    assert.equal(readProductDraft(), null);
    clearCache();
    storage.setItem(`mashpian:cache:${PRODUCT_DRAFT_KEY}`, JSON.stringify({ form: {}, hadImage: false }));
    assert.equal(readProductDraft(), null, "nothing worth restoring");
  });
});
