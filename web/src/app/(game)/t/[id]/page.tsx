import type { Metadata } from "next";
import TablePage from "./TablePage";

export const metadata: Metadata = { title: "Table · Liar's Dice on Zama" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TablePage id={id} />;
}
