interface AddressSyntax {
	cliSyntax: string;
	cliHelp: string;
	validAuthority(value: unknown): value is string;
}

export function defineAddress<Name extends string>(name: Name, syntax: AddressSyntax) {
	function parse(value: string, separator: RegExp) {
		const end = value.search(separator);
		const authority = end < 0 ? value : value.slice(0, end);
		const path = end < 0 ? "" : value.slice(value[end] === ":" ? end + 1 : end);
		if (syntax.validAuthority(authority) && !/[\0\r\n]/u.test(path)) return { protocol: name, authority, path };
	}
	return {
		name, ...syntax,
		parseCli(value: string | boolean) {
			const target = typeof value === "string" ? parse(value, /:/u) : undefined;
			if (!target) throw new Error(`Expected --${name} ${syntax.cliSyntax}. ${syntax.cliHelp}`);
			return target;
		},
		formatCli: (authority: string, cwd: string) => `${authority}:${cwd}`,
		parseLocation: (value: string) => parse(value, /[:/]/u),
	};
}
