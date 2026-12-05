"use client";

import { useEffect, useState } from "react";
import { initialPollStatus } from "./proofvault/read-note";

export type ReadState<T> = {
  status: "waiting" | "loading" | "success" | "error";
  data?: T;
  receivedAt?: number;
};

/** One request at a time; failures clear values, and unmount cancels publication. */
export function usePolling<T>(read: (() => Promise<T>) | null): ReadState<T> {
  const [state, setState] = useState<ReadState<T>>({ status: initialPollStatus(read) });
  useEffect(() => {
    if (!read) {
      setState({ status: "waiting" });
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    setState({ status: "loading" });
    async function poll() {
      try {
        const data = await read!();
        if (!stopped) setState({ status: "success", data, receivedAt: Date.now() });
      } catch {
        if (!stopped) setState({ status: "error" });
      } finally {
        if (!stopped) timer = setTimeout(poll, 4_000);
      }
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [read]);
  return state;
}

export function useNow() {
  const [now, setNow] = useState(0);
  useEffect(() => {
    const update = () => setNow(Math.floor(Date.now() / 1_000));
    update();
    const timer = setInterval(update, 1_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
