import { Global, Module } from "@nestjs/common";
import { TenantDb } from "./tenant-db.service.js";
import { AuditService } from "./audit.service.js";
import { NumberingService } from "./numbering.service.js";
import { IdempotencyService } from "./idempotency.service.js";

@Global()
@Module({
  providers: [TenantDb, AuditService, NumberingService, IdempotencyService],
  exports: [TenantDb, AuditService, NumberingService, IdempotencyService],
})
export class TenancyModule {}
