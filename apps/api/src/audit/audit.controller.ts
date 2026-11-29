import { Controller, Get, Inject, Query } from "@nestjs/common";
import { auditLogs } from "@kyapta/db";
import { desc } from "drizzle-orm";
import { Ctx, type RequestContext } from "../common/context.js";
import { RequirePermission } from "../common/decorators.js";
import { TenantDb } from "../tenancy/tenant-db.service.js";
import { AuditService } from "../tenancy/audit.service.js";

@Controller("audit-logs")
@RequirePermission("audit.view")
export class AuditController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @Get()
  list(@Ctx() ctx: RequestContext, @Query("limit") limit?: string) {
    const n = Math.min(Math.max(Number(limit) || 50, 1), 200);
    return this.tdb.run(ctx, (tx) =>
      tx.select({
        seq: auditLogs.seq, occurredAt: auditLogs.occurredAt, userId: auditLogs.userId, action: auditLogs.action,
        entityType: auditLogs.entityType, entityId: auditLogs.entityId, before: auditLogs.before,
        after: auditLogs.after, reason: auditLogs.reason, ip: auditLogs.ip,
      }).from(auditLogs).orderBy(desc(auditLogs.seq)).limit(n));
  }

  /** Recomputes the hash chain; brokenAt is the first tampered entry, or null. */
  @Get("verify")
  verify(@Ctx() ctx: RequestContext) {
    return this.tdb.run(ctx, (tx) => this.audit.verify(tx));
  }
}
