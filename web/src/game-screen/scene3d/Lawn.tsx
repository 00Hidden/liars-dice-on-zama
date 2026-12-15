"use client";

import { useThree } from "@react-three/fiber";
import { useLayoutEffect, useMemo, useRef } from "react";
import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  type InstancedMesh,
  Object3D,
  RepeatWrapping,
  SRGBColorSpace,
} from "three";
import { CAMERA, type Layout, mulberry32 } from "./dice/throw";

// Short lawn: a mottled dark base under thousands of thin instanced blades, darker at the root
// and yellow-green at the tip (port of the prototype's groundTexture and fillGrass).

function groundTexture(maxAnisotropy: number): CanvasTexture {
  const rnd = mulberry32(11);
  const c = document.createElement("canvas");
  c.width = c.height = 512;
  const g = c.getContext("2d")!;
  g.fillStyle = "#2f4d16";
  g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 14000; i++) {
    g.fillStyle = `hsla(${78 + rnd() * 30},${40 + rnd() * 30}%,${22 + rnd() * 26}%,${0.25 + rnd() * 0.35})`;
    g.fillRect(rnd() * 512, rnd() * 512, 1 + rnd() * 2.2, 3 + rnd() * 7);
  }
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.repeat.set(16, 12);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = maxAnisotropy;
  return t;
}

function bladeGeometry(): BufferGeometry {
  const w = 0.021;
  const geo = new BufferGeometry();
  // Two triangles back to back, so a blade is visible from both sides.
  geo.setAttribute(
    "position",
    new BufferAttribute(new Float32Array([-w, 0, 0, w, 0, 0, 0, 1, 0, w, 0, 0, -w, 0, 0, 0, 1, 0]), 3),
  );
  geo.setAttribute(
    "normal",
    new BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3),
  );
  const b = [0.05, 0.12, 0.02];
  const t = [0.27, 0.46, 0.07];
  geo.setAttribute("color", new BufferAttribute(new Float32Array([...b, ...b, ...t, ...b, ...b, ...t]), 3));
  return geo;
}

export default function Lawn({ layout, blades }: { layout: Layout; blades: number }) {
  const gl = useThree((s) => s.gl);
  const mesh = useRef<InstancedMesh>(null);
  const map = useMemo(() => groundTexture(gl.capabilities.getMaxAnisotropy()), [gl]);
  const geometry = useMemo(() => bladeGeometry(), []);

  useLayoutEffect(() => {
    const m = mesh.current;
    if (!m) return;
    const rnd = mulberry32(2026);
    const range = (a: number, b: number) => a + rnd() * (b - a);
    const dummy = new Object3D();
    const col = new Color();
    const hw = layout.visW / 2 + 4;
    const hd = layout.visD / 2 + 4;
    for (let i = 0; i < blades; i++) {
      const x = range(-hw, hw);
      const z = CAMERA.lookAtZ + range(-hd, hd);
      dummy.position.set(x, 0, z);
      dummy.rotation.set(range(-0.35, 0.35), range(0, 6.283), 0, "YXZ");
      dummy.scale.set(range(0.8, 1.5), range(0.26, 0.5), 1);
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
      // Slight colour variation, darker toward the edges of the frame (vignette).
      const edge = Math.max(Math.abs(x) / hw, Math.abs(z - CAMERA.lookAtZ) / hd);
      const dim = 1 - 0.45 * Math.pow(Math.min(1, edge), 2.2);
      col.setRGB(range(0.75, 1.3) * dim, range(0.9, 1.2) * dim, range(0.7, 1.1) * dim);
      m.setColorAt(i, col);
    }
    m.count = blades;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, [layout, blades]);

  return (
    <>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, CAMERA.lookAtZ]} receiveShadow>
        <planeGeometry args={[90, 70]} />
        <meshStandardMaterial map={map} roughness={1} metalness={0} envMapIntensity={0.2} />
      </mesh>
      <instancedMesh ref={mesh} args={[geometry, undefined, blades]} receiveShadow frustumCulled={false}>
        <meshStandardMaterial vertexColors roughness={0.85} metalness={0} envMapIntensity={0.25} />
      </instancedMesh>
    </>
  );
}
