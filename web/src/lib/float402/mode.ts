// Live Fuji reads by default; labeled mock data only in a non-production build with ?mock=1 (card F-07).
export type DataMode = "live" | "mock";

export function dataMode(nodeEnv: string | undefined, search: string): DataMode {
  if (nodeEnv === "production") return "live";
  return new URLSearchParams(search).get("mock") === "1" ? "mock" : "live";
}
