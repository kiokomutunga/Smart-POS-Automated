import { SetMetadata } from "@nestjs/common";

export const IS_PUBLIC = "kyapta:public";
export const REQUIRED_PERMISSIONS = "kyapta:permissions";

/** Route needs no session (login, health). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Route needs every listed permission (spec section 10). */
export const RequirePermission = (...codes: string[]) => SetMetadata(REQUIRED_PERMISSIONS, codes);
