import { defineAddress } from "../address.ts";

export const wslAddress = defineAddress("wsl", {
	validAuthority: (value): value is string => typeof value === "string" && /^[\p{L}\p{N}_][\p{L}\p{N}_. -]*$/u.test(value) && !/[. ]$/u.test(value),
});
