interface AddressSyntax {
	validAuthority(value: unknown): value is string;
}

export function defineAddress<Name extends string>(name: Name, syntax: AddressSyntax) {
	function parseLocation(value: string) {
		const end = value.search(/[:/]/u);
		const authority = end < 0 ? value : value.slice(0, end);
		const path = end < 0 ? "" : value.slice(value[end] === ":" ? end + 1 : end);
		if (syntax.validAuthority(authority) && !/[\0\r\n]/u.test(path)) return { protocol: name, authority, path };
	}
	return { name, ...syntax, parseLocation };
}
