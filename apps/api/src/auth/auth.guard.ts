import {
  type CanActivate, type ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthService } from "./auth.service.js";
import { readToken } from "./tokens.js";
import { IS_PUBLIC, REQUIRED_PERMISSIONS } from "../common/decorators.js";
import { clientIp, type ContextRequest } from "../common/context.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Global guard, runs on every route:
 *  1. resolves the session token to a tenant + user (or 401)
 *  2. read-only tenants (unpaid subscription) may only read (spec section 4)
 *  3. checks @RequirePermission codes (or 403)
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest<ContextRequest>();
    const token = readToken(req.headers.authorization, req.headers.cookie);
    if (!token) throw new UnauthorizedException("Sign in required");
    const ctx = await this.auth.resolve(token, clientIp(req));
    if (!ctx) throw new UnauthorizedException("Session expired or invalid. Sign in again.");
    req.kyapta = ctx;

    const isLogout = req.path === "/auth/logout";
    if (ctx.tenantStatus === "READ_ONLY" && !SAFE_METHODS.has(req.method) && !isLogout) {
      throw new ForbiddenException("This account is read-only until the subscription is renewed");
    }

    const needed = this.reflector.getAllAndOverride<string[] | undefined>(REQUIRED_PERMISSIONS, targets) ?? [];
    const missing = needed.filter((p) => !ctx.permissions.has(p));
    if (missing.length > 0) {
      throw new ForbiddenException({ message: "You do not have permission for this action", missing });
    }
    return true;
  }
}
