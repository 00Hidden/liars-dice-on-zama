"use client";

import { Canvas, useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { GameScreenProps } from "../types";
import Dice from "./dice/Dice";
import { CAMERA, type Layout, layoutFor } from "./dice/throw";
import Hud from "./Hud";
import Lawn from "./Lawn";
import Lights from "./Lights";
import PlatesBackdrop, { type PlateStage } from "./plates/PlatesBackdrop";
import PlatesLights from "./plates/PlatesLights";
import styles from "./hud.module.css";
import { sceneModel } from "./model";
import { type QualityTier, type Scene3DExtras, TIERS } from "./quality";

function useViewportAspect(): number {
  const [aspect, setAspect] = useState(() => window.innerWidth / Math.max(1, window.innerHeight));
  useEffect(() => {
    const onResize = () => setAspect(window.innerWidth / Math.max(1, window.innerHeight));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return aspect;
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

function CameraRig({ layout }: { layout: Layout }) {
  const camera = useThree((s) => s.camera);
  useLayoutEffect(() => {
    camera.position.set(...layout.camera.position);
    camera.lookAt(...layout.camera.lookAt);
    camera.updateProjectionMatrix();
  }, [camera, layout]);
  return null;
}

/** Dice on the painted table are drawn at this fraction of their size on the lawn. */
const PLATES_ZOOM = 0.62;

export default function GameScreen3D(props: GameScreenProps & Scene3DExtras) {
  const { forcedTier, onFallback: _onFallback, sceneStyle = "plates", ...game } = props;
  const plates = sceneStyle === "plates";
  void _onFallback;
  const aspect = useViewportAspect();
  const reducedMotion = useReducedMotion();
  const layout = useMemo(() => {
    if (!plates) return layoutFor(aspect);
    // On the painted table the dice are small props, so the camera sits further back.
    const base = layoutFor(aspect, PLATES_ZOOM);
    // The painted felt has a rail along the top and the dock covers the bottom: keep the dice between.
    const { rx, rz, cz, spawnZ } = base.zone;
    return { ...base, zone: { rx: Math.max(1.6, rx - 1.5), rz: rz * 0.6, cz: cz - 0.2, spawnZ } };
  }, [aspect, plates]);
  const [introDone, setIntroDone] = useState(false);
  const tierName: QualityTier = forcedTier ?? "high";
  const tier = TIERS[tierName];
  const model = sceneModel(game);
  const [settled, setSettled] = useState(true);
  // The intro clip plays once, before the first throw; afterwards the table plate stays.
  const stage: PlateStage =
    game.round === 0
      ? "idle"
      : game.round === 1 && model.diceCount === 0 && game.phase !== "finished"
        ? "intro"
        : "game";

  return (
    <div
      style={{ position: "fixed", inset: 0 }}
      data-scene="3d"
      data-style={sceneStyle}
      data-settled={settled ? "true" : "false"}
    >
      {/* The handshake clip now plays once, right after sign-in (start page, owner design 2026-12-15).
          At the table it is not played again: the round opens on its last frame. */}
      {plates && <PlatesBackdrop stage={stage} reducedMotion={reducedMotion} onIntroDone={setIntroDone} />}
      <Canvas
        shadows
        dpr={[1, tier.dprCap]}
        camera={{ fov: CAMERA.fov, near: 0.5, far: 80, position: layout.camera.position }}
        gl={{ antialias: true, alpha: true, powerPreference: "high-performance", toneMappingExposure: 0.95 }}
        scene={{ environmentIntensity: 0.55 }}
        style={
          plates
            ? {
                position: "absolute",
                inset: 0,
                opacity: stage === "game" ? 1 : 0,
                transition: "opacity 0.9s ease",
              }
            : undefined
        }
      >
        {plates && (
          <>
            <CameraRig layout={layout} />
            <PlatesLights />
            {/* Invisible felt: it only catches the key light's shadows of the dice. */}
            <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.005, 0]} receiveShadow>
              <planeGeometry args={[80, 80]} />
              <shadowMaterial opacity={0.35} />
            </mesh>
          </>
        )}
        {!plates && (
          <>
            <CameraRig layout={layout} />
            <color attach="background" args={["#1d2c11"]} />
            <Lights />
            <Lawn layout={layout} blades={tier.grassBlades} />
          </>
        )}
        <Dice
          game={game}
          count={model.diceCount}
          layout={layout}
          reducedMotion={reducedMotion}
          onSettledChange={setSettled}
        />
      </Canvas>
      <div className={styles.vignette} aria-hidden="true" />
      {/* While the intro plays, the dock stays out of the picture. */}
      <Hud game={game} model={model} settled={settled} hold={plates && stage === "intro" && !introDone} />
    </div>
  );
}
