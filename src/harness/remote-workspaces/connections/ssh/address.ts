import { defineAddress } from "../address.ts";

export const sshAddress = defineAddress("ssh", {
	cliSyntax: "alias[:path]",
	cliHelp: "Use an OpenSSH host alias (paths relative to remote $HOME unless absolute)",
	validAuthority: (value): value is string => typeof value === "string" && /^\w[\w.-]*$/u.test(value),
});

export const parseSshTarget = sshAddress.parseCli;
