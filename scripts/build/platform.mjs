export const supportedPlatforms = [
	"linux-x64", "linux-arm64", "linux-x64-musl", "linux-arm64-musl",
	"windows-x64", "windows-arm64", "darwin-x64", "darwin-arm64",
];

export function resolvePlatform(target) {
	const hostOS = process.platform === "win32" ? "windows" : process.platform;
	const hostMusl = hostOS === "linux" && !process.report.getReport().header.glibcVersionRuntime;
	const host = `${hostOS}-${process.arch}${hostMusl ? "-musl" : ""}`;
	const name = target ?? host;
	if (!supportedPlatforms.includes(name)) throw new Error(`不支持的目标平台: ${name}。可选: ${supportedPlatforms.join(", ")}`);
	const [system, arch, variant] = name.split("-");
	const os = system === "windows" ? "win32" : system;
	const abi = { win32: "-msvc", darwin: "", linux: variant === "musl" ? "-musl" : "-gnu" };
	return { name, os, arch, isHost: name === host, musl: variant === "musl", bunTarget: `bun-${name}`, nativeSuffix: `${os}-${arch}${abi[os]}` };
}
