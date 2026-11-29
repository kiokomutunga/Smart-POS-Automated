import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { z } from "zod";
import { AuthService } from "./auth.service.js";
import { SESSION_COOKIE } from "./tokens.js";
import { Ctx, clientIp, type RequestContext } from "../common/context.js";
import { Public } from "../common/decorators.js";
import { parseBody } from "../common/zod.js";

const LoginBody = z.object({
  businessCode: z.string().min(3).max(41),
  email: z.string().email().max(200),
  password: z.string().min(1).max(200),
  kind: z.enum(["WEB", "POS"]).default("WEB"),
  deviceId: z.string().min(4).max(100).optional(),
});

const PinBody = z.object({
  userId: z.string().uuid(),
  pin: z.string().regex(/^\d{4}$/, "PIN must be 4 digits"),
});

@Controller("auth")
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  /** Back office sets an httpOnly cookie; the POS uses the returned token as a Bearer token. */
  @Public()
  @Post("login")
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const input = parseBody(LoginBody, body);
    const session = await this.auth.login({ ...input, ip: clientIp(req) });
    if (input.kind === "WEB") {
      res.cookie(SESSION_COOKIE, session.token, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        expires: new Date(session.expiresAt),
        path: "/",
      });
    }
    return session;
  }

  @Post("pin-switch")
  @HttpCode(200)
  pinSwitch(@Ctx() ctx: RequestContext, @Body() body: unknown) {
    const { userId, pin } = parseBody(PinBody, body);
    return this.auth.pinSwitch(ctx, userId, pin);
  }

  @Post("logout")
  @HttpCode(204)
  async logout(@Ctx() ctx: RequestContext, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(ctx);
    res.clearCookie(SESSION_COOKIE, { path: "/" });
  }

  @Get("me")
  me(@Ctx() ctx: RequestContext) {
    return this.auth.me(ctx);
  }
}
