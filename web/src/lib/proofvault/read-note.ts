// F-45: what a ProofVault panel says while a read has not produced data. The server render (and first client paint) must say
// "loading", never "Not deployed yet", for a contract that deployment.json names.
export type PollStatus = "waiting" | "loading" | "success" | "error";

/** A read function that exists means the contract has an address: the first state is "loading", not "waiting". */
export function initialPollStatus(read: unknown): PollStatus {
  return read ? "loading" : "waiting";
}

/** One line for a panel with no data. "Not deployed yet" only when usePolling has no read (address absent). */
export function readNote(status: string): string {
  if (status === "waiting") return "Not deployed yet";
  return status === "error" ? "Read unavailable · retrying" : "Reading chain…";
}
