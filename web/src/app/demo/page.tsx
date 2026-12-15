"use client";

import DemoDriver from "@/game-screen/demo/DemoDriver";
import GameScreenHost from "@/game-screen";

export default function DemoPage() {
  return (
    <main>
      <DemoDriver screen={GameScreenHost} />
    </main>
  );
}
