import { BadRequestException } from "@nestjs/common";
import type { z } from "zod";

/** Validate a request body with a Zod schema; 400 with field messages on failure. */
export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const r = schema.safeParse(body);
  if (!r.success) {
    throw new BadRequestException({
      message: "Invalid request",
      issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return r.data;
}
