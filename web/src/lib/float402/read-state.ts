// F-42: what a screen may say before the client has read the chain. The server render (and the first client paint) has no
// data mode and no snapshot yet, so it must never claim "Not deployed yet" for something the deployment config names.
import { DEFAULT_LANG, translate, type Lang } from "../i18n/index.ts";

export const LOADING_NOTE = translate(DEFAULT_LANG, "common.loadingChain");

export type ReadStateInput = {
  mode: "live" | "mock" | null;
  /** the treasury address is present in deployment.json */
  deployed: boolean;
  snapStatus: string;
};

/** One line for a live read state, or null when there is nothing to say (mock, or data is there). */
export function readNoteFor({ mode, deployed, snapStatus }: ReadStateInput, lang: Lang = DEFAULT_LANG): string | null {
  if (mode === "mock") return null;
  if (!deployed) return translate(lang, "common.notDeployed");
  if (mode === null) return translate(lang, "common.loadingChain");
  if (snapStatus === "error") return translate(lang, "common.readUnavailable");
  if (snapStatus !== "success") return translate(lang, "common.readingFuji");
  return null;
}

export type AddressSlot = "address" | "loading" | "not-deployed";

/**
 * A contract address shown in the UI. `fromConfig` addresses come from deployment.json (absent = truly not deployed);
 * chain-derived ones (approver, timelock) are unknown until the first snapshot lands, which is "loading", not "not deployed".
 */
export function addressSlot(address: string | null | undefined, opts: { fromConfig: boolean; deployed: boolean; snapLoaded: boolean }): AddressSlot {
  if (address) return "address";
  if (opts.fromConfig) return "not-deployed";
  if (!opts.deployed) return "not-deployed";
  return opts.snapLoaded ? "not-deployed" : "loading";
}
