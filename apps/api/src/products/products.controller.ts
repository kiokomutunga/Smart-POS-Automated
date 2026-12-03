import { Body, Controller, Get, Headers, Inject, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { parseMoney } from "@kyapta/money";
import type { Tx } from "@kyapta/db";
import { Ctx, type RequestContext } from "../common/context.js";
import { RequirePermission } from "../common/decorators.js";
import { parseBody } from "../common/zod.js";
import { IdempotencyService } from "../tenancy/idempotency.service.js";
import { TenantDb } from "../tenancy/tenant-db.service.js";
import { ProductsService, TAX_CATEGORIES, UNITS, type ImportRow } from "./products.service.js";

const MAX_PRICE_CENTS = 100_000_000_000; // KES 1 billion, far above any real shelf price

/** Empty text boxes mean "no value". */
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
/** Excel stores barcodes and SKUs typed as digits as numbers; treat them as text. */
const asText = (v: unknown) => blankToNull(typeof v === "number" ? String(v) : v ?? null);
const sku = z.preprocess(asText,
  z.string().trim().regex(/^[A-Za-z0-9._/-]{1,40}$/, "SKU: up to 40 letters, digits, . _ / -").nullable());
const barcode = z.preprocess(asText,
  z.string().trim().regex(/^[A-Za-z0-9-]{4,32}$/, "Barcode: 4 to 32 letters or digits").nullable());
const category = z.preprocess(blankToNull, z.string().trim().max(60, "Category: up to 60 characters").nullable());
const cents = z.number().int("Price must be in whole cents").min(0, "Price cannot be negative").max(MAX_PRICE_CENTS);
const name = z.string().trim().min(2, "Enter the product name").max(160);

const ProductBody = z.object({
  name,
  sku: sku.default(null),
  barcode: barcode.default(null),
  category: category.default(null),
  unit: z.enum(UNITS).default("PCS"),
  sellingPriceCents: cents,
  costPriceCents: cents.nullable().default(null),
  taxCategory: z.enum(TAX_CATEGORIES).default("STANDARD"),
}).strict();

const ProductChangeBody = z.object({
  name: name.optional(),
  sku: sku.optional(),
  barcode: barcode.optional(),
  category: category.optional(),
  unit: z.enum(UNITS).optional(),
  sellingPriceCents: cents.optional(),
  costPriceCents: cents.nullable().optional(),
  taxCategory: z.enum(TAX_CATEGORIES).optional(),
  status: z.enum(["ACTIVE", "ARCHIVED"]).optional(),
}).strict().refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });

const ListQuery = z.object({
  q: z.string().trim().max(100).optional().transform((v) => v || undefined),
  categoryId: z.string().uuid().optional(),
  status: z.enum(["ACTIVE", "ARCHIVED", "ALL"]).default("ACTIVE"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

// ---- spreadsheet import: people type "Zero rated", "kg", "1,250.50" -------------

const TAX_WORDS: Record<string, (typeof TAX_CATEGORIES)[number]> = {
  standard: "STANDARD", vat: "STANDARD", "vat 16%": "STANDARD", "16%": "STANDARD", "16": "STANDARD", s: "STANDARD",
  "zero rated": "ZERO_RATED", "zero-rated": "ZERO_RATED", zero_rated: "ZERO_RATED", zero: "ZERO_RATED", "0%": "ZERO_RATED", "0": "ZERO_RATED", z: "ZERO_RATED",
  exempt: "EXEMPT", e: "EXEMPT",
};
const UNIT_WORDS: Record<string, (typeof UNITS)[number]> = {
  pcs: "PCS", pc: "PCS", piece: "PCS", pieces: "PCS", each: "PCS", unit: "PCS",
  kg: "KG", kgs: "KG", kilo: "KG", g: "G", gram: "G", grams: "G",
  l: "L", ltr: "L", litre: "L", liter: "L", litres: "L", ml: "ML",
  m: "M", metre: "M", meter: "M", pack: "PACK", pkt: "PACK", packet: "PACK", box: "BOX", ctn: "BOX", carton: "BOX",
  dozen: "DOZEN", doz: "DOZEN",
};

function lookupWord<T>(words: Record<string, T>, label: string) {
  return z.preprocess(blankToNull, z.union([z.string(), z.number()]).nullable()).transform((v, ctx) => {
    if (v === null) return null;
    const hit = words[String(v).trim().toLowerCase()];
    if (!hit) ctx.addIssue({ code: "custom", message: `Unknown ${label} "${v}"` });
    return hit ?? null;
  });
}

/** Excel gives numbers (230, 150.75); CSV gives text ("1,250.50", "KES 230"). */
function money(label: string) {
  return z.union([z.string(), z.number()]).transform((v, ctx) => {
    try {
      const c = typeof v === "number" ? toCents(v) : parseMoney(v);
      if (c < 0 || c > MAX_PRICE_CENTS) throw new Error();
      return c;
    } catch {
      ctx.addIssue({ code: "custom", message: `${label} "${v}" is not a valid amount` });
      return z.NEVER;
    }
  });
}

function toCents(n: number): number {
  const c = Math.round(n * 100);
  if (!Number.isFinite(n) || Math.abs(n * 100 - c) > 1e-6) throw new Error("more than 2 decimals");
  return c;
}

const ImportRowBody = z.object({
  row: z.number().int().min(1),
  name: z.union([z.string(), z.number()]).transform(String).pipe(name),
  sku: sku.optional().transform((v) => v ?? null),
  barcode: barcode.optional().transform((v) => v ?? null),
  category: category.optional().transform((v) => v ?? null),
  unit: lookupWord(UNIT_WORDS, "unit").optional().transform((v) => v ?? null),
  sellingPrice: money("Selling price"),
  costPrice: z.preprocess(blankToNull, money("Buying price").nullable()).optional().transform((v) => v ?? null),
  taxCategory: lookupWord(TAX_WORDS, "tax category").optional().transform((v) => v ?? null),
});

const ImportBody = z.object({
  dryRun: z.boolean().default(true),
  rows: z.array(z.unknown()).min(1, "The file has no product rows").max(2000, "Import at most 2,000 rows at a time"),
});

/** Checks every row's shape first, so the person sees all problems at once. */
function parseRows(raw: unknown[]): { rows: ImportRow[]; errors: { row: number; message: string }[] } {
  const rows: ImportRow[] = [];
  const errors: { row: number; message: string }[] = [];
  raw.forEach((value, i) => {
    const fallbackRow = i + 2; // row 1 is the header
    const r = ImportRowBody.safeParse(value);
    if (!r.success) {
      const row = typeof (value as { row?: unknown })?.row === "number" ? (value as { row: number }).row : fallbackRow;
      errors.push({ row, message: r.error.issues.map((x) => x.message).join("; ") });
      return;
    }
    const { sellingPrice, costPrice, ...rest } = r.data;
    rows.push({ ...rest, sellingPriceCents: sellingPrice, costPriceCents: costPrice });
  });
  return { rows, errors };
}

@Controller()
export class ProductsController {
  constructor(
    @Inject(ProductsService) private readonly products: ProductsService,
    @Inject(IdempotencyService) private readonly idem: IdempotencyService,
    @Inject(TenantDb) private readonly tdb: TenantDb,
  ) {}

  @Get("products")
  @RequirePermission("catalog.view")
  list(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.products.list(ctx, parseBody(ListQuery, query));
  }

  /** For the till: GET /products/lookup?code=6161100110017 */
  @Get("products/lookup")
  @RequirePermission("catalog.view")
  lookup(@Ctx() ctx: RequestContext, @Query("code") code = "") {
    return this.products.lookup(ctx, code.trim());
  }

  @Get("products/:id")
  @RequirePermission("catalog.view")
  get(@Ctx() ctx: RequestContext, @Param("id", ParseUUIDPipe) id: string) {
    return this.products.get(ctx, id);
  }

  @Get("product-categories")
  @RequirePermission("catalog.view")
  categories(@Ctx() ctx: RequestContext) {
    return this.products.categories(ctx);
  }

  @Post("products")
  @RequirePermission("catalog.manage")
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown, @Headers("idempotency-key") key?: string) {
    const input = parseBody(ProductBody, body);
    const { value, replayed } = await this.idem.run(ctx, key, input, (tx) => this.products.create(tx, ctx, input));
    return { ...value, replayed };
  }

  @Patch("products/:id")
  @RequirePermission("catalog.manage")
  update(@Ctx() ctx: RequestContext, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.products.update(ctx, id, parseBody(ProductChangeBody, body));
  }

  /**
   * POST /products/import { dryRun, rows }. Send dryRun: true first to preview,
   * then dryRun: false with an Idempotency-Key to save.
   */
  @Post("products/import")
  @RequirePermission("catalog.manage")
  async import(@Ctx() ctx: RequestContext, @Body() body: unknown, @Headers("idempotency-key") key?: string) {
    const input = parseBody(ImportBody, body);
    const { rows, errors } = parseRows(input.rows);
    const run = async (tx: Tx) => {
      const result = await this.products.import(tx, ctx, rows, input.dryRun || errors.length > 0);
      result.dryRun = input.dryRun;
      result.errors = [...errors, ...result.errors].sort((a, b) => a.row - b.row);
      return result;
    };
    if (input.dryRun) return this.tdb.run(ctx, run);
    return (await this.idem.run(ctx, key, input, run)).value;
  }
}