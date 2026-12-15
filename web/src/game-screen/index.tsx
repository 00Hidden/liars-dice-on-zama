"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import GameScreen2D from "./2d/GameScreen2D";
import type { QualityTier, SceneStyle } from "./scene3d/quality";
import type { GameScreenProps } from "./types";

// The 3D scene is a separate chunk that is only requested when it is actually shown.
const GameScreen3D = dynamic(() => import("./scene3d/GameScreen3D"), {
  ssr: false,
  loading: () => <p style={{ padding: 24 }}>Setting the table…</p>,
});

type Mode = "pending" | "2d" | "3d";

function hasWebGL2(): boolean {
  try {
    return document.createElement("canvas").getContext("webgl2") !== null;
  } catch {
    return false;
  }
}

/**
 * Picks the 2D or the 3D screen. Both take exactly the same GameScreenProps.
 * `defaultScreen` is what shows without a `?screen=` override; game routes pass "2d" until the
 * owner's 3D go/no-go.
 */
export default function GameScreenHost({
  defaultScreen = "3d",
  ...props
}: GameScreenProps & { defaultScreen?: "2d" | "3d" }) {
  const [mode, setMode] = useState<Mode>("pending");
  const [forcedTier, setForcedTier] = useState<QualityTier | undefined>(undefined);
  const [sceneStyle, setSceneStyle] = useState<SceneStyle>("plates");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const tier = params.get("tier");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of the URL and WebGL support
    if (tier === "low" || tier === "medium" || tier === "high") setForcedTier(tier);
    const style = params.get("style");
    if (style === "lawn") setSceneStyle(style);
    const asked = params.get("screen");
    const wanted = asked === "2d" || asked === "3d" ? asked : defaultScreen;
    setMode(wanted === "2d" || !hasWebGL2() ? "2d" : "3d");
  }, [defaultScreen]);

  const onFallback = useCallback(() => setMode("2d"), []);

  if (mode === "pending") return null;
  if (mode === "2d") return <GameScreen2D {...props} />;
  return <GameScreen3D {...props} forcedTier={forcedTier} onFallback={onFallback} sceneStyle={sceneStyle} />;
}
