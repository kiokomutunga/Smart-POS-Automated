import { Body, ConflictException, Controller, Get, Headers, Inject, Post } from "@nestjs/common";
import { branches } from "@kyapta/db";
import { asc } from "drizzle-orm";
import { z } from "zod";
import { Ctx, type RequestContext } from "../common/context.js";
import { RequirePermission } from "../common/decorators.js";
import { parseBody } from "../common/zod.js";
import { TenantDb } from "../tenancy/tenant-db.service.js";
import { AuditService } from "../tenancy/audit.service.js";
import { NumberingService } from "../tenancy/numbering.service.js";
import { IdempotencyService } from "../tenancy/idempotency.service.js";

const CreateBranch = z.object({
  code: z.string().regex(/^[A-Z0-9]{2,8}$/, "Code must be 2-8 capital letters or digits"),
  name: z.string().trim().min(2).max(120),
});

/**
 * Branches: the first real tenant-scoped resource. It shows the pattern every
 * module follows: permission check, idempotent write, change + audit row +
 * side effects in one transaction under RLS.
 */
@Controller("branches")
export class BranchesController {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(NumberingService) private readonly numbering: NumberingService,
    @Inject(IdempotencyService) private readonly idem: IdempotencyService,
  ) {}

  @Get()
  list(@Ctx() ctx: RequestContext) {
    return this.tdb.run(ctx, (tx) =>
      tx.select({ id: branches.id, code: branches.code, name: branches.name, createdAt: branches.createdAt })
        .from(branches).orderBy(asc(branches.code)));
  }

  @Post()
  @RequirePermission("branches.manage")
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown, @Headers("idempotency-key") key?: string) {
    const input = parseBody(CreateBranch, body);
    const { value, replayed } = await this.idem.run(ctx, key, input, async (tx) => {
      const [row] = await tx.insert(branches).values({ tenantId: ctx.tenantId, ...input })
        .onConflictDoNothing().returning();
      if (!row) throw new ConflictException(`Branch code ${input.code} already exists`);
      await this.numbering.createForScope(tx, ctx.tenantId, input.code);
      const out = { id: row.id, code: row.code, name: row.name, createdAt: row.createdAt.toISOString() };
      await this.audit.record(tx, ctx, { action: "branch.create", entityType: "branch", entityId: row.id, after: out });
      return out;
    });
    return { ...value, replayed };
  }
}
