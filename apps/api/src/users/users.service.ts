import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { branches, hashSecret, rolePermissions, roles, sessions, userRoles, users, type Tx } from "@kyapta/db";
import { TenantDb } from "../tenancy/tenant-db.service.js";
import { AuditService } from "../tenancy/audit.service.js";
import type { RequestContext } from "../common/context.js";

const OWNER_ROLE = "Owner";

export interface StaffMember {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  status: string;
  hasPin: boolean;
  canSignInToBackOffice: boolean;
  locked: boolean;
  role: { id: string; name: string } | null;
  branch: { id: string; code: string; name: string } | null;
  createdAt: string;
}

export interface CreateStaffInput {
  fullName: string;
  email?: string;
  phone?: string;
  password?: string;
  pin?: string;
  roleId: string;
  branchId: string | null;
}

export interface UpdateStaffInput {
  fullName?: string;
  phone?: string | null;
  roleId?: string;
  branchId?: string | null;
  status?: "ACTIVE" | "DISABLED";
}


@Injectable()
export class UsersService {
  constructor(
    @Inject(TenantDb) private readonly tdb: TenantDb,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  list(ctx: RequestContext): Promise<StaffMember[]> {
    return this.tdb.run(ctx, (tx) => this.query(tx));
  }

  async listRoles(ctx: RequestContext) {
    return this.tdb.run(ctx, async (tx) => {
      const rows = await tx
        .select({ id: roles.id, name: roles.name, isSystem: roles.isSystem, code: rolePermissions.permissionCode })
        .from(roles)
        .leftJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
        .orderBy(asc(roles.name));
      const byId = new Map<string, { id: string; name: string; isSystem: boolean; permissions: string[] }>();
      for (const r of rows) {
        const role = byId.get(r.id) ?? { id: r.id, name: r.name, isSystem: r.isSystem, permissions: [] };
        if (r.code) role.permissions.push(r.code);
        byId.set(r.id, role);
      }
      return [...byId.values()].map((r) => ({
        ...r,
        permissions: r.permissions.sort(),
        // the caller may only hand out roles they could perform themselves
        assignable: r.permissions.every((p) => ctx.permissions.has(p)),
      }));
    });
  }

  async create(tx: Tx, ctx: RequestContext, input: CreateStaffInput): Promise<StaffMember> {
    await this.checkRoleAssignable(tx, ctx, input.roleId);
    await this.checkBranch(tx, input.branchId);

    const [row] = await tx
      .insert(users)
      .values({
        tenantId: ctx.tenantId,
        fullName: input.fullName,
        email: input.email ?? null,
        phone: input.phone ?? null,
        passwordHash: input.password ? await hashSecret(input.password) : null,
        pinHash: input.pin ? await hashSecret(input.pin) : null,
      })
      .onConflictDoNothing()
      .returning({ id: users.id });
    if (!row) throw new ConflictException(`Someone in this business already uses ${input.email}`);

    await tx.insert(userRoles).values({
      tenantId: ctx.tenantId, userId: row.id, roleId: input.roleId, branchId: input.branchId,
    });
    const [created] = await this.query(tx, row.id);
    // never put passwords or PINs in the audit log
    await this.audit.record(tx, ctx, { action: "user.create", entityType: "user", entityId: row.id, after: created });
    return created!;
  }

  async update(ctx: RequestContext, id: string, input: UpdateStaffInput): Promise<StaffMember> {
    return this.tdb.run(ctx, async (tx) => {
      const [before] = await this.query(tx, id);
      if (!before) throw new NotFoundException("Staff member not found");

      const isSelf = id === ctx.userId;
      if (isSelf && input.status === "DISABLED") throw new ConflictException("You cannot disable your own account");
      if (isSelf && input.roleId && input.roleId !== before.role?.id) {
        throw new ConflictException("You cannot change your own role. Ask another Owner.");
      }
      if (input.roleId) await this.checkRoleAssignable(tx, ctx, input.roleId);
      // you also need the target's current powers to change them (a manager cannot demote an Owner)
      if (before.role) await this.checkRoleAssignable(tx, ctx, before.role.id);
      if (input.branchId !== undefined) await this.checkBranch(tx, input.branchId);

      const losingOwner =
        before.role?.name === OWNER_ROLE && before.status === "ACTIVE" &&
        (input.status === "DISABLED" || (input.roleId !== undefined && input.roleId !== before.role.id));
      if (losingOwner && (await this.otherActiveOwners(tx, id)) === 0) {
        throw new ConflictException("The business must keep at least one active Owner");
      }

      const changes: Partial<typeof users.$inferInsert> = {};
      if (input.fullName !== undefined) changes.fullName = input.fullName;
      if (input.phone !== undefined) changes.phone = input.phone;
      if (input.status !== undefined) changes.status = input.status;
      if (Object.keys(changes).length) await tx.update(users).set(changes).where(eq(users.id, id));

      if (input.roleId !== undefined || input.branchId !== undefined) {
        await tx.delete(userRoles).where(eq(userRoles.userId, id));
        await tx.insert(userRoles).values({
          tenantId: ctx.tenantId,
          userId: id,
          roleId: input.roleId ?? before.role!.id,
          branchId: input.branchId !== undefined ? input.branchId : before.branch?.id ?? null,
        });
      }
      if (input.status === "DISABLED") await this.revokeSessions(tx, id);

      const [after] = await this.query(tx, id);
      await this.audit.record(tx, ctx, { action: "user.update", entityType: "user", entityId: id, before, after });
      return after!;
    });
  }

  async resetPin(ctx: RequestContext, id: string, pin: string): Promise<void> {
    await this.tdb.run(ctx, async (tx) => {
      const target = await this.mustFind(tx, id);
      if (target.role) await this.checkRoleAssignable(tx, ctx, target.role.id);
      await tx.update(users).set({ pinHash: await hashSecret(pin), failedLogins: 0, lockedUntil: null })
        .where(eq(users.id, id));
      await this.audit.record(tx, ctx, { action: "user.pin_reset", entityType: "user", entityId: id });
    });
  }

  async resetPassword(ctx: RequestContext, id: string, password: string): Promise<void> {
    await this.tdb.run(ctx, async (tx) => {
      const target = await this.mustFind(tx, id);
      if (!target.email) throw new BadRequestException("Add an email before setting a back-office password");
      if (target.role) await this.checkRoleAssignable(tx, ctx, target.role.id);
      await tx.update(users).set({ passwordHash: await hashSecret(password), failedLogins: 0, lockedUntil: null })
        .where(eq(users.id, id));
      // a new password signs the person out everywhere else
      if (id !== ctx.userId) await this.revokeSessions(tx, id);
      await this.audit.record(tx, ctx, { action: "user.password_reset", entityType: "user", entityId: id });
    });
  }

  //  helpers

  private async query(tx: Tx, id?: string): Promise<StaffMember[]> {
    const rows = await tx
      .select({
        id: users.id, fullName: users.fullName, email: users.email, phone: users.phone, status: users.status,
        pinHash: users.pinHash, passwordHash: users.passwordHash, lockedUntil: users.lockedUntil, createdAt: users.createdAt,
        roleId: roles.id, roleName: roles.name, branchId: branches.id, branchCode: branches.code, branchName: branches.name,
      })
      .from(users)
      .leftJoin(userRoles, eq(userRoles.userId, users.id))
      .leftJoin(roles, eq(roles.id, userRoles.roleId))
      .leftJoin(branches, eq(branches.id, userRoles.branchId))
      .where(id ? eq(users.id, id) : undefined)
      .orderBy(asc(users.fullName));
    const now = new Date();
    return rows.map((r) => ({
      id: r.id,
      fullName: r.fullName,
      email: r.email,
      phone: r.phone,
      status: r.status,
      hasPin: r.pinHash !== null,
      canSignInToBackOffice: r.email !== null && r.passwordHash !== null,
      locked: r.lockedUntil !== null && r.lockedUntil > now,
      role: r.roleId ? { id: r.roleId, name: r.roleName! } : null,
      branch: r.branchId ? { id: r.branchId, code: r.branchCode!, name: r.branchName! } : null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  private async mustFind(tx: Tx, id: string): Promise<StaffMember> {
    const [u] = await this.query(tx, id);
    if (!u) throw new NotFoundException("Staff member not found");
    return u;
  }

  /** You can only give (or take away) a role whose permissions you already hold. */
  private async checkRoleAssignable(tx: Tx, ctx: RequestContext, roleId: string): Promise<void> {
    const [role] = await tx.select({ id: roles.id, name: roles.name }).from(roles).where(eq(roles.id, roleId));
    if (!role) throw new BadRequestException("That role does not exist");
    const perms = await tx.select({ code: rolePermissions.permissionCode }).from(rolePermissions)
      .where(eq(rolePermissions.roleId, roleId));
    const missing = perms.map((p) => p.code).filter((c) => !ctx.permissions.has(c));
    if (missing.length) {
      throw new ForbiddenException({ message: `You cannot manage staff with the ${role.name} role`, missing });
    }
  }

  private async checkBranch(tx: Tx, branchId: string | null): Promise<void> {
    if (branchId === null) return;
    const [b] = await tx.select({ id: branches.id }).from(branches).where(eq(branches.id, branchId));
    if (!b) throw new BadRequestException("That branch does not exist");
  }

  private async otherActiveOwners(tx: Tx, excludeUserId: string): Promise<number> {
    const [r] = await tx
      .select({ n: sql<number>`count(distinct ${users.id})::int` })
      .from(users)
      .innerJoin(userRoles, eq(userRoles.userId, users.id))
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(and(eq(roles.name, OWNER_ROLE), eq(users.status, "ACTIVE"), ne(users.id, excludeUserId)));
    return r?.n ?? 0;
  }

  private async revokeSessions(tx: Tx, userId: string): Promise<void> {
    await tx.update(sessions).set({ revokedAt: sql`now()` })
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
  }
}