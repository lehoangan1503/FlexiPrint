/**
 * Studio 3D web viewer core (plain three.js, no React — the same code runs in the dashboard and in the check page
 * that compares it with the Blender render). Shows a studio's light .glb, lets the user orbit / pan / zoom, and
 * reads / sets the camera in BLENDER numbers through lib/studio-camera.ts.
 */

import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { blenderToThree, lensToVfov, roundVec, threeToBlender, type Vec3 } from "./studio-camera";

export interface StudioViewCamera {
  position: Vec3;
  target: Vec3;
  lens: number;
  aspect: number;
}

export interface StudioViewer {
  load(url: string): Promise<void>;
  /** Blender numbers. */
  getCamera(): StudioViewCamera;
  setCamera(c: Partial<StudioViewCamera>): void;
  /** Frame size in CSS px (the canvas keeps the chosen aspect inside it). */
  resize(width: number, height: number): void;
  onChange(fn: () => void): void;
  /** One frame as PNG data url (for the check page). */
  snapshot(): string;
  dispose(): void;
}

export function createStudioViewer(canvas: HTMLCanvasElement): StudioViewer {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#d9d4cf");
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7a6a, 1.6));
  const sun = new THREE.DirectionalLight(0xfff1dd, 2.2);
  sun.position.set(-3, 4, 2);
  scene.add(sun);

  const camera = new THREE.PerspectiveCamera(50, 0.8, 0.05, 100);
  camera.up.set(0, 1, 0);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.screenSpacePanning = true;

  let lens = 35;
  let aspect = 0.8;
  const listeners: Array<() => void> = [];
  let raf = 0;
  let disposed = false;

  const applyLens = () => {
    camera.fov = lensToVfov(lens, aspect);
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
  };
  applyLens();

  controls.addEventListener("change", () => listeners.forEach((f) => f()));

  const tick = () => {
    if (disposed) return;
    controls.update();
    renderer.render(scene, camera);
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  let frameW = 400;
  let frameH = 500;
  const fit = () => {
    // Largest box of the chosen aspect inside the frame.
    let w = frameW;
    let h = w / aspect;
    if (h > frameH) {
      h = frameH;
      w = h * aspect;
    }
    renderer.setSize(Math.round(w), Math.round(h), true);
  };

  return {
    async load(url) {
      const gltf = await new GLTFLoader().loadAsync(url);
      scene.add(gltf.scene);
    },
    getCamera() {
      return {
        position: roundVec(threeToBlender([camera.position.x, camera.position.y, camera.position.z])),
        target: roundVec(threeToBlender([controls.target.x, controls.target.y, controls.target.z])),
        lens: Math.round(lens * 10) / 10,
        aspect,
      };
    },
    setCamera(c) {
      if (c.lens !== undefined) lens = c.lens;
      if (c.aspect !== undefined) aspect = c.aspect;
      if (c.position) camera.position.set(...blenderToThree(c.position));
      if (c.target) controls.target.set(...blenderToThree(c.target));
      applyLens();
      fit();
      camera.lookAt(controls.target);
      controls.update();
      listeners.forEach((f) => f());
    },
    resize(width, height) {
      frameW = Math.max(50, width);
      frameH = Math.max(50, height);
      fit();
    },
    onChange(fn) {
      listeners.push(fn);
    },
    snapshot() {
      renderer.render(scene, camera);
      return canvas.toDataURL("image/png");
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      controls.dispose();
      renderer.dispose();
    },
  };
}
