import type { Metadata } from "next";
import { Deck } from "./deck";

// F-39: the pitch deck as a page of the site, so the video recorder can film it and the jury can open it.
export const metadata: Metadata = {
  title: "Float402 · pitch deck",
  description: "Float402 in 11 slides: collateral-backed credit and payments for AI agents on Avalanche.",
};

export default function PitchPage() {
  return <Deck />;
}
