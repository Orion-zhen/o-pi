import { defineAddress } from "../address.ts";

export const wslAddress = defineAddress("wsl", {
	cliSyntax: "distro[:path]",
	cliHelp: "Use a WSL distribution (paths relative to Linux $HOME unless absolute)",
	validAuthority: (value): value is string => typeof value === "string" && /^[\p{L}\p{N}_][\p{L}\p{N}_. -]*$/u.test(value) && !/[. ]$/u.test(value),
});
