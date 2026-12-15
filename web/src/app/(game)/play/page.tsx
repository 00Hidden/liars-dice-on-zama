import type { Metadata } from "next";
import PlayChoice from "./PlayChoice";

export const metadata: Metadata = { title: "Play · Liar's Dice on Zama" };

export default function PlayPage() {
  return <PlayChoice />;
}
