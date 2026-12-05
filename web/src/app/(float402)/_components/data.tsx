"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { isDeployed, netStatus, type NetStatus } from "@/lib/float402/config";
import { readSnapshot, type Snapshot } from "@/lib/float402/chain";
import { useActivity, type ActivityFeed } from "@/lib/float402/events";
import { dataMode, type DataMode } from "@/lib/float402/mode";
import { usePoll, type PollState } from "@/lib/float402/use-poll";

type MockModule = typeof import("@/lib/float402/mock");

export type F402 = {
  /** null until the client decided (first effect) */
  mode: DataMode | null;
  mock: MockModule | null;
  live: boolean;
  status: NetStatus | "mock" | "pending";
  snap: PollState<Snapshot>;
  activity: ActivityFeed;
  refresh: () => void;
};

const Ctx = createContext<F402 | null>(null);

export function Float402Provider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<DataMode | null>(null);
  const [mock, setMock] = useState<MockModule | null>(null);
  const [nonce, setNonce] = useState(0);
  const path = usePathname();

  useEffect(() => {
    const m = dataMode(process.env.NODE_ENV, window.location.search);
    if (m === "mock" && process.env.NODE_ENV !== "production") {
      void import("@/lib/float402/mock").then((mod) => { setMock(mod); setMode("mock"); });
    } else {
      setMode("live");
    }
  }, []);

  const live = mode === "live";
  const read = useMemo(() => (live && isDeployed ? () => readSnapshot() : null), [live, nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  const every = path?.startsWith("/panel/payments") ? 2_000 : 4_000;
  const snap = usePoll(read, every);
  // start the scan once the first snapshot named the approver and timelock (else the whole range is scanned twice)
  const activity = useActivity(live && isDeployed && snap.data !== undefined, {
    approver: snap.data?.approver?.address ?? null,
    timelock: snap.data?.pool?.timelock?.address ?? null,
  }, every);
  const refresh = useCallback(() => setNonce((x) => x + 1), []);

  const value: F402 = {
    mode,
    mock,
    live,
    status: mode === null ? "pending" : mode === "mock" ? "mock" : netStatus,
    snap,
    activity,
    refresh,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useF402(): F402 {
  const v = useContext(Ctx);
  if (!v) throw new Error("useF402 outside Float402Provider");
  return v;
}

/** One line for a live read state (never a stale or invented value). */
export function readNote(f: F402): string | null {
  if (f.mode !== "live") return null;
  if (!isDeployed) return "Not deployed yet";
  if (f.snap.status === "error") return "Read unavailable · retrying";
  if (f.snap.status !== "success") return "Reading Fuji…";
  return null;
}
