import { Body, Controller, Get, Headers, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post } from "@nestjs/common";
import { z } from "zod";
import { Ctx, type RequestContext } from "../common/context.js";
import { RequirePermission } from "../common/decorators.js";
import { parseBody } from "../common/zod.js";
import { IdempotencyService } from "../tenancy/idempotency.service.js";
import { UsersService } from "./users.service.js";

const pin = z.string().regex(/^\d{4}$/, "PIN must be exactly 4 digits");
const password = z.string().min(10, "Password must be at least 10 characters").max(200);
const phone = z.string().trim().regex(/^\+?[0-9 ]{9,15}$/, "Enter a valid phone number, e.g. 0712 345 678");

const CreateStaff = z
  .object({
    fullName: z.string().trim().min(2, "Enter the person's full name").max(120),
    email: z.string().trim().toLowerCase().email("Enter a valid email").max(200).optional(),
    phone: phone.optional(),
    password: password.optional(),
    pin: pin.optional(),
    roleId: z.string().uuid("Choose a role"),
    branchId: z.string().uuid().nullable().default(null),
  })
  .refine((v) => Boolean(v.email) === Boolean(v.password), {
    path: ["password"],
    message: "Email and password go together: give both for back-office access, or neither for till-only staff",
  })
  .refine((v) => v.email || v.pin, { path: ["pin"], message: "Give a back-office login, a till PIN, or both" });

const UpdateStaff = z
  .object({
    fullName: z.string().trim().min(2).max(120).optional(),
    phone: phone.nullable().optional(),
    roleId: z.string().uuid().optional(),
    branchId: z.string().uuid().nullable().optional(),
    status: z.enum(["ACTIVE", "DISABLED"]).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });

/** Staff management. Everything here needs the users.manage permission (Owner by default). */
@Controller()
@RequirePermission("users.manage")
export class UsersController {
  constructor(
    @Inject(UsersService) private readonly staff: UsersService,
    @Inject(IdempotencyService) private readonly idem: IdempotencyService,
  ) {}

  @Get("users")
  list(@Ctx() ctx: RequestContext) {
    return this.staff.list(ctx);
  }

  @Get("roles")
  roles(@Ctx() ctx: RequestContext) {
    return this.staff.listRoles(ctx);
  }

  @Post("users")
  async create(@Ctx() ctx: RequestContext, @Body() body: unknown, @Headers("idempotency-key") key?: string) {
    const input = parseBody(CreateStaff, body);
    // the request hash must not contain the raw password or PIN
    const fingerprint = { ...input, password: input.password ? "set" : undefined, pin: input.pin ? "set" : undefined };
    const { value, replayed } = await this.idem.run(ctx, key, fingerprint, (tx) => this.staff.create(tx, ctx, input));
    return { ...value, replayed };
  }

  @Patch("users/:id")
  update(@Ctx() ctx: RequestContext, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.staff.update(ctx, id, parseBody(UpdateStaff, body));
  }

  @Post("users/:id/pin")
  @HttpCode(204)
  resetPin(@Ctx() ctx: RequestContext, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.staff.resetPin(ctx, id, parseBody(z.object({ pin }), body).pin);
  }

  @Post("users/:id/password")
  @HttpCode(204)
  resetPassword(@Ctx() ctx: RequestContext, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.staff.resetPassword(ctx, id, parseBody(z.object({ password }), body).password);
  }
}