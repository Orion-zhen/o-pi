import type { ShellArg, ShellArgv } from "../types.ts";

interface Transfer {
	options: { name: string; value: ShellArg | undefined }[];
	files: ShellArg[];
	outputs: ShellArg[];
	payloads: ShellArg[];
	readsStdin: boolean;
}

const curlOption = /^(?:--(?:data(?:-ascii|-binary|-raw|-urlencode)?|form(?:-string)?|upload-file|header|json|url-query|output)(?==|$)|-[sSLfkivqN]*[dFTHo])/u;
const wgetOption = /^--(?:(?:post|body)-(?:file|data)|method|output-document)(?==|$)/u;
const webOption = /^-(?:infile|body|form|outfile)(?=:|$)/iu;

function uploadFile(option: string, value: ShellArg): ShellArg | undefined {
	const text = typeof value === "string" ? value : value.source.replace(/^["']|["']$/gu, "");
	let file: string | undefined;
	switch (option) {
		case "-T": case "--upload-file": case "--post-file": case "--body-file": case "-infile": return value;
		case "-F": case "--form": file = /^[^=]+=[@<](?:"([^"]+)"|([^;]+))/u.exec(text)?.slice(1).find(Boolean); break;
		case "--data-urlencode": case "--url-query": file = /^[^=@]*@(.+)$/su.exec(text)?.[1]; break;
		case "-H": case "--header":
		case "-d": case "--data": case "--data-ascii": case "--data-binary": case "--json":
			if (text.startsWith("@")) file = text.slice(1);
	}
	if (file) return typeof value === "string" ? file : value;
}

function remote(arg: ShellArg): boolean {
	const text = typeof arg === "string" ? arg : arg.source;
	return /^[^/\\:]+:/u.test(text) && !/^[a-z]:[/\\]/iu.test(text);
}

export function copyFiles(args: ShellArg[]): ShellArg[] {
	const destination = args.at(-1);
	if (destination === undefined || !remote(destination)) return [];
	// 只取目的地址前的本地源文件，不把 -i 等选项的值当作源文件。
	const files: ShellArg[] = [];
	const sources = args.slice(0, -1);
	for (let file = sources.pop(); file !== undefined; file = sources.pop()) {
		const previous = sources.at(-1);
		if (typeof file === "string" && file.startsWith("-") || typeof previous === "string" && /^-(?:i|F|o|e|P|J|l)$/u.test(previous)) break;
		if (!remote(file)) files.push(file);
	}
	return files;
}

export function analyzeTransfer([name, ...args]: ShellArgv): Transfer | undefined {
	const program = name.toLowerCase().replace(/\.exe$/u, "");
	const web = /^(?:invoke-webrequest|invoke-restmethod|iwr|irm)$/u.test(program);
	if (!web && program !== "curl" && program !== "wget") return;
	const transfer: Transfer = { options: [], files: [], outputs: [], payloads: [], readsStdin: false };
	const pattern = web ? webOption : program === "wget" ? wgetOption : curlOption;
	const words = args.values();
	for (const word of words) {
		if (word === "--") break;
		const text = typeof word === "string" ? word : word.source;
		if (!text.startsWith("-")) continue;
		const prefix = pattern.exec(text)?.[0];
		if (!prefix) {
			transfer.options.push({ name: text.replace(/=.*/su, ""), value: undefined });
			continue;
		}
		const short = !web && !prefix.startsWith("--");
		const option = short ? `-${prefix.slice(-1)}` : prefix.toLowerCase();
		const attached = text.slice(prefix.length + (short ? 0 : 1));
		const value = text === prefix ? words.next().value : typeof word === "string" ? attached : { ...word, source: attached };
		transfer.options.push({ name: option, value });
		if (value === undefined || option === "--method") continue;
		if (option === "-o" || option === "--output" || option === "--output-document" || option === "-outfile") {
			if (text !== prefix) transfer.outputs.push(value);
			continue;
		}
		const file = uploadFile(option, value);
		if ((option === "-H" || option === "--header") && !file) continue;
		transfer.payloads.push(value);
		if (file === "-") transfer.readsStdin = true;
		else if (file) transfer.files.push(file);
	}
	return transfer;
}
