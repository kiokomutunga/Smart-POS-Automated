import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { Request } from "express";

/** Who is calling, resolved once per request by the AuthGuard. */
export interface RequestContext {
  tenantId: string;
  tenantStatus: string;
  userId: string;
  sessionId: string;
  sessionKind: "WEB" | "POS";
  permissions: ReadonlySet<string>;
  ip: string | null;
  deviceId: string | null;
}

export type ContextRequest = Request & { kyapta?: RequestContext };

export function contextOf(req: ContextRequest): RequestContext {
  if (!req.kyapta) throw new Error("request has no authenticated context");
  return req.kyapta;
}

/** Inject the caller's RequestContext into a controller method. */
export const Ctx = createParamDecorator((_data: unknown, ctx: ExecutionContext) =>
  contextOf(ctx.switchToHttp().getRequest<ContextRequest>()),
);

export function clientIp(req: Request): string | null {
  const ip = req.ip ?? req.socket?.remoteAddress ?? null;
  if (!ip) return null;
  return ip.startsWith("::ffff:") ? ip.slice(7) : ip;
}
