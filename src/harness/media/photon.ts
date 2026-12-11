export type { PhotonImage as PhotonImageType } from "@silvia-odwyer/photon-node";

export function loadPhoton() {
 return import("@silvia-odwyer/photon-node").catch(() => null);
}
