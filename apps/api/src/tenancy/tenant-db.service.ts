import { Inject, Injectable } from "@nestjs/common";
import { withTenant, type Db, type Tx } from "@kyapta/db";
import { DB } from "../config.js";
import type { RequestContext } from "../common/context.js";

/**
 * The only door to tenant data. Every call opens a transaction with
 * app.tenant_id set, so PostgreSQL Row-Level Security filters every query.
 */
@Injectable()
export class TenantDb {
  constructor(@Inject(DB) private readonly db: Db) {}

  run<T>(ctx: Pick<RequestContext, "tenantId">, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(this.db, ctx.tenantId, fn);
  }

  runForTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(this.db, tenantId, fn);
  }
}
