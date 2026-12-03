import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { tenants, type Tx } from "@kyapta/db";
import { TenantDb } from "../tenancy/tenant-db.service.js";
import { AuditService } from "../tenancy/audit.service.js";
import type { RequestContext } from "../common/context.js";

export interface BusinessSettings {
  name: string;
  slug: string;
  status: string;
  currency: string;
  kraPin: string | null;
  vatRegistered: boolean;
  pricesIncludeTax: boolean;
  phone: string | null;
  email: string | null;
  address: string | null;
  receiptFooter: string | null;
  cashRoundingCents: number;
}

export type SettingsChange = Partial<Omit<BusinessSettings, "slug" | "status" | "currency">>;

/**
 * Business settings (Feature 2). One row per business: the tenants row itself,
 * which Row-Level Security already limits to the caller's own business. The
 * database only lets the app update the settings columns, never slug, status
 * or currency, so a bug here cannot change a subscription.
 */
@Injectable()
export class SettingsService {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  get(ctx: RequestContext): Promise<BusinessSettings> {
    return this.tdb.run(ctx, (tx) => this.read(tx));
  }

  update(ctx: RequestContext, change: SettingsChange): Promise<BusinessSettings> {
    return this.tdb.run(ctx, async (tx) => {
      const before = await this.read(tx);
      const next = { ...before, ...change };
      // KRA only issues VAT registration to businesses with a KRA PIN
      if (next.vatRegistered && !next.kraPin) {
        throw new BadRequestException({
          message: "Add your KRA PIN before marking the business as VAT registered",
          issues: [{ path: "kraPin", message: "Required when the business is VAT registered" }],
        });
      }
      await tx.update(tenants).set(change);
      const after = await this.read(tx);
      await this.audit.record(tx, ctx, {
        action: "settings.update", entityType: "tenant", entityId: ctx.tenantId,
        before: pick(before, Object.keys(change)), after: pick(after, Object.keys(change)),
      });
      return after;
    });
  }

  private async read(tx: Tx): Promise<BusinessSettings> {
    const [t] = await tx.select({
      name: tenants.name, slug: tenants.slug, status: tenants.status, currency: tenants.currency,
      kraPin: tenants.kraPin, vatRegistered: tenants.vatRegistered, pricesIncludeTax: tenants.pricesIncludeTax,
      phone: tenants.phone, email: tenants.email, address: tenants.address,
      receiptFooter: tenants.receiptFooter, cashRoundingCents: tenants.cashRoundingCents,
    }).from(tenants);
    if (!t) throw new Error("tenant row not visible: is the tenant context set?");
    return t;
  }
}

/** Only the fields that changed go into the audit log, so it stays readable. */
function pick<T extends object>(obj: T, keys: string[]): Partial<T> {
  return Object.fromEntries(keys.map((k) => [k, (obj as Record<string, unknown>)[k]])) as Partial<T>;
}