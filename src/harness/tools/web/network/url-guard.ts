import ipaddr from "ipaddr.js";
import { stripIpv6Brackets } from "./url-utils.ts";

export function guardPublicHttpUrlLiteral(value: string): URL {
	const url = URL.parse(value);
	if (!url) throw new Error("URL must be valid.");
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new Error("URL only supports http: and https:.");
	}
	if (url.username !== "" || url.password !== "") {
		throw new Error("URL must not include username or password.");
	}

	const host = stripIpv6Brackets(url.hostname.toLowerCase().replace(/\.$/u, ""));
	if (host === "localhost" || host.endsWith(".localhost")) {
		throw new Error("URL must not use localhost.");
	}
	if (ipaddr.isValid(host) && ipaddr.parse(host).range() !== "unicast") {
		throw new Error("URL must not use private, loopback, or link-local literal IP addresses.");
	}
	return url;
}
