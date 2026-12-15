"use client";

import { useEffect, useMemo } from "react";
import { CanvasTexture, EquirectangularReflectionMapping, SRGBColorSpace } from "three";

// Golden hour: a low warm sun from the left with long soft shadows, a warm hemisphere fill and a
// procedural sky for reflections (painted on a canvas, so nothing is downloaded).

function makeSky(): CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 512;
  const g = c.getContext("2d")!;
  const grd = g.createLinearGradient(0, 0, 0, 512);
  grd.addColorStop(0, "#9cc4ff");
  grd.addColorStop(0.44, "#ffe4b8");
  grd.addColorStop(0.5, "#f2c98a");
  grd.addColorStop(0.53, "#3b5a1e");
  grd.addColorStop(1, "#1d2c11");
  g.fillStyle = grd;
  g.fillRect(0, 0, 1024, 512);
  const sun = g.createRadialGradient(300, 190, 2, 300, 190, 130);
  sun.addColorStop(0, "rgba(255,248,225,1)");
  sun.addColorStop(1, "rgba(255,220,160,0)");
  g.fillStyle = sun;
  g.fillRect(0, 0, 1024, 512);
  const tex = new CanvasTexture(c);
  tex.mapping = EquirectangularReflectionMapping;
  tex.colorSpace = SRGBColorSpace;
  return tex;
}

export default function Lights({ shadowSize = 2048 }: { shadowSize?: number }) {
  const sky = useMemo(() => makeSky(), []);
  useEffect(() => () => sky.dispose(), [sky]);

  return (
    <>
      <primitive attach="environment" object={sky} />
      <hemisphereLight args={["#ffe3bb", "#22380f", 0.42]} />
      <directionalLight
        color="#ffd7a0"
        intensity={4.2}
        position={[-10, 4.6, 3.2]}
        castShadow
        shadow-mapSize={[shadowSize, shadowSize]}
        shadow-camera-left={-18}
        shadow-camera-right={18}
        shadow-camera-top={16}
        shadow-camera-bottom={-16}
        shadow-camera-near={1}
        shadow-camera-far={45}
        shadow-bias={-0.0004}
        shadow-normalBias={0.03}
        shadow-radius={5}
      />
    </>
  );
}
