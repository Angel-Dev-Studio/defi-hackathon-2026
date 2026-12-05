"use client";

import { useEffect, useState } from "react";

export type PollState<T> = { status: "waiting" | "loading" | "success" | "error"; data?: T; receivedAt?: number };

/** Like @/lib/use-polling with an interval: one request at a time; a failed read clears the value (never stale). */
export function usePoll<T>(read: (() => Promise<T>) | null, everyMs = 4_000): PollState<T> {
  const [state, setState] = useState<PollState<T>>({ status: "waiting" });
  useEffect(() => {
    if (!read) {
      setState({ status: "waiting" });
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    setState((prev) => (prev.status === "success" ? prev : { status: "loading" }));
    async function poll() {
      try {
        const data = await read!();
        if (!stopped) setState({ status: "success", data, receivedAt: Date.now() });
      } catch {
        if (!stopped) setState({ status: "error" });
      } finally {
        if (!stopped) timer = setTimeout(poll, everyMs);
      }
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [read, everyMs]);
  return state;
}
