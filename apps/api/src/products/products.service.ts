import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, count, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { productCategories, products, type Tx } from "@kyapta/db";
import { TenantDb } from "../tenancy/tenant-db.service.js";
import { AuditService } from "../tenancy/audit.service.js";
import type { RequestContext } from "../common/context.js";

export const UNITS = ["PCS", "KG", "G", "L", "ML", "M", "PACK", "BOX", "DOZEN"] as const;
export const TAX_CATEGORIES = ["STANDARD", "ZERO_RATED", "EXEMPT"] as const;
export type Unit = (typeof UNITS)[number];
export type ProductTaxCategory = (typeof TAX_CATEGORIES)[number];

export interface Product {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  unit: Unit;
  sellingPriceCents: number;
  /** only present for people with finance.view_cost */
  costPriceCents?: number | null;
  taxCategory: ProductTaxCategory;
  status: "ACTIVE" | "ARCHIVED";
  category: { id: string; name: string } | null;
  updatedAt: string;
}

export interface ProductInput {
  name: string;
  sku: string | null;
  barcode: string | null;
  category: string | null;
  unit: Unit;
  sellingPriceCents: number;
  costPriceCents: number | null;
  taxCategory: ProductTaxCategory;
}

export type ProductChange = Partial<ProductInput> & { status?: "ACTIVE" | "ARCHIVED" };

export interface ListQuery {
  q?: string;
  categoryId?: string;
  status: "ACTIVE" | "ARCHIVED" | "ALL";
  limit: number;
  offset: number;
}

/** One spreadsheet row after the controller has checked its shape. */
export interface ImportRow {
  row: number;
  name: string;
  sku: string | null;
  barcode: string | null;
  category: string | null;
  unit: Unit | null;
  sellingPriceCents: number;
  costPriceCents: number | null;
  taxCategory: ProductTaxCategory | null;
}

export interface ImportResult {
  dryRun: boolean;
  committed: boolean;
  created: number;
  updated: number;
  unchanged: number;
  errors: { row: number; message: string }[];
}

const FIELD_OF_CONSTRAINT: Record<string, { path: string; message: string }> = {
  products_name_unique: { path: "name", message: "Another product already has this name" },
  products_sku_unique: { path: "sku", message: "Another product already has this SKU" },
  products_barcode_unique: { path: "barcode", message: "Another product already has this barcode" },
};

/** Thrown inside a savepoint to undo it on purpose (dry runs, failed imports). */
const ROLLBACK = Symbol("rollback");

/**
 * The product catalog (Feature 3). Rules enforced here, not in the screen:
 *  - names, SKUs and barcodes are unique per business (the database enforces it too)
 *  - changing an existing selling price needs catalog.change_price
 *  - buying prices are hidden from, and cannot be set by, people without finance.view_cost
 *  - products are archived, never deleted, so past sales keep pointing at them
 *  - every create and change is in the audit log; price changes have their own action
 */
@Injectable()
export class ProductsService {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  list(ctx: RequestContext, query: ListQuery): Promise<{ items: Product[]; total: number }> {
    return this.tdb.run(ctx, async (tx) => {
      const filters: SQL[] = [];
      if (query.status !== "ALL") filters.push(eq(products.status, query.status));
      if (query.categoryId) filters.push(eq(products.categoryId, query.categoryId));
      if (query.q) {
        const like = `%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        filters.push(or(ilike(products.name, like), ilike(products.sku, like), eq(products.barcode, query.q))!);
      }
      const where = filters.length ? and(...filters) : undefined;
      const [{ total } = { total: 0 }] = await tx.select({ total: count() }).from(products).where(where);
      const rows = await selectProducts(tx).where(where).orderBy(asc(products.name)).limit(query.limit).offset(query.offset);
      return { items: rows.map((r) => this.view(ctx, r)), total };
    });
  }

  /** What the till calls when a barcode is scanned or a SKU typed: active products only. */
  lookup(ctx: RequestContext, code: string): Promise<Product> {
    return this.tdb.run(ctx, async (tx) => {
      const [row] = await selectProducts(tx)
        .where(and(eq(products.status, "ACTIVE"), or(eq(products.barcode, code), eq(products.sku, code))))
        .limit(1);
      if (!row) throw new NotFoundException(`No product with barcode or SKU ${code}`);
      return this.view(ctx, row);
    });
  }

  get(ctx: RequestContext, id: string): Promise<Product> {
    return this.tdb.run(ctx, async (tx) => this.view(ctx, await this.load(tx, id)));
  }

  categories(ctx: RequestContext) {
    return this.tdb.run(ctx, (tx) =>
      tx
        .select({
          id: productCategories.id,
          name: productCategories.name,
          productCount: sql<number>`count(${products.id}) filter (where ${products.status} = 'ACTIVE')`.mapWith(Number),
        })
        .from(productCategories)
        .leftJoin(products, eq(products.categoryId, productCategories.id))
        .groupBy(productCategories.id)
        .orderBy(asc(productCategories.name)),
    );
  }

  /** Runs inside the idempotency transaction, so a double-click never makes two products. */
  async create(tx: Tx, ctx: RequestContext, input: ProductInput): Promise<Product> {
    if (input.costPriceCents !== null) this.requireCostAccess(ctx);
    const categoryId = await this.categoryId(tx, ctx, input.category);
    const [created] = await unique(() =>
      tx.insert(products).values({
        tenantId: ctx.tenantId, name: input.name, sku: input.sku, barcode: input.barcode, categoryId,
        unit: input.unit, sellingPriceCents: input.sellingPriceCents, costPriceCents: input.costPriceCents,
        taxCategory: input.taxCategory,
      }).returning({ id: products.id }),
    );
    const product = this.view(ctx, await this.load(tx, created!.id));
    await this.audit.record(tx, ctx, {
      action: "product.create", entityType: "product", entityId: product.id, after: input,
    });
    return product;
  }

  update(ctx: RequestContext, id: string, change: ProductChange): Promise<Product> {
    return this.tdb.run(ctx, async (tx) => {
      const before = await this.load(tx, id);
      await this.apply(tx, ctx, before, change);
      return this.view(ctx, await this.load(tx, id));
    });
  }

  /**
   * Spreadsheet import. Each row is matched to an existing product by SKU, then
   * barcode, then name; a match is updated, anything else is created. It is all
   * or nothing: if any row fails, nothing is saved and every problem is listed.
   * A dry run does the real work and then undoes it, so the preview is exact.
   */
  async import(tx: Tx, ctx: RequestContext, rows: ImportRow[], dryRun: boolean): Promise<ImportResult> {
    const result: ImportResult = { dryRun, committed: false, created: 0, updated: 0, unchanged: 0, errors: [] };
    duplicatesInFile(rows, result.errors);
    const matched = new Map<string, number>(); // existing product id -> the row that changed it
    try {
      await tx.transaction(async (batch) => {
        for (const row of rows) {
          if (result.errors.some((e) => e.row === row.row)) continue;
          try {
            await batch.transaction(async (one) => {
              const outcome = await this.importRow(one, ctx, row, matched);
              result[outcome]++;
            });
          } catch (err) {
            result.errors.push({ row: row.row, message: messageOf(err) });
          }
        }
        if (dryRun || result.errors.length) throw ROLLBACK;
      });
      result.committed = true;
    } catch (err) {
      if (err !== ROLLBACK) throw err;
    }
    result.errors.sort((a, b) => a.row - b.row);
    return result;
  }

  private async importRow(
    tx: Tx, ctx: RequestContext, row: ImportRow, matched: Map<string, number>,
  ): Promise<"created" | "updated" | "unchanged"> {
    const match = row.sku ? eq(products.sku, row.sku) : row.barcode ? eq(products.barcode, row.barcode) : eq(products.name, row.name);
    const [existing] = await selectProducts(tx).where(match).limit(1);
    if (existing) {
      const earlier = matched.get(existing.id);
      if (earlier !== undefined) throw new Error(`Row ${earlier} already changes "${existing.name}"; one row per product`);
      matched.set(existing.id, row.row);
    }
    if (!existing) {
      await this.create(tx, ctx, {
        name: row.name, sku: row.sku, barcode: row.barcode, category: row.category, unit: row.unit ?? "PCS",
        sellingPriceCents: row.sellingPriceCents, costPriceCents: row.costPriceCents,
        taxCategory: row.taxCategory ?? "STANDARD",
      });
      return "created";
    }
    // blank optional cells mean "leave as it is", never "clear it"
    const change: ProductChange = { name: row.name, sellingPriceCents: row.sellingPriceCents };
    if (row.sku !== null) change.sku = row.sku;
    if (row.barcode !== null) change.barcode = row.barcode;
    if (row.category !== null) change.category = row.category;
    if (row.unit !== null) change.unit = row.unit;
    if (row.costPriceCents !== null) change.costPriceCents = row.costPriceCents;
    if (row.taxCategory !== null) change.taxCategory = row.taxCategory;
    return (await this.apply(tx, ctx, existing, change)) ? "updated" : "unchanged";
  }

  /** Applies a change to one product. Returns false when nothing actually differed. */
  private async apply(tx: Tx, ctx: RequestContext, before: Row, change: ProductChange): Promise<boolean> {
    const set: Partial<typeof products.$inferInsert> = {};
    const was: Record<string, unknown> = {};
    const now: Record<string, unknown> = {};
    const differs = (field: string, oldValue: unknown, newValue: unknown) => {
      if (newValue === undefined || oldValue === newValue) return false;
      was[field] = oldValue;
      now[field] = newValue;
      return true;
    };

    if (differs("name", before.name, change.name)) set.name = change.name!;
    if (differs("sku", before.sku, change.sku)) set.sku = change.sku!;
    if (differs("barcode", before.barcode, change.barcode)) set.barcode = change.barcode!;
    if (differs("unit", before.unit, change.unit)) set.unit = change.unit!;
    if (differs("taxCategory", before.taxCategory, change.taxCategory)) set.taxCategory = change.taxCategory!;
    if (differs("status", before.status, change.status)) set.status = change.status!;
    if (change.category !== undefined && (change.category ?? null)?.toLowerCase() !== before.categoryName?.toLowerCase()) {
      differs("category", before.categoryName, change.category);
      set.categoryId = await this.categoryId(tx, ctx, change.category);
    }
    if (differs("sellingPriceCents", before.sellingPriceCents, change.sellingPriceCents)) {
      if (!ctx.permissions.has("catalog.change_price")) {
        throw new ForbiddenException({
          message: "You do not have permission to change selling prices",
          issues: [{ path: "sellingPriceCents", message: "Needs the catalog.change_price permission" }],
        });
      }
      set.sellingPriceCents = change.sellingPriceCents!;
    }
    if (change.costPriceCents !== undefined) {
      this.requireCostAccess(ctx);
      if (differs("costPriceCents", before.costPriceCents, change.costPriceCents)) set.costPriceCents = change.costPriceCents;
    }

    if (Object.keys(set).length === 0) return false;
    await unique(() => tx.update(products).set(set).where(eq(products.id, before.id)));
    const priceChanged = "sellingPriceCents" in now;
    await this.audit.record(tx, ctx, {
      action: priceChanged ? "product.price_change" : "product.update",
      entityType: "product", entityId: before.id, before: was, after: now,
    });
    return true;
  }

  private requireCostAccess(ctx: RequestContext) {
    if (!ctx.permissions.has("finance.view_cost")) {
      throw new ForbiddenException({
        message: "You do not have permission to set buying prices",
        issues: [{ path: "costPriceCents", message: "Needs the finance.view_cost permission" }],
      });
    }
  }

  /** Categories are typed by name; a new name creates the category. */
  private async categoryId(tx: Tx, ctx: RequestContext, name: string | null | undefined): Promise<string | null> {
    if (!name) return null;
    const [row] = await tx
      .insert(productCategories)
      .values({ tenantId: ctx.tenantId, name })
      .onConflictDoUpdate({ target: [productCategories.tenantId, productCategories.name], set: { name: sql`${productCategories.name}` } })
      .returning({ id: productCategories.id });
    return row!.id;
  }

  private async load(tx: Tx, id: string): Promise<Row> {
    const [row] = await selectProducts(tx).where(eq(products.id, id)).limit(1);
    if (!row) throw new NotFoundException("Product not found");
    return row;
  }

  private view(ctx: RequestContext, r: Row): Product {
    const p: Product = {
      id: r.id, name: r.name, sku: r.sku, barcode: r.barcode, unit: r.unit as Unit,
      sellingPriceCents: r.sellingPriceCents, taxCategory: r.taxCategory as ProductTaxCategory,
      status: r.status as Product["status"],
      category: r.categoryId && r.categoryName ? { id: r.categoryId, name: r.categoryName } : null,
      updatedAt: r.updatedAt.toISOString(),
    };
    if (ctx.permissions.has("finance.view_cost")) p.costPriceCents = r.costPriceCents;
    return p;
  }
}

/** Products joined to their category name: what every read starts from. */
function selectProducts(tx: Tx) {
  return tx
    .select({
      id: products.id, name: products.name, sku: products.sku, barcode: products.barcode, unit: products.unit,
      sellingPriceCents: products.sellingPriceCents, costPriceCents: products.costPriceCents,
      taxCategory: products.taxCategory, status: products.status, updatedAt: products.updatedAt,
      categoryId: products.categoryId, categoryName: productCategories.name,
    })
    .from(products)
    .leftJoin(productCategories, eq(productCategories.id, products.categoryId))
    .$dynamic();
}

type Row = Awaited<ReturnType<typeof selectProducts>>[number];

/** Turns PostgreSQL unique-index errors into a 409 that names the field. */
async function unique<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    const pg = ((err as { cause?: unknown }).cause ?? err) as { code?: string; constraint?: string };
    const field = pg.code === "23505" && pg.constraint ? FIELD_OF_CONSTRAINT[pg.constraint] : undefined;
    if (field) throw new ConflictException({ message: field.message, issues: [field] });
    throw err;
  }
}

/** The same name, SKU or barcode twice in one file is a mistake; flag the later rows. */
function duplicatesInFile(rows: ImportRow[], errors: ImportResult["errors"]) {
  const seen = { name: new Map<string, number>(), sku: new Map<string, number>(), barcode: new Map<string, number>() };
  for (const row of rows) {
    for (const field of ["name", "sku", "barcode"] as const) {
      const value = row[field]?.toLowerCase();
      if (!value) continue;
      const first = seen[field].get(value);
      if (first !== undefined) {
        errors.push({ row: row.row, message: `Same ${field === "name" ? "name" : field.toUpperCase()} as row ${first}` });
        break;
      }
      seen[field].set(value, row.row);
    }
  }
}

function messageOf(err: unknown): string {
  const response = (err as { getResponse?: () => unknown }).getResponse?.();
  if (response && typeof response === "object" && "message" in response) return String(response.message);
  return err instanceof Error ? err.message : "Could not save this row";
}