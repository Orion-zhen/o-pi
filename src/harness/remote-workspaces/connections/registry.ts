import { sshAddress } from "./ssh/address.ts";
import { wslAddress } from "./wsl/address.ts";

export const connections = {
	[sshAddress.name]: sshAddress,
	[wslAddress.name]: wslAddress,
};

export type RemoteProtocol = keyof typeof connections;
export const remoteProtocols = Object.values(connections);
export const availableRemoteProtocols = (platform: NodeJS.Platform) => platform === "win32" ? remoteProtocols : [sshAddress];
