import { Body, Controller, Get, Inject, Patch } from "@nestjs/common";
import { z } from "zod";
import { Ctx, type RequestContext } from "../common/context.js";
import { RequirePermission } from "../common/decorators.js";
import { parseBody } from "../common/zod.js";
import { SettingsService } from "./settings.service.js";

/** Empty text boxes mean "remove this value", so "" becomes null. */
const optionalText = (max: number) =>
  z.string().trim().max(max).transform((v) => (v === "" ? null : v)).nullable().optional();

const UpdateSettings = z
  .object({
    name: z.string().trim().min(2, "Enter the business's legal name").max(120).optional(),
    kraPin: z.string().trim().toUpperCase()
      .transform((v) => (v === "" ? null : v))
      .refine((v) => v === null || /^[A-Z][0-9]{9}[A-Z]$/.test(v), "A KRA PIN looks like P051234567X: a letter, 9 digits, a letter")
      .nullable().optional(),
    vatRegistered: z.boolean().optional(),
    pricesIncludeTax: z.boolean().optional(),
    phone: z.string().trim()
      .transform((v) => (v === "" ? null : v))
      .refine((v) => v === null || /^\+?[0-9 ]{9,15}$/.test(v), "Enter a valid phone number, e.g. 0712 345 678")
      .nullable().optional(),
    email: z.string().trim().toLowerCase()
      .transform((v) => (v === "" ? null : v))
      .refine((v) => v === null || z.string().email().safeParse(v).success, "Enter a valid email")
      .nullable().optional(),
    address: optionalText(300),
    receiptFooter: optionalText(300),
    cashRoundingCents: z.union([z.literal(0), z.literal(100), z.literal(500), z.literal(1000)]).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });

@Controller("settings")
export class SettingsController {
  constructor(@Inject(SettingsService) private readonly settings: SettingsService) {}

  /** Everyone signed in can read the settings: tills need them to print receipts. */
  @Get()
  get(@Ctx() ctx: RequestContext) {
    return this.settings.get(ctx);
  }

  @Patch()
  @RequirePermission("settings.manage")
  update(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    return this.settings.update(ctx, parseBody(UpdateSettings, body));
  }
}