import { defineAddress } from "../address.ts";

export const sshAddress = defineAddress("ssh", {
	validAuthority: (value): value is string => typeof value === "string" && /^\w[\w.-]*$/u.test(value),
});
