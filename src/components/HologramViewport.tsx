import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import {
  computeVoiceVisualState,
  resolveOrbSpeechEffectVisuals,
  type AudioSampleState,
  type OrbSpeechEffect,
} from "../lib/audioEngine";
import {
  MODEL_3D_ACCEPT_ATTR,
  extractModelExtension,
  load3DObjectFromSource,
} from "../lib/model3dLoader";
import { createDistinctOrbCores } from "../lib/orbRenderers";
import type { HudTheme } from "../lib/themes";
import type { HologramBlueprint, HologramPart } from "../types/jarvis";

const ZERO_BANDS: number[] = new Array(28).fill(0);

export type HologramViewportMode = "core" | "project" | "globe";

interface ProjectedCallout {
  id: string;
  name: string;
  label: string;
  value: string;
  x: number;
  y: number;
  selected: boolean;
}

interface HologramViewportProps {
  mode: HologramViewportMode;
  blueprint: HologramBlueprint | null;
  explodeFactor: number; // 0..1
  selectedPartId: string | null;
  onSelectPart: (partId: string | null) => void;
  partOverrides?: Record<
    string,
    Partial<Pick<HologramPart, "basePosition" | "baseRotation" | "scale" | "color" | "wireframeColor" | "visible">>
  >;
  wireframeOnly?: boolean;
  autoRotate?: boolean;
  micMuted: boolean;
  onToggleMicMute: () => void;
  sampleAudio: () => AudioSampleState;
  hudStatus: "LISTENING" | "SPEAKING" | "THINKING" | "MICROPHONE MUTED";
  liveTranscript?: string;
  isDictating?: boolean;
  onToggleDictation?: () => void;
  theme: HudTheme;
  sphereDensity: number;
  glowIntensity: number;
  orbStyle?: "green" | "classic" | "serious" | "modern";
  showMatrixRain: boolean;
  userVoiceWavesEnabled?: boolean;
  orbSpeechEffect?: OrbSpeechEffect;
  handCursor?: { x: number; y: number; active: boolean; gesture: string } | null;
  handRotationOffset?: { yaw: number; pitch: number; zoom: number };
  paused?: boolean;
  onImport3DFile?: (file: File) => void;
}

function createGeometryForPart(part: HologramPart): THREE.BufferGeometry {
  const [d0, d1, d2] = part.dimensions;
  switch (part.shape) {
    case "box":
      return new THREE.BoxGeometry(d0, d1, d2);
    case "cylinder":
      return new THREE.CylinderGeometry(d0, d2, d1, 28);
    case "sphere":
      return new THREE.SphereGeometry(d0, 28, 28);
    case "torus":
      return new THREE.TorusGeometry(d0, Math.max(0.04, d1), 18, 56);
    case "cone":
      return new THREE.ConeGeometry(d0, d1, 28);
    case "octahedron":
      return new THREE.OctahedronGeometry(d0, 1);
    case "icosahedron":
      return new THREE.IcosahedronGeometry(d0, 1);
    case "capsule":
      return new THREE.CapsuleGeometry(d0, d1, 10, 18);
    case "ring":
      return new THREE.TorusGeometry(d0, Math.max(0.03, d1 * 0.25), 14, 56);
    default:
      return new THREE.BoxGeometry(d0, d1, d2);
  }
}

function createHologramFresnelMaterial(colorHex: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(colorHex) },
      uIntensity: { value: 0.9 },
    },
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      void main() {
        vNormal = normalize(normalMatrix * normal);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec3 vNormal;
      varying vec3 vWorldPos;
      void main() {
        vec3 viewDir = normalize(cameraPosition - vWorldPos);
        float fresnel = pow(1.0 - max(0.0, dot(viewDir, vNormal)), 2.6);
        float scan = 0.8 + 0.2 * sin(vWorldPos.y * 38.0 - uTime * 3.2);
        float alpha = clamp((fresnel * 0.46 + 0.04) * scan * uIntensity, 0.0, 0.52);
        gl_FragColor = vec4(uColor * (0.9 + fresnel * 0.45), alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

function detectSoftwareGl(renderer: THREE.WebGLRenderer): boolean {
  try {
    const gl = renderer.getContext();
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const rendererStr = String(
      dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || ""
    );
    return /SwiftShader|llvmpipe|Software|ANGLE \(Google/i.test(rendererStr);
  } catch {
    return false;
  }
}

export function getOrbPalette(
  style?: "green" | "classic" | "serious" | "modern",
  fallbackTheme?: HudTheme
) {
  switch (style) {
    case "green":
      return {
        wire: "#34D399",
        node: "#D1FAE5",
        glow: "#059669",
        dot: "#10B981",
      };
    case "serious":
      return {
        wire: "#A855F7",
        node: "#F3E8FF",
        glow: "#7E22CE",
        dot: "#C084FC",
      };
    case "modern":
      return {
        wire: "#38BDF8",
        node: "#EFF6FF",
        glow: "#1D4ED8",
        dot: "#60A5FA",
      };
    case "classic":
    default:
      if (fallbackTheme) {
        return {
          wire: fallbackTheme.sphereWire,
          node: fallbackTheme.sphereNode,
          glow: fallbackTheme.sphereCoreGlow,
          dot: fallbackTheme.accent,
        };
      }
      return {
        wire: "#38BDF8",
        node: "#E0F2FE",
        glow: "#0284C7",
        dot: "#00E5FF",
      };
  }
}

/**
 * Deduplicates IcosahedronGeometry vertices + builds explicit indexed edge pairs
 * so vertex dots and wireframe segments stay 100% locked together during audio displacement & hover sub-orb pinch.
 */
function buildGeodesicGraph(radius: number, detail: number) {
  const ico = new THREE.IcosahedronGeometry(radius, Math.max(1, Math.min(3, detail)));
  const pos = ico.attributes.position;
  const vertMap = new Map<string, number>();
  const baseVerts: THREE.Vector3[] = [];
  const edgeSet = new Set<string>();
  const edges: Array<[number, number]> = [];

  const getVertIndex = (idx: number): number => {
    const vx = pos.getX(idx);
    const vy = pos.getY(idx);
    const vz = pos.getZ(idx);
    const key = `${vx.toFixed(3)},${vy.toFixed(3)},${vz.toFixed(3)}`;
    let found = vertMap.get(key);
    if (found === undefined) {
      found = baseVerts.length;
      vertMap.set(key, found);
      baseVerts.push(new THREE.Vector3(vx, vy, vz));
    }
    return found;
  };

  const addEdge = (a: number, b: number) => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const key = `${lo}:${hi}`;
    if (!edgeSet.has(key)) {
      edgeSet.add(key);
      edges.push([lo, hi]);
    }
  };

  const index = ico.getIndex();
  if (index) {
    for (let i = 0; i < index.count; i += 3) {
      const a = getVertIndex(index.getX(i));
      const b = getVertIndex(index.getX(i + 1));
      const c = getVertIndex(index.getX(i + 2));
      addEdge(a, b);
      addEdge(b, c);
      addEdge(c, a);
    }
  } else {
    for (let i = 0; i < pos.count; i += 3) {
      const a = getVertIndex(i);
      const b = getVertIndex(i + 1);
      const c = getVertIndex(i + 2);
      addEdge(a, b);
      addEdge(b, c);
      addEdge(c, a);
    }
  }

  ico.dispose();
  return { baseVerts, edges };
}

export function HologramViewport({
  mode,
  blueprint,
  explodeFactor,
  selectedPartId,
  onSelectPart,
  partOverrides,
  wireframeOnly = false,
  autoRotate = true,
  micMuted,
  onToggleMicMute,
  sampleAudio,
  hudStatus,
  liveTranscript,
  isDictating,
  onToggleDictation,
  theme,
  sphereDensity,
  glowIntensity,
  orbStyle = "green",
  showMatrixRain,
  userVoiceWavesEnabled = true,
  orbSpeechEffect = "waves",
  handCursor,
  handRotationOffset,
  paused = false,
  onImport3DFile,
}: HologramViewportProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const rainCanvasRef = useRef<HTMLCanvasElement>(null);
  const eqBarsRef = useRef<Array<HTMLDivElement | null>>([]);
  const viewportCursorRef = useRef<HTMLDivElement>(null);
  const standbyFileInputRef = useRef<HTMLInputElement>(null);
  const [callouts, setCallouts] = useState<ProjectedCallout[]>([]);
  const [importedStatus, setImportedStatus] = useState<{
    loading: boolean;
    label: string;
    detail?: string;
    error?: string;
  } | null>(null);
  const [dragHover, setDragHover] = useState(false);

  const stateRef = useRef({
    mode,
    explodeFactor,
    selectedPartId,
    wireframeOnly,
    autoRotate,
    micMuted,
    hudStatus,
    theme,
    sphereDensity,
    glowIntensity,
    orbStyle,
    handCursor,
    handRotationOffset,
    partOverrides,
    paused,
    userVoiceWavesEnabled,
    orbSpeechEffect,
  });
  stateRef.current = {
    mode,
    explodeFactor,
    selectedPartId,
    wireframeOnly,
    autoRotate,
    micMuted,
    hudStatus,
    theme,
    sphereDensity,
    glowIntensity,
    orbStyle,
    handCursor,
    handRotationOffset,
    partOverrides,
    paused,
    userVoiceWavesEnabled,
    orbSpeechEffect,
  };

  const handTransformRef = useRef<{ yaw: number; pitch: number; zoom: number }>(
    handRotationOffset || { yaw: 0, pitch: 0, zoom: 1 }
  );
  useEffect(() => {
    if (handRotationOffset) {
      handTransformRef.current = handRotationOffset;
    }
  }, [handRotationOffset]);

  useEffect(() => {
    const onCursorMove = (evt: Event) => {
      const detail = (evt as CustomEvent<{ x: number; y: number; active: boolean }>).detail;
      const el = viewportCursorRef.current;
      if (!el || !detail) return;
      el.style.left = `${detail.x * 100}%`;
      el.style.top = `${detail.y * 100}%`;
    };
    const onTransformMove = (evt: Event) => {
      const detail = (evt as CustomEvent<{ yaw: number; pitch: number; zoom: number }>).detail;
      if (detail) {
        handTransformRef.current = detail;
      }
    };
    window.addEventListener("jarvis-hand-cursor", onCursorMove);
    window.addEventListener("jarvis-hand-transform", onTransformMove);
    return () => {
      window.removeEventListener("jarvis-hand-cursor", onCursorMove);
      window.removeEventListener("jarvis-hand-transform", onTransformMove);
    };
  }, []);

  const sampleAudioRef = useRef(sampleAudio);
  sampleAudioRef.current = sampleAudio;

  const onSelectPartRef = useRef(onSelectPart);
  onSelectPartRef.current = onSelectPart;

  const projectPartsMapRef = useRef<
    Map<
      string,
      {
        part: HologramPart;
        group: THREE.Group;
        solidMesh: THREE.Mesh;
        fresnelMesh: THREE.Mesh;
        edgeLines: THREE.LineSegments;
        guideLine: THREE.Line;
        currentExplode: number;
      }
    >
  >(new Map());

  const importedRootRef = useRef<THREE.Object3D | null>(null);
  const importedMeshesRef = useRef<
    Array<{
      node: THREE.Object3D;
      basePos: THREE.Vector3;
      explodeDir: THREE.Vector3;
      materials: THREE.Material[];
      partId: string;
    }>
  >([]);
  const importedExplodeRef = useRef(0);
  const projectRootRef = useRef<THREE.Group | null>(null);
  const rebuildProjectRef = useRef<(() => void) | null>(null);
  const rebuildCoreRef = useRef<((density: number) => void) | null>(null);

  // Subtle Hex Matrix Rain Backdrop (lightened center column so core stands out cleanly)
  useEffect(() => {
    const canvas = rainCanvasRef.current;
    if (!canvas || !showMatrixRain) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let disposed = false;
    let timerId = 0;

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      canvas.width = Math.max(300, parent.clientWidth);
      canvas.height = Math.max(240, parent.clientHeight);
    };
    resize();
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    const colSpacing = 48;
    const drops = new Array(44).fill(0).map((_, idx) => ({
      y: Math.random() * 600,
      speed: 12 + (idx % 5) * 5,
      len: 4 + (idx % 4),
    }));
    const hexChars = "0123456789ABCDEF";

    const drawRain = () => {
      if (disposed) return;
      if (document.hidden || stateRef.current.paused) {
        timerId = window.setTimeout(drawRain, 240);
        return;
      }
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const rainColor = stateRef.current.micMuted
        ? "#F43F5E"
        : stateRef.current.theme.matrixRain;

      ctx.font = "11px JetBrains Mono, monospace";
      const cols = Math.min(drops.length, Math.floor(canvas.width / colSpacing));
      for (let i = 0; i < cols; i++) {
        const x = i * colSpacing + 18;
        const distCenter = Math.abs(x - canvas.width / 2) / Math.max(1, canvas.width / 2);
        const alphaBase = distCenter < 0.34 ? 0.06 : 0.19;

        const d = drops[i];
        d.y += d.speed * 0.08;
        if (d.y > canvas.height + 90) {
          d.y = -40 - Math.random() * 120;
        }
        for (let k = 0; k < d.len; k++) {
          const ch = hexChars[(i * 7 + k * 3 + Math.floor(d.y / 14)) % hexChars.length];
          const py = d.y - k * 14;
          if (py < 0 || py > canvas.height) continue;
          ctx.fillStyle = rainColor;
          ctx.globalAlpha = k === 0 ? alphaBase * 1.3 : alphaBase * (1 - k / d.len);
          ctx.fillText(ch, x, py);
        }
      }
      ctx.globalAlpha = 1;
      timerId = window.setTimeout(drawRain, 95);
    };
    drawRain();

    return () => {
      disposed = true;
      clearTimeout(timerId);
      ro.disconnect();
    };
  }, [showMatrixRain]);

  // Main Three.js WebGL Scene (mounted once)
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = Math.max(320, container.clientWidth);
    const height = Math.max(260, container.clientHeight);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 100);
    camera.position.set(0, 0.16, 4.95);

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    });
    renderer.setSize(width, height);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);

    const isSoftwareGl = detectSoftwareGl(renderer);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));

    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;

    const ambient = new THREE.AmbientLight(0x88d8ff, 0.6);
    scene.add(ambient);
    const keyLight = new THREE.DirectionalLight(0x00e5ff, 1.8);
    keyLight.position.set(4, 6, 5);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0xf59e0b, 0.95);
    rimLight.position.set(-5, 3, -4);
    scene.add(rimLight);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.minDistance = 2.1;
    controls.maxDistance = 11;
    controls.minPolarAngle = 0;
    controls.maxPolarAngle = stateRef.current.mode === "project" ? Math.PI * 0.78 : Math.PI;

    // Project Mode Holodeck Grid Floor
    const projectEnvGroup = new THREE.Group();
    scene.add(projectEnvGroup);

    const gridHelper = new THREE.GridHelper(14, 24, 0x00e5ff, 0x0a2538);
    gridHelper.position.y = -1.95;
    const gMats = Array.isArray(gridHelper.material) ? gridHelper.material : [gridHelper.material];
    gMats.forEach((m) => {
      m.transparent = true;
      m.opacity = 0.25;
    });
    projectEnvGroup.add(gridHelper);

    const retRingGeo = new THREE.TorusGeometry(2.15, 0.01, 8, 96);
    const retRingMat = new THREE.MeshBasicMaterial({ color: 0x00e5ff, transparent: true, opacity: 0.4 });
    const retRing = new THREE.Mesh(retRingGeo, retRingMat);
    retRing.rotation.x = Math.PI / 2;
    retRing.position.y = -1.92;
    projectEnvGroup.add(retRing);

    // MODE A: Central Core Assembly (4 distinct visual architectures)
    const CORE_RADIUS = 0.98;
    const coreGroup = new THREE.Group();
    scene.add(coreGroup);

    const classicOrbGroup = new THREE.Group();
    coreGroup.add(classicOrbGroup);

    // Distinct custom orb cores (Green 2013 dial, Modern Jarvis Blue dial, Serious Purple Eyes plasma)
    const customOrbs = createDistinctOrbCores(coreGroup, renderer.capabilities.getMaxAnisotropy());

    const coreHitGeo = new THREE.SphereGeometry(CORE_RADIUS * 1.12, 24, 24);
    const coreHitMat = new THREE.MeshBasicMaterial({ visible: false });
    const coreHitMesh = new THREE.Mesh(coreHitGeo, coreHitMat);
    coreGroup.add(coreHitMesh);

    // Speaking Acoustic Crystal Spikes Overlay (classic mode)
    const spikeBaseGraph = buildGeodesicGraph(CORE_RADIUS * 1.02, 2);
    const spikeDisplacedVerts = spikeBaseGraph.baseVerts.map((v) => v.clone());
    const spikeEdgePos = new Float32Array(spikeBaseGraph.edges.length * 6);
    const spikeLineGeo = new THREE.BufferGeometry();
    spikeLineGeo.setAttribute("position", new THREE.BufferAttribute(spikeEdgePos, 3));
    const spikeLineMat = new THREE.LineBasicMaterial({
      color: 0xf0fdff,
      transparent: true,
      opacity: 0,
    });
    const spikeLines = new THREE.LineSegments(spikeLineGeo, spikeLineMat);
    classicOrbGroup.add(spikeLines);

    const crystalCoreGeo = new THREE.IcosahedronGeometry(CORE_RADIUS * 0.92, 2);
    const crystalCoreMat = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0,
      wireframe: true,
    });
    const crystalCoreMesh = new THREE.Mesh(crystalCoreGeo, crystalCoreMat);
    classicOrbGroup.add(crystalCoreMesh);

    // Smooth Radiating Acoustic Wave Rings Overlay (replaces protruding jagged wireframe net when orbSpeechEffect === "waves")
    const WAVE_RING_COUNT = 3;
    const WAVE_RING_SEGS = 96;
    const speechWaveGroup = new THREE.Group();
    speechWaveGroup.visible = false;
    classicOrbGroup.add(speechWaveGroup);
    const speechWaveRings: Array<{
      line: THREE.LineLoop;
      geo: THREE.BufferGeometry;
      mat: THREE.LineBasicMaterial;
      phaseOffset: number;
    }> = [];
    for (let r = 0; r < WAVE_RING_COUNT; r++) {
      const pos = new Float32Array(WAVE_RING_SEGS * 3);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
      });
      const line = new THREE.LineLoop(geo, mat);
      speechWaveGroup.add(line);
      speechWaveRings.push({
        line,
        geo,
        mat,
        phaseOffset: r / WAVE_RING_COUNT,
      });
    }

    // Calm outer orbiting micro-dots ring (classic mode)
    const outerDotsCount = 48;
    const outerDotGeo = new THREE.SphereGeometry(0.014, 6, 6);
    const outerDotMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.42 });
    const outerOrbitDots = new THREE.InstancedMesh(outerDotGeo, outerDotMat, outerDotsCount);
    outerOrbitDots.frustumCulled = false;
    const dotDummy = new THREE.Object3D();
    for (let i = 0; i < outerDotsCount; i++) {
      const angle = (i / outerDotsCount) * Math.PI * 2;
      const r = CORE_RADIUS + 0.16 + (i % 3) * 0.04;
      const tilt = Math.sin(i * 1.7) * 0.18;
      dotDummy.position.set(Math.cos(angle) * r, tilt, Math.sin(angle) * r);
      dotDummy.scale.setScalar(i % 4 === 0 ? 1.25 : 0.85);
      dotDummy.updateMatrix();
      outerOrbitDots.setMatrixAt(i, dotDummy.matrix);
    }
    outerOrbitDots.instanceMatrix.needsUpdate = true;
    classicOrbGroup.add(outerOrbitDots);

    let coreBaseVerts: THREE.Vector3[] = [];
    let coreDisplacedVerts: THREE.Vector3[] = [];
    let coreEdges: Array<[number, number]> = [];
    let coreLineGeo: THREE.BufferGeometry | null = null;
    let coreLines: THREE.LineSegments | null = null;
    let coreInstancedNodes: THREE.InstancedMesh | null = null;

    const orbPalInit = getOrbPalette(stateRef.current.orbStyle || "green", stateRef.current.theme);
    const coreWireMat = new THREE.LineBasicMaterial({
      color: new THREE.Color(orbPalInit.wire),
      transparent: true,
      opacity: 0.55,
    });
    const coreNodeGeo = new THREE.SphereGeometry(0.015, 8, 8);
    const coreNodeMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(orbPalInit.node),
    });

    const buildCoreSphere = (density: number) => {
      if (coreLines) {
        classicOrbGroup.remove(coreLines);
        coreLineGeo?.dispose();
      }
      if (coreInstancedNodes) {
        classicOrbGroup.remove(coreInstancedNodes);
        coreInstancedNodes.dispose();
      }

      const graph = buildGeodesicGraph(CORE_RADIUS, density);
      coreBaseVerts = graph.baseVerts;
      coreDisplacedVerts = graph.baseVerts.map((v) => v.clone());
      coreEdges = graph.edges;

      const edgePositions = new Float32Array(coreEdges.length * 6);
      for (let i = 0; i < coreEdges.length; i++) {
        const [a, b] = coreEdges[i];
        const va = coreBaseVerts[a];
        const vb = coreBaseVerts[b];
        edgePositions[i * 6] = va.x;
        edgePositions[i * 6 + 1] = va.y;
        edgePositions[i * 6 + 2] = va.z;
        edgePositions[i * 6 + 3] = vb.x;
        edgePositions[i * 6 + 4] = vb.y;
        edgePositions[i * 6 + 5] = vb.z;
      }

      coreLineGeo = new THREE.BufferGeometry();
      coreLineGeo.setAttribute("position", new THREE.BufferAttribute(edgePositions, 3));
      coreLines = new THREE.LineSegments(coreLineGeo, coreWireMat);
      classicOrbGroup.add(coreLines);

      coreInstancedNodes = new THREE.InstancedMesh(coreNodeGeo, coreNodeMat, coreBaseVerts.length);
      coreInstancedNodes.frustumCulled = false;
      const dummy = new THREE.Object3D();
      coreBaseVerts.forEach((v, idx) => {
        dummy.position.copy(v);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        coreInstancedNodes!.setMatrixAt(idx, dummy.matrix);
      });
      coreInstancedNodes.instanceMatrix.needsUpdate = true;
      classicOrbGroup.add(coreInstancedNodes);
    };

    rebuildCoreRef.current = buildCoreSphere;
    buildCoreSphere(stateRef.current.sphereDensity || 3);

    // MODE B: Next-Gen Holographic Project Assembly
    const projectRoot = new THREE.Group();
    projectRootRef.current = projectRoot;
    scene.add(projectRoot);

    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    const _scratchDummy = new THREE.Object3D();
    const _scratchVec = new THREE.Vector3();
    const _scratchQuat = new THREE.Quaternion();
    const _hoverTargetLocal = new THREE.Vector3();
    const _hoverCurrentLocal = new THREE.Vector3();
    let hoverActive = false;
    let hoverStrength = 0;

    const onPointerMove = (ev: PointerEvent) => {
      if (stateRef.current.mode !== "core") {
        hoverActive = false;
        return;
      }
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObject(coreHitMesh, false);
      if (hits.length > 0) {
        _hoverTargetLocal.copy(hits[0].point);
        coreGroup.worldToLocal(_hoverTargetLocal);
        hoverActive = true;
      } else {
        hoverActive = false;
      }
    };

    const onPointerLeave = () => {
      hoverActive = false;
    };

    const onPointerDown = (ev: PointerEvent) => {
      if (stateRef.current.mode !== "project") return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointerNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const meshes: THREE.Object3D[] = [];
      projectPartsMapRef.current.forEach((entry) => {
        if (entry.group.visible) meshes.push(entry.solidMesh);
      });
      importedMeshesRef.current.forEach((entry) => {
        if (entry.node.visible) meshes.push(entry.node);
      });
      const hits = raycaster.intersectObjects(meshes, false);
      if (hits.length > 0) {
        const hitPartId = String(hits[0].object.userData.partId || "");
        if (hitPartId) {
          onSelectPartRef.current(hitPartId);
        }
      }
    };

    renderer.domElement.addEventListener("pointermove", onPointerMove);
    renderer.domElement.addEventListener("pointerleave", onPointerLeave);
    renderer.domElement.addEventListener("pointerdown", onPointerDown);

    const ro = new ResizeObserver(() => {
      if (!container) return;
      const w = Math.max(240, container.clientWidth);
      const h = Math.max(220, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(container);

    let disposed = false;
    let rafId = 0;
    let timerId = 0;
    let lastTime = performance.now();
    let lastCalloutSync = 0;
    let currentEnergy = 0;
    let speakStrength = 0;
    let soundSpinPhase = 0;

    let lastMode: HologramViewportMode = stateRef.current.mode;

    const onVisibilityChange = () => {
      if (!document.hidden) {
        lastTime = performance.now();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    const tick = () => {
      if (disposed) return;
      const now = performance.now();
      const s = stateRef.current;
      if (s.paused || document.hidden) {
        lastTime = now;
        timerId = window.setTimeout(() => {
          if (!disposed) rafId = requestAnimationFrame(tick);
        }, 140);
        return;
      }
      const dt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;

      const isProject = s.mode === "project";
      if (s.mode !== lastMode) {
        lastMode = s.mode;
        controls.maxPolarAngle = isProject ? Math.PI * 0.78 : Math.PI;
        if (isProject) {
          camera.position.set(0, 1.45, 7.6);
          controls.target.set(0, 0, 0);
        } else {
          camera.position.set(0, 0.16, 4.95);
          controls.target.set(0, 0, 0);
        }
        controls.update();
      }
      coreGroup.visible = !isProject;
      projectRoot.visible = isProject;
      projectEnvGroup.visible = isProject;

      // Sample real-time continuous audio / voice level (smoothly damped to prevent harsh jitter)
      const audio = sampleAudioRef.current();
      const voiceVis = computeVoiceVisualState({
        micMuted: s.micMuted,
        hudStatus: s.hudStatus,
        gatedEnergy: audio.gatedEnergy,
        speakingTts: audio.speakingTts,
        vadActive: audio.vadActive,
        userVoiceWavesEnabled: s.userVoiceWavesEnabled !== false,
      });
      currentEnergy = THREE.MathUtils.damp(currentEnergy, voiceVis.targetEnergy, 6.5, dt);
      speakStrength = THREE.MathUtils.damp(speakStrength, voiceVis.isSpeakingVisual ? 1 : 0, 5.5, dt);
      const dotsActive = !s.micMuted && voiceVis.orbReactive && currentEnergy > 0.015;
      const activeBands = voiceVis.orbReactive || speakStrength > 0.05 ? audio.bands : ZERO_BANDS;

      // Drive the 28-bar horizontal equalizer directly via refs
      for (let i = 0; i < 28; i++) {
        const bar = eqBarsRef.current[i];
        if (!bar) continue;
        if (s.micMuted) {
          bar.style.height = "2px";
          bar.style.backgroundColor = "#F43F5E";
          bar.style.opacity = "0.85";
        } else if (voiceVis.barsActive || (s.userVoiceWavesEnabled !== false && speakStrength > 0.12)) {
          const band = activeBands[i] ?? (currentEnergy * 0.65 + speakStrength * 0.35);
          const px = Math.round(3 + Math.min(1, band * 1.15 + currentEnergy * 0.35 + speakStrength * 0.25) * 21);
          bar.style.height = `${px}px`;
          bar.style.backgroundColor = audio.speakingTts ? "#F59E0B" : s.theme.accent;
          bar.style.opacity = "0.96";
        } else {
          bar.style.height = "3px";
          bar.style.backgroundColor = s.theme.accent;
          bar.style.opacity = "0.45";
        }
      }

      const liveHandRot = handTransformRef.current;
      if (Math.abs(liveHandRot.yaw) > 0.001 || Math.abs(liveHandRot.pitch) > 0.001) {
        const targetGroup = isProject ? projectRoot : coreGroup;
        targetGroup.rotation.y = THREE.MathUtils.damp(targetGroup.rotation.y, liveHandRot.yaw, 5, dt);
        targetGroup.rotation.x = THREE.MathUtils.damp(targetGroup.rotation.x, liveHandRot.pitch, 5, dt);
      }

      if (!isProject) {
        const activeStyle = s.orbStyle || "green";
        const isClassic = activeStyle === "classic";
        classicOrbGroup.visible = isClassic;

        // Smooth hover sub-orb interpolation (used across classic geodesic core & subtle parallax for custom orbs)
        hoverStrength = THREE.MathUtils.damp(hoverStrength, hoverActive ? 1 : 0, 12, dt);
        if (hoverStrength > 0.02) {
          _hoverCurrentLocal.lerp(_hoverTargetLocal, Math.min(1, dt * 16));
        }

        if (isClassic) {
          if (s.micMuted) {
            coreWireMat.color.set("#E11D48");
            coreWireMat.opacity = 0.62;
            coreNodeMat.color.set("#FB7185");
            outerDotMat.color.set("#FB7185");
          } else {
            const pal = getOrbPalette("classic", s.theme);
            coreWireMat.color.set(pal.wire);
            coreWireMat.opacity = dotsActive ? 0.72 : 0.44;
            coreNodeMat.color.set(pal.node);
            outerDotMat.color.set(pal.dot);
          }

          outerOrbitDots.rotation.y += dt * (dotsActive ? 0.65 + currentEnergy * 1.4 : 0.14);
          outerOrbitDots.rotation.z = Math.sin(now * 0.0005) * 0.06;

          if (dotsActive || speakStrength > 0.08) {
            soundSpinPhase += dt * (0.85 + currentEnergy * 1.45 + speakStrength * 0.65);
            coreGroup.rotation.y += dt * (0.24 + currentEnergy * 0.42);
            coreGroup.rotation.x = Math.sin(soundSpinPhase * 0.3) * 0.032;
          }

          if (coreInstancedNodes && coreLineGeo) {
            const linePosAttr = coreLineGeo.attributes.position as THREE.BufferAttribute;
            const amp = dotsActive ? currentEnergy * 0.045 : 0;

            for (let i = 0; i < coreBaseVerts.length; i++) {
              const bv = coreBaseVerts[i];
              const wave =
                amp > 0
                  ? Math.sin(bv.x * 3.1 + soundSpinPhase * 2.5) *
                    Math.cos(bv.y * 2.8 - soundSpinPhase * 2.0) *
                    amp
                  : 0;

              let hoverBump = 0;
              if (hoverStrength > 0.02) {
                const dist = bv.distanceTo(_hoverCurrentLocal);
                if (dist < 0.44) {
                  const influence = 1 - dist / 0.44;
                  hoverBump = Math.sin(influence * Math.PI) * 0.19 * hoverStrength;
                }
              }

              const scaleRad = 1 + wave + hoverBump;
              const dv = coreDisplacedVerts[i];
              dv.copy(bv).multiplyScalar(scaleRad);

              _scratchDummy.position.copy(dv);
              const nodeScale = dotsActive ? 1 + Math.max(0, wave * 3.2) + hoverBump * 2 : 1 + hoverBump * 2;
              _scratchDummy.scale.setScalar(nodeScale);
              _scratchDummy.updateMatrix();
              coreInstancedNodes.setMatrixAt(i, _scratchDummy.matrix);
            }
            coreInstancedNodes.instanceMatrix.needsUpdate = true;

            for (let e = 0; e < coreEdges.length; e++) {
              const [a, b] = coreEdges[e];
              const va = coreDisplacedVerts[a];
              const vb = coreDisplacedVerts[b];
              linePosAttr.setXYZ(e * 2, va.x, va.y, va.z);
              linePosAttr.setXYZ(e * 2 + 1, vb.x, vb.y, vb.z);
            }
            linePosAttr.needsUpdate = true;
          }

          const effectVisuals = resolveOrbSpeechEffectVisuals({
            effect: s.orbSpeechEffect,
            micMuted: s.micMuted,
            speakStrength,
            currentEnergy,
          });

          if (effectVisuals.showSpikes) {
            spikeLines.visible = true;
            crystalCoreMesh.visible = effectVisuals.showCrystalCore;
            spikeLineMat.opacity = Math.min(0.75, 0.2 + speakStrength * 0.48);
            spikeLineMat.color.set(s.micMuted ? "#FB7185" : "#E0FBFF");
            crystalCoreMat.opacity = speakStrength * 0.28;
            crystalCoreMat.color.set(s.micMuted ? "#F43F5E" : "#38BDF8");
            crystalCoreMesh.scale.setScalar(1 + speakStrength * 0.045);
            const spAttr = spikeLineGeo.attributes.position as THREE.BufferAttribute;
            const phase = now * 0.0042;
            for (let i = 0; i < spikeBaseGraph.baseVerts.length; i++) {
              const bv = spikeBaseGraph.baseVerts[i];
              const band = activeBands[i % 28] ?? 0.3;
              const pulse = Math.abs(Math.sin(i * 2.1 + phase + bv.y * 4.2));
              const spikeLen = speakStrength * (0.035 + pulse * 0.11 + band * 0.085);
              spikeDisplacedVerts[i].copy(bv).multiplyScalar(1 + spikeLen);
            }
            for (let e = 0; e < spikeBaseGraph.edges.length; e++) {
              const [a, b] = spikeBaseGraph.edges[e];
              const va = spikeDisplacedVerts[a];
              const vb = spikeDisplacedVerts[b];
              spAttr.setXYZ(e * 2, va.x, va.y, va.z);
              spAttr.setXYZ(e * 2 + 1, vb.x, vb.y, vb.z);
            }
            spAttr.needsUpdate = true;
          } else {
            spikeLines.visible = false;
            crystalCoreMesh.visible = false;
          }

          if (effectVisuals.showWaveRings) {
            speechWaveGroup.visible = true;
            coreGroup.getWorldQuaternion(_scratchQuat).invert().multiply(camera.quaternion);
            speechWaveGroup.quaternion.copy(_scratchQuat);
            const pal = getOrbPalette("classic", s.theme);
            const waveColor = s.micMuted ? "#FB7185" : pal.wire;
            const drive = Math.min(1, Math.max(speakStrength, currentEnergy * 1.15));
            const cycleTime = now * 0.00048;

            for (let r = 0; r < speechWaveRings.length; r++) {
              const ring = speechWaveRings[r];
              const phase = (cycleTime + ring.phaseOffset) % 1;
              const baseRadius = CORE_RADIUS * (1.07 + phase * (0.34 + drive * 0.16));
              const fadeEnvelope = Math.sin(phase * Math.PI);
              ring.mat.color.set(waveColor);
              ring.mat.opacity = Math.min(0.68, fadeEnvelope * (0.2 + drive * 0.44));

              const attr = ring.geo.attributes.position as THREE.BufferAttribute;
              for (let i = 0; i < WAVE_RING_SEGS; i++) {
                const theta = (i / WAVE_RING_SEGS) * Math.PI * 2;
                const bandIdx = Math.floor((i / WAVE_RING_SEGS) * 28) % 28;
                const band = activeBands[bandIdx] ?? 0;
                const harmonic =
                  Math.sin(theta * 6 + now * 0.005 + r * 2.1) * 0.012 +
                  Math.cos(theta * 10 - now * 0.0038 + r * 1.4) * 0.008;
                const radius = baseRadius + (harmonic + band * 0.055) * (0.35 + drive * 0.85);
                attr.setXYZ(i, Math.cos(theta) * radius, Math.sin(theta) * radius, 0);
              }
              attr.needsUpdate = true;
            }
          } else {
            speechWaveGroup.visible = false;
          }
        } else if (Math.abs(liveHandRot.yaw) <= 0.001 && Math.abs(liveHandRot.pitch) <= 0.001) {
          // Return coreGroup smoothly to default orientation when hand tracking isn't rotating it
          coreGroup.rotation.x = THREE.MathUtils.damp(coreGroup.rotation.x, 0, 8, dt);
          coreGroup.rotation.y = THREE.MathUtils.damp(coreGroup.rotation.y, 0, 8, dt);
        }

        customOrbs.update({
          style: activeStyle,
          now,
          dt,
          currentEnergy,
          speakStrength,
          dotsActive,
          micMuted: s.micMuted,
          glowIntensity: s.glowIntensity,
          bands: activeBands,
          hoverStrength,
          hoverLocal: _hoverCurrentLocal,
          handYaw: liveHandRot.yaw || 0,
          handPitch: liveHandRot.pitch || 0,
        });
      } else {
        // Project Hologram Mode
        keyLight.color.set(s.theme.accent);
        retRingMat.color.set(s.theme.accent);
        retRing.rotation.z += dt * 0.25;

        if (s.autoRotate && !liveHandRot.yaw) {
          projectRoot.rotation.y += dt * 0.22;
        }
        const nextCallouts: ProjectedCallout[] = [];
        const w = renderer.domElement.clientWidth || width;
        const h = renderer.domElement.clientHeight || height;

        projectPartsMapRef.current.forEach((entry, partId) => {
          const ov = s.partOverrides?.[partId];
          const p = entry.part;
          const visible = ov?.visible ?? p.visible;
          entry.group.visible = visible;
          entry.guideLine.visible = visible && s.explodeFactor > 0.03;

          entry.currentExplode = THREE.MathUtils.damp(entry.currentExplode, s.explodeFactor, 6.5, dt);
          const basePos = ov?.basePosition ?? p.basePosition;
          const baseRot = ov?.baseRotation ?? p.baseRotation;
          const partScale = ov?.scale ?? p.scale;

          const tx = basePos[0] + p.explodeVector[0] * entry.currentExplode;
          const ty = basePos[1] + p.explodeVector[1] * entry.currentExplode;
          const tz = basePos[2] + p.explodeVector[2] * entry.currentExplode;

          entry.group.position.set(tx, ty, tz);
          entry.group.rotation.set(baseRot[0], baseRot[1], baseRot[2]);
          entry.group.scale.setScalar(partScale);

          const linePos = entry.guideLine.geometry.attributes.position as THREE.BufferAttribute;
          linePos.setXYZ(0, basePos[0], basePos[1], basePos[2]);
          linePos.setXYZ(1, tx, ty, tz);
          linePos.needsUpdate = true;

          const isSelected = s.selectedPartId === partId;
          const solidMat = entry.solidMesh.material as THREE.MeshPhysicalMaterial;
          const fresnelMat = entry.fresnelMesh.material as THREE.ShaderMaterial;
          const lineMat = entry.edgeLines.material as THREE.LineBasicMaterial;

          solidMat.visible = !s.wireframeOnly;
          if (ov?.color) solidMat.color.set(ov.color);
          solidMat.emissive.set(isSelected ? s.theme.accent : "#000000");
          solidMat.emissiveIntensity = isSelected ? 0.35 : 0;

          fresnelMat.uniforms.uTime.value = now * 0.001;
          fresnelMat.uniforms.uColor.value.set(isSelected ? "#FBBF24" : ov?.wireframeColor || p.wireframeColor);
          fresnelMat.uniforms.uIntensity.value = isSelected ? 1.25 : 0.75 * s.glowIntensity;

          if (isSelected) {
            lineMat.color.set("#FFFFFF");
            lineMat.opacity = 1.0;
          } else {
            lineMat.color.set(ov?.wireframeColor || p.wireframeColor);
            lineMat.opacity = 0.88;
          }

          if (visible && now - lastCalloutSync > 90) {
            entry.group.getWorldPosition(_scratchVec);
            _scratchVec.project(camera);
            if (_scratchVec.z < 1) {
              const sx = ((_scratchVec.x + 1) / 2) * w;
              const sy = ((-_scratchVec.y + 1) / 2) * h;
              if (sx > 32 && sx < w - 32 && sy > 32 && sy < h - 32) {
                const collides = nextCallouts.some(
                  (prev) => Math.abs(prev.x - sx) < 92 && Math.abs(prev.y - sy) < 38
                );
                if (!collides || isSelected) {
                  nextCallouts.push({
                    id: partId,
                    name: p.name,
                    label: p.telemetryLabel,
                    value: p.telemetryValue,
                    x: sx,
                    y: collides ? Math.max(36, sy - 42) : sy,
                    selected: isSelected,
                  });
                }
              }
            }
          }
        });

        if (importedMeshesRef.current.length > 0) {
          importedExplodeRef.current = THREE.MathUtils.damp(importedExplodeRef.current, s.explodeFactor, 6.5, dt);
          const ef = importedExplodeRef.current;
          for (const item of importedMeshesRef.current) {
            item.node.position.set(
              item.basePos.x + item.explodeDir.x * ef,
              item.basePos.y + item.explodeDir.y * ef,
              item.basePos.z + item.explodeDir.z * ef
            );
            const isSel = s.selectedPartId === item.partId;
            for (const mat of item.materials) {
              if ("wireframe" in mat && typeof (mat as THREE.MeshStandardMaterial).wireframe === "boolean") {
                (mat as THREE.MeshStandardMaterial).wireframe = s.wireframeOnly;
              }
              if ("emissive" in mat && (mat as THREE.MeshStandardMaterial).emissive) {
                (mat as THREE.MeshStandardMaterial).emissive.set(isSel ? s.theme.accent : "#000000");
                (mat as THREE.MeshStandardMaterial).emissiveIntensity = isSel ? 0.35 : 0;
              }
            }
          }
        }

        if (now - lastCalloutSync > 90) {
          lastCalloutSync = now;
          setCallouts(nextCallouts);
        }
      }

      controls.update();
      renderer.render(scene, camera);

      (window as unknown as Record<string, unknown>).__JARVIS_HOLOGRAM__ = {
        mode: s.mode,
        orbStyle: s.orbStyle || "green",
        orbSpeechEffect: s.orbSpeechEffect || "waves",
        spikeLinesVisible: spikeLines.visible,
        crystalCoreVisible: crystalCoreMesh.visible,
        waveRingsVisible: speechWaveGroup.visible,
        micMuted: s.micMuted,
        audioEnergy: Number(currentEnergy.toFixed(3)),
        speakStrength: Number(speakStrength.toFixed(2)),
        hoverSubOrbActive: false,
        dotsMoving: dotsActive,
        explodeFactor: Number(s.explodeFactor.toFixed(2)),
        selectedPartId: s.selectedPartId,
        partsCount: projectPartsMapRef.current.size,
        themeId: s.theme.id,
        isSoftwareGl,
      };

      if (isSoftwareGl) {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        if (typeof gl.fenceSync === "function") {
          const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
          if (sync) gl.deleteSync(sync);
        }
        timerId = window.setTimeout(() => {
          if (!disposed) rafId = requestAnimationFrame(tick);
        }, 70);
      } else {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);

    rebuildProjectRef.current = () => {
      projectPartsMapRef.current.forEach((entry) => {
        entry.solidMesh.geometry.dispose();
        (entry.solidMesh.material as THREE.Material).dispose();
        (entry.fresnelMesh.material as THREE.Material).dispose();
        entry.edgeLines.geometry.dispose();
        (entry.edgeLines.material as THREE.Material).dispose();
        entry.guideLine.geometry.dispose();
        (entry.guideLine.material as THREE.Material).dispose();
      });
      projectPartsMapRef.current.clear();
      if (importedRootRef.current) {
        importedRootRef.current.traverse((child) => {
          if (child instanceof THREE.Mesh || child instanceof THREE.Points || child instanceof THREE.LineSegments) {
            child.geometry?.dispose();
            const mats = Array.isArray(child.material) ? child.material : [child.material];
            mats.forEach((m) => m?.dispose?.());
          }
        });
        importedRootRef.current = null;
      }
      importedMeshesRef.current = [];
      importedExplodeRef.current = 0;
      while (projectRoot.children.length > 0) {
        projectRoot.remove(projectRoot.children[0]);
      }
    };

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      cancelAnimationFrame(rafId);
      clearTimeout(timerId);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      controls.dispose();
      rebuildProjectRef.current?.();
      customOrbs.dispose();
      coreHitGeo.dispose();
      coreHitMat.dispose();
      spikeLineGeo.dispose();
      spikeLineMat.dispose();
      crystalCoreGeo.dispose();
      crystalCoreMat.dispose();
      for (const ring of speechWaveRings) {
        ring.geo.dispose();
        ring.mat.dispose();
      }
      outerDotGeo.dispose();
      outerDotMat.dispose();
      coreLineGeo?.dispose();
      coreWireMat.dispose();
      coreNodeGeo.dispose();
      coreNodeMat.dispose();
      retRingGeo.dispose();
      retRingMat.dispose();
      envTex.dispose();
      pmrem.dispose();
      renderer.dispose();
    };
  }, []);

  // Rebuild sphere density smoothly if changed in Appearance settings
  useEffect(() => {
    rebuildCoreRef.current?.(sphereDensity);
  }, [sphereDensity]);

  // Populate Hologram Parts OR Load Universal Imported 3D Assets (23 formats + converted .blend)
  useEffect(() => {
    const projectRoot = projectRootRef.current;
    if (!projectRoot) return;
    rebuildProjectRef.current?.();
    if (!blueprint) {
      setCallouts([]);
      setImportedStatus(null);
      return;
    }

    let cancelled = false;
    const imp = blueprint.importedModel;
    const ext = imp ? extractModelExtension(imp.ext || imp.name) : "";
    const shouldLoadRealMesh = Boolean(imp && imp.url);

    if (shouldLoadRealMesh && imp) {
      setCallouts([]);
      setImportedStatus({
        loading: true,
        label: `${imp.formatLabel} (${ext.toUpperCase()})`,
        detail: `Decoding ${imp.name}...`,
      });
      const loadExt = imp.convertedFromBlend ? ".glb" : ext;
      void load3DObjectFromSource({
        ext: loadExt,
        url: imp.url,
        name: imp.name,
        accentColor: blueprint.accentColor || stateRef.current.theme.accent,
        wireframe: stateRef.current.wireframeOnly,
      })
        .then((loaded) => {
          if (cancelled || projectRootRef.current !== projectRoot) {
            loaded.object.traverse((child) => {
              if (child instanceof THREE.Mesh || child instanceof THREE.Points || child instanceof THREE.LineSegments) {
                child.geometry?.dispose();
                const mats = Array.isArray(child.material) ? child.material : [child.material];
                mats.forEach((m) => m?.dispose?.());
              }
            });
            return;
          }
          const rootObj = loaded.object;
          const box = new THREE.Box3().setFromObject(rootObj);
          const center = new THREE.Vector3();
          const size = new THREE.Vector3();
          if (!box.isEmpty()) {
            box.getCenter(center);
            box.getSize(size);
            const maxDim = Math.max(0.001, size.x, size.y, size.z);
            const scale = 2.6 / maxDim;
            rootObj.position.sub(center.clone().multiplyScalar(scale));
            rootObj.scale.multiplyScalar(scale);
          }
          projectRoot.add(rootObj);
          importedRootRef.current = rootObj;

          const collected: Array<{
            node: THREE.Object3D;
            basePos: THREE.Vector3;
            explodeDir: THREE.Vector3;
            materials: THREE.Material[];
            partId: string;
          }> = [];
          let idx = 0;
          rootObj.traverse((child) => {
            if (child instanceof THREE.Mesh || child instanceof THREE.Points || child instanceof THREE.LineSegments) {
              const partId = child.name || `imp-mesh-${idx}`;
              child.userData.partId = partId;
              const basePos = child.position.clone();
              const dir = basePos.clone();
              if (dir.lengthSq() < 0.0004) {
                const ang = (idx * 2.39996) % (Math.PI * 2);
                dir.set(Math.cos(ang), (idx % 3 - 1) * 0.45, Math.sin(ang));
              }
              dir.normalize().multiplyScalar(1.35);
              const mats = Array.isArray(child.material) ? child.material : child.material ? [child.material] : [];
              collected.push({ node: child, basePos, explodeDir: dir, materials: mats, partId });
              idx++;
            }
          });
          importedMeshesRef.current = collected;

          setImportedStatus({
            loading: false,
            label: imp.convertedFromBlend
              ? "Blender GLB"
              : loaded.blendInfo
              ? `Blender v${loaded.blendInfo.blenderVersion}`
              : loaded.formatLabel,
            detail: `${loaded.meshCount} mesh${loaded.meshCount === 1 ? "" : "es"} · ${loaded.vertexCount.toLocaleString()} verts${loaded.triangleCount ? ` · ${loaded.triangleCount.toLocaleString()} tris` : ""}`,
          });
        })
        .catch((err) => {
          if (cancelled) return;
          setImportedStatus({
            loading: false,
            label: imp.formatLabel,
            error: `Could not render ${imp.name}: ${err instanceof Error ? err.message : String(err)}`,
          });
        });
      return () => {
        cancelled = true;
      };
    }

    setImportedStatus(null);

    for (const part of blueprint.parts) {
      const partGroup = new THREE.Group();
      const geom = createGeometryForPart(part);

      const solidMat = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(part.color),
        metalness: part.metalness,
        roughness: part.roughness,
        transparent: true,
        opacity: Math.min(0.42, part.opacity),
        clearcoat: 0.4,
        clearcoatRoughness: 0.25,
      });
      const solidMesh = new THREE.Mesh(geom, solidMat);
      solidMesh.userData.partId = part.id;
      partGroup.add(solidMesh);

      const fresnelMat = createHologramFresnelMaterial(part.wireframeColor);
      const fresnelMesh = new THREE.Mesh(geom, fresnelMat);
      fresnelMesh.scale.setScalar(1.015);
      partGroup.add(fresnelMesh);

      const edgesGeo = new THREE.EdgesGeometry(geom, 18);
      const edgesMat = new THREE.LineBasicMaterial({
        color: new THREE.Color(part.wireframeColor),
        transparent: true,
        opacity: 0.88,
      });
      const edgeLines = new THREE.LineSegments(edgesGeo, edgesMat);
      partGroup.add(edgeLines);

      partGroup.position.set(...part.basePosition);
      partGroup.rotation.set(...part.baseRotation);
      partGroup.scale.setScalar(part.scale);
      projectRoot.add(partGroup);

      const guideGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(...part.basePosition),
        new THREE.Vector3(...part.basePosition),
      ]);
      const guideMat = new THREE.LineBasicMaterial({
        color: new THREE.Color(stateRef.current.theme.accent),
        transparent: true,
        opacity: 0.45,
      });
      const guideLine = new THREE.Line(guideGeo, guideMat);
      projectRoot.add(guideLine);

      projectPartsMapRef.current.set(part.id, {
        part,
        group: partGroup,
        solidMesh,
        fresnelMesh,
        edgeLines,
        guideLine,
        currentExplode: stateRef.current.explodeFactor,
      });
    }
    return () => {
      cancelled = true;
    };
  }, [blueprint]);

  const orbPal = getOrbPalette(orbStyle, theme);
  const glowColor = micMuted ? "rgba(225, 29, 72, 0.32)" : `${orbPal.glow}48`;

  return (
    <div
      data-testid="orbital-display"
      onDoubleClick={onToggleMicMute}
      onDragOver={(e) => {
        if (!onImport3DFile) return;
        e.preventDefault();
        setDragHover(true);
      }}
      onDragLeave={() => setDragHover(false)}
      onDrop={(e) => {
        if (!onImport3DFile) return;
        e.preventDefault();
        setDragHover(false);
        const file = e.dataTransfer.files?.[0];
        if (file) onImport3DFile(file);
      }}
      title="Double-click the orbital display to toggle microphone [F4]"
      className="relative w-full h-full overflow-hidden select-none flex flex-col items-center justify-center"
    >
      {dragHover && (
        <div
          className="pointer-events-none absolute inset-3 z-30 rounded-xl border-2 border-dashed flex items-center justify-center font-mono text-xs uppercase tracking-[0.2em] bg-black/50"
          style={{ borderColor: theme.accent, color: theme.accent }}
        >
          Drop 3D / .blend File to Project Hologram
        </div>
      )}
      {/* Subtle Hex Matrix Rain Backdrop */}
      {showMatrixRain && (
        <canvas
          ref={rainCanvasRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 w-full h-full"
        />
      )}

      {/* Radial Volumetric Core Halo */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 m-auto w-[360px] h-[360px] max-w-[72%] max-h-[68%] rounded-full transition-colors duration-300"
        style={{
          background: `radial-gradient(circle at center, ${glowColor} 0%, transparent 66%)`,
          opacity: glowIntensity,
        }}
      />

      {/* Isolated Three.js Canvas Mount */}
      <div
        ref={mountRef}
        className="w-full flex-1 min-h-0 cursor-grab active:cursor-grabbing relative z-10"
      />

      {/* Bottom Centered J A R V I S Wordmark + Interactive Status + Live Transcript + 28-Bar Audio Visualizer */}
      {mode === "core" && (
        <div className="relative z-10 pb-5 pt-1 flex flex-col items-center gap-2.5 pointer-events-none">
          <div
            className="font-display text-2xl sm:text-[26px] font-semibold tracking-[0.42em] pl-[0.42em]"
            style={{ color: theme.textPrimary }}
          >
            JARVIS
          </div>

          <button
            type="button"
            data-testid="core-status-pill"
            onClick={() => onToggleDictation?.()}
            title={
              isDictating
                ? "Click to finish speaking & send command"
                : micMuted
                ? "Click to unmute & speak"
                : "Click to dictate a voice command directly"
            }
            className="pointer-events-auto inline-flex items-center gap-2 px-4 py-1 rounded-full border text-[11px] font-mono tracking-[0.14em] cursor-pointer hover:brightness-110 transition-all"
            style={{
              backgroundColor: micMuted
                ? "rgba(127, 29, 29, 0.25)"
                : isDictating
                ? "rgba(6, 78, 59, 0.42)"
                : "rgba(4, 15, 28, 0.85)",
              borderColor: micMuted
                ? "rgba(244, 63, 94, 0.6)"
                : isDictating
                ? "#10B981"
                : theme.borderStrong,
              color: micMuted
                ? "#FB7185"
                : isDictating
                ? "#34D399"
                : hudStatus === "SPEAKING"
                ? "#F59E0B"
                : theme.accent,
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{
                backgroundColor: micMuted
                  ? "#F43F5E"
                  : isDictating
                  ? "#34D399"
                  : hudStatus === "SPEAKING"
                  ? "#F59E0B"
                  : "#10B981",
              }}
            />
            <span>{isDictating ? "LISTENING · TAP TO SEND" : hudStatus}</span>
          </button>

          {liveTranscript && (
            <div
              data-testid="live-voice-transcript"
              className="max-w-[85%] px-3 py-1 rounded-lg border text-[11px] font-mono truncate"
              style={{
                backgroundColor: "rgba(4, 15, 28, 0.88)",
                borderColor: theme.border,
                color: theme.textPrimary,
              }}
            >
              Hearing: <span style={{ color: theme.accent }}>{liveTranscript}</span>
            </div>
          )}

          <div
            aria-label="Audio voice level visualizer"
            className="h-7 flex items-center justify-center gap-1"
          >
            {Array.from({ length: 28 }).map((_, idx) => (
              <div
                key={idx}
                ref={(el) => {
                  eqBarsRef.current[idx] = el;
                }}
                className="w-[5px] rounded-full transition-[height] duration-75"
                style={{
                  height: "3px",
                  backgroundColor: micMuted ? "#F43F5E" : theme.accent,
                  opacity: micMuted ? 0.85 : 0.45,
                }}
              />
            ))}
          </div>
        </div>
      )}

      {/* Projected 3D Telemetry Callouts in Project Hologram Mode */}
      {mode === "project" && blueprint && (
        <div className="pointer-events-none absolute inset-0 overflow-hidden z-10">
          {callouts.slice(0, 6).map((c) => (
            <div
              key={c.id}
              style={{
                transform: `translate(${Math.round(c.x)}px, ${Math.round(c.y)}px)`,
                borderColor: c.selected ? "#FBBF24" : theme.borderStrong,
              }}
              className="absolute -translate-x-1/2 -translate-y-8 px-2 py-1 rounded border text-[10px] font-mono leading-tight bg-[#040B14]/85 text-slate-100"
            >
              <div className="font-semibold tracking-wider">{c.label}</div>
              <div className="text-[9px] opacity-85">{c.value}</div>
            </div>
          ))}
        </div>
      )}

      {/* Imported 3D Asset Format / Loading Status Badge */}
      {mode === "project" && importedStatus && (
        <div
          data-testid="hologram-imported-badge"
          className="pointer-events-none absolute top-3 left-3 z-20 px-2.5 py-1 rounded border text-[10px] font-mono bg-[#040B14]/88 flex items-center gap-2"
          style={{
            borderColor: importedStatus.error ? "rgba(244,63,94,0.6)" : theme.borderStrong,
            color: importedStatus.error ? "#FDA4AF" : theme.accent,
          }}
        >
          <span className="font-semibold uppercase tracking-wider">{importedStatus.label}</span>
          {importedStatus.detail && <span className="text-slate-300">{importedStatus.detail}</span>}
          {importedStatus.error && <span className="text-rose-300">{importedStatus.error}</span>}
        </div>
      )}

      {/* Empty State for Hologram Blueprint */}
      {mode === "project" && !blueprint && (
        <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center p-6 text-center">
          <div
            className="pointer-events-auto max-w-md p-6 rounded-xl border bg-[#040B14]/92 flex flex-col items-center gap-3"
            style={{ borderColor: theme.borderStrong }}
          >
            <div
              className="w-12 h-12 rounded-full border flex items-center justify-center text-lg font-mono"
              style={{ borderColor: theme.accent, color: theme.accent }}
            >
              ⬡
            </div>
            <div className="font-mono text-xs uppercase tracking-[0.2em]" style={{ color: theme.accent }}>
              Holographic Emitter Standby
            </div>
            <p className="text-xs text-slate-300 leading-relaxed font-sans">
              Drop or import any 3D model (.blend, .glb, .gltf, .obj, .stl, .fbx, .dae, .3mf, .ply, .off, .splat, and 12 more) or ask JARVIS to project a blueprint.
            </p>
            {onImport3DFile && (
              <>
                <input
                  ref={standbyFileInputRef}
                  type="file"
                  accept={MODEL_3D_ACCEPT_ATTR}
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) onImport3DFile(f);
                  }}
                />
                <button
                  type="button"
                  data-testid="hologram-standby-import-btn"
                  onClick={() => standbyFileInputRef.current?.click()}
                  className="px-4 py-1.5 rounded-lg border text-xs font-mono font-semibold hover:brightness-110 transition-all cursor-pointer"
                  style={{
                    borderColor: theme.accent,
                    backgroundColor: `${theme.accent}20`,
                    color: theme.accent,
                  }}
                >
                  Import 3D Model (.blend, .glb, ...)
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Hand Tracking Spatial Cursor Reticle (positioned via ref/event to avoid React re-render lag) */}
      {handCursor?.active && (
        <div
          ref={viewportCursorRef}
          className="pointer-events-none absolute z-20 w-7 h-7 -ml-3.5 -mt-3.5 rounded-full border-2 border-amber-400 flex items-center justify-center"
          style={{ left: `${handCursor.x * 100}%`, top: `${handCursor.y * 100}%` }}
        >
          <span className="w-1.5 h-1.5 rounded-full bg-amber-300" />
        </div>
      )}
    </div>
  );
}
