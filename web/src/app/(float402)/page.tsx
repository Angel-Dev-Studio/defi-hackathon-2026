import type { Metadata } from "next";
import { Landing } from "./_components/landing";

// F-24: headline B for the home page only; the panel pages keep the layout's title.
export const metadata: Metadata = {
  title: "Float402 · Your agents spend. Your capital keeps earning.",
};

export default function Page() {
  return <Landing />;
}
