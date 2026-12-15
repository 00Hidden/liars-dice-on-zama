"use client";

import { ContactShadows, Environment, Lightformer } from "@react-three/drei";

// Light for the live props over the painted felt (table.jpg): the plate is lit by a warm lamp at the
// upper right and falls off toward the lower left, so the dice and the cup get the same key light,
// a soft green bounce from the felt and reflections from a small local environment (no downloads).

export default function PlatesLights({ shadowSize = 2048 }: { shadowSize?: number }) {
  return (
    <>
      <Environment resolution={256} frames={1}>
        <Lightformer
          form="rect"
          intensity={2.2}
          color="#ffd9a8"
          position={[8, 10, -8]}
          scale={[8, 6, 1]}
          target={[0, 0, 0]}
        />
        <Lightformer
          form="rect"
          intensity={0.5}
          color="#fff4e2"
          position={[-10, 8, 6]}
          scale={[10, 4, 1]}
          target={[0, 0, 0]}
        />
        <Lightformer
          form="rect"
          intensity={0.35}
          color="#2f6b4c"
          position={[0, -6, 0]}
          rotation-x={Math.PI / 2}
          scale={[30, 30, 1]}
        />
      </Environment>
      <hemisphereLight args={["#fff0d8", "#1d3d2c", 0.35]} />
      {/* Soft fill from the player's side, so the faces turned to the camera keep their colour. */}
      <directionalLight color="#ffe6c4" intensity={0.7} position={[-4, 9, 14]} />
      <directionalLight
        color="#ffd7a4"
        intensity={2.4}
        position={[9, 17, -11]}
        castShadow
        shadow-mapSize={[shadowSize, shadowSize]}
        shadow-camera-left={-14}
        shadow-camera-right={14}
        shadow-camera-top={12}
        shadow-camera-bottom={-12}
        shadow-camera-near={1}
        shadow-camera-far={50}
        shadow-bias={-0.0003}
        shadow-normalBias={0.02}
        shadow-radius={8}
      />
      {/* Soft darkening where a die or the cup touches the felt. */}
      <ContactShadows
        position={[0, 0.01, 0]}
        scale={40}
        resolution={1024}
        blur={2.2}
        opacity={0.55}
        far={2.5}
        frames={Infinity}
        color="#0a1a10"
      />
    </>
  );
}
