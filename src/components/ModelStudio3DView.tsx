import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { Box, Copy, Download, FileCode, FolderOpen, Layers, Orbit, Plus, RefreshCw, Sparkles, Trash2, Upload } from "lucide-react";
import { parseBlendHeaderAndBlocks, type BlendFileHeaderInfo } from "../lib/blendParser";
import {
  MODEL_3D_ACCEPT_ATTR,
  buildImportedHologramBlueprint,
  extractModelExtension,
  getModelFormatLabel,
  load3DObjectFromSource,
} from "../lib/model3dLoader";
import type { HologramBlueprint, JarvisConfig } from "../types/jarvis";

interface FolderFileEntry {
  name: string;
  relPath: string;
  ext: string;
  size_bytes: number;
  is_3d: boolean;
  blend_info?: BlendFileHeaderInfo;
}

interface StudioPartSpec {
  id: string;
  name: string;
  shape: "box" | "sphere" | "cylinder" | "cone" | "torus";
  dimensions: [number, number, number];
  position: [number, number, number];
  rotation: [number, number, number];
  color: string;
}

interface ModelStudio3DViewProps {
  config: JarvisConfig;
  accentColor: string;
  onUpdateConfig: (patch: Record<string, unknown>) => Promise<void>;
  onSendPromptToAi?: (prompt: string) => void;
}

export function ModelStudio3DView({
  config,
  accentColor,
  onUpdateConfig,
  onSendPromptToAi,
}: ModelStudio3DViewProps) {
  const [folderInput, setFolderInput] = useState(config.ui.connected_folder || ".");
  const [connectedRoot, setConnectedRoot] = useState("");
  const [files, setFiles] = useState<FolderFileEntry[]>([]);
  const [models3d, setModels3d] = useState<FolderFileEntry[]>([]);
  const [statusMsg, setStatusMsg] = useState("Ready · 23 formats supported (.blend, .glb, .gltf, .obj, .stl, .fbx, .dae, .3mf, .ply, .off, .splat, ...)");
  const [blendReport, setBlendReport] = useState<BlendFileHeaderInfo | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [loadedAsset, setLoadedAsset] = useState<{
    name: string;
    ext: string;
    url: string;
    sizeBytes?: number;
    blendInfo?: BlendFileHeaderInfo;
    convertedFromBlend?: boolean;
  } | null>(null);

  // Parametric Blender Studio state
  const [modelName, setModelName] = useState("jarvis_turbine_core");
  const [parts, setParts] = useState<StudioPartSpec[]>([]);
  const [selectedPartId, setSelectedPartId] = useState<string>("");
  const [bpyOutput, setBpyOutput] = useState<string>("");
  const studioLoadedRef = useRef(false);

  const mountRef = useRef<HTMLDivElement>(null);
  const sceneGroupRef = useRef<THREE.Group | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const loadedAssetRef = useRef<typeof loadedAsset>(null);
  loadedAssetRef.current = loadedAsset;
  const fileInputRef = useRef<HTMLInputElement>(null);

  const persistStudioState = useCallback(
    async (next: { modelName?: string; parts?: StudioPartSpec[]; wireframe?: boolean }) => {
      try {
        await fetch("/api/models3d/studio", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: next.modelName,
            wireframe_only: next.wireframe,
            parts: (next.parts || []).map((p) => ({
              id: p.id,
              name: p.name,
              subsystem: "jarvis_studio",
              description: "Studio part",
              shape: p.shape,
              dimensions: p.dimensions,
              basePosition: p.position,
              baseRotation: p.rotation,
              explodeVector: [0, 0.8, 0],
              color: p.color,
              wireframeColor: "#ffffff",
              metalness: 0.7,
              roughness: 0.25,
              opacity: 0.92,
              telemetryLabel: p.shape.toUpperCase(),
              telemetryValue: "LIVE",
              visible: true,
              scale: 1,
            })),
          }),
        });
      } catch {
        // ignore transient errors
      }
    },
    []
  );

  const applySyncedStudio = useCallback(
    (scene: {
      title?: string;
      model_name?: string;
      wireframe_only?: boolean;
      wireframe?: boolean;
      last_bpy_script?: string;
      parts?: Array<Record<string, unknown>>;
    }) => {
      const nextTitle = scene.title ?? scene.model_name;
      if (typeof nextTitle === "string" && nextTitle.trim()) setModelName(nextTitle);
      if (typeof scene.wireframe_only === "boolean") setWireframe(scene.wireframe_only);
      else if (typeof scene.wireframe === "boolean") setWireframe(scene.wireframe);
      if (typeof scene.last_bpy_script === "string") setBpyOutput(scene.last_bpy_script);
      if (Array.isArray(scene.parts)) {
        const normalized: StudioPartSpec[] = scene.parts.map((raw, idx) => {
          const rawShape = String(raw.shape || "box");
          const shape: StudioPartSpec["shape"] =
            rawShape === "sphere" ||
            rawShape === "cylinder" ||
            rawShape === "cone" ||
            rawShape === "torus"
              ? rawShape
              : rawShape === "ring"
              ? "torus"
              : "box";
          const pos = (Array.isArray(raw.basePosition)
            ? raw.basePosition
            : Array.isArray(raw.position)
            ? raw.position
            : [0, 0, 0]) as [number, number, number];
          const rot = (Array.isArray(raw.baseRotation)
            ? raw.baseRotation
            : Array.isArray(raw.rotation)
            ? raw.rotation
            : [0, 0, 0]) as [number, number, number];
          const dims = (Array.isArray(raw.dimensions) && raw.dimensions.length === 3
            ? raw.dimensions
            : [0.8, 0.8, 0.8]) as [number, number, number];
          return {
            id: String(raw.id || `p-${idx}`),
            name: String(raw.name || `Mesh_${idx + 1}`),
            shape,
            dimensions: [Number(dims[0]) || 0.8, Number(dims[1]) || 0.8, Number(dims[2]) || 0.8],
            position: [Number(pos[0]) || 0, Number(pos[1]) || 0, Number(pos[2]) || 0],
            rotation: [Number(rot[0]) || 0, Number(rot[1]) || 0, Number(rot[2]) || 0],
            color: String(raw.color || "#00E5FF"),
          };
        });
        setParts(normalized);
        setSelectedPartId((prev) =>
          normalized.some((p) => p.id === prev) ? prev : normalized[0]?.id || ""
        );
      }
      studioLoadedRef.current = true;
    },
    []
  );

  useEffect(() => {
    void fetch("/api/models3d/studio")
      .then((r) => r.json())
      .then((d) => {
        if (d?.scene) applySyncedStudio(d.scene);
      })
      .catch(() => {});

    const onStudioUpdated = (evt: Event) => {
      const detail = (evt as CustomEvent<{
        title?: string;
        model_name?: string;
        parts?: Array<Record<string, unknown>>;
        wireframe_only?: boolean;
        wireframe?: boolean;
        last_bpy_script?: string;
      } | undefined>).detail;
      if (detail) {
        applySyncedStudio(detail);
        setStatusMsg(`JARVIS AI updated 3D Studio (${detail.parts?.length ?? 0} meshes)`);
      } else {
        void fetch("/api/models3d/studio")
          .then((r) => r.json())
          .then((d) => {
            if (d?.scene) applySyncedStudio(d.scene);
          })
          .catch(() => {});
      }
    };
    window.addEventListener("jarvis-studio-3d-updated", onStudioUpdated);
    return () => window.removeEventListener("jarvis-studio-3d-updated", onStudioUpdated);
  }, [applySyncedStudio]);

  const scanFolder = useCallback(async (targetPath?: string) => {
    try {
      const resp = await fetch(`/api/models3d/folder?path=${encodeURIComponent(targetPath ?? folderInput)}`);
      const data = (await resp.json()) as {
        folder?: string;
        files?: FolderFileEntry[];
        models3d?: FolderFileEntry[];
        error?: string;
      };
      if (data.error) {
        setStatusMsg(data.error);
        return;
      }
      setConnectedRoot(data.folder || ".");
      setFiles(data.files || []);
      setModels3d(data.models3d || []);
      setStatusMsg(`Connected: ${data.folder} (${data.files?.length || 0} files, ${data.models3d?.length || 0} 3D models)`);
    } catch (err) {
      setStatusMsg(String(err));
    }
  }, [folderInput]);

  useEffect(() => {
    void scanFolder(config.ui.connected_folder || ".");
  }, [config.ui.connected_folder, scanFolder]);

  const handleConnectFolder = async () => {
    const resp = await fetch("/api/models3d/folder", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder: folderInput }),
    });
    const data = await resp.json();
    if (data.error) {
      setStatusMsg(data.error);
      return;
    }
    setConnectedRoot(data.folder);
    setFiles(data.files || []);
    setModels3d(data.models3d || []);
    await onUpdateConfig({ ui: { ...config.ui, connected_folder: data.folder } });
    setStatusMsg(`Mounted AI folder: ${data.folder}`);
  };

  // Mount Three.js Studio Viewport
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;
    const w = Math.max(300, container.clientWidth);
    const h = Math.max(240, container.clientHeight);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, w / h, 0.05, 120);
    camera.position.set(2.4, 1.8, 3.2);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(w, h);
    renderer.setClearColor(0x030b14, 1);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    cameraRef.current = camera;
    controlsRef.current = controls;

    scene.add(new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.1));
    scene.add(new THREE.AmbientLight(0xdbeafe, 0.45));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.9);
    keyLight.position.set(4, 6, 5);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x93c5fd, 1.1);
    rimLight.position.set(-5, 3, -4);
    scene.add(rimLight);

    const grid = new THREE.GridHelper(10, 20, 0x00e5ff, 0x0e2a3d);
    grid.position.y = -0.8;
    scene.add(grid);

    const group = new THREE.Group();
    sceneGroupRef.current = group;
    scene.add(group);

    const ro = new ResizeObserver(() => {
      const nw = Math.max(240, container.clientWidth);
      const nh = Math.max(200, container.clientHeight);
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh);
    });
    ro.observe(container);

    let disposed = false;
    let rafId = 0;
    const tick = () => {
      if (disposed) return;
      controls.update();
      renderer.render(scene, camera);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
    };
  }, []);

  const clearSceneGroup = () => {
    const group = sceneGroupRef.current;
    if (!group) return;
    group.traverse((child) => {
      if (child instanceof THREE.Mesh || child instanceof THREE.Points || child instanceof THREE.LineSegments) {
        child.geometry?.dispose();
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        mats.forEach((m) => m?.dispose?.());
      }
    });
    while (group.children.length > 0) {
      group.remove(group.children[0]);
    }
  };

  // Sync Parametric Blender Parts to Viewport
  const rebuildParametricScene = useCallback(() => {
    const group = sceneGroupRef.current;
    if (!group) return;
    clearSceneGroup();
    setBlendReport(null);

    parts.forEach((p) => {
      let geo: THREE.BufferGeometry;
      if (p.shape === "sphere") geo = new THREE.SphereGeometry(p.dimensions[0], 28, 28);
      else if (p.shape === "cylinder") geo = new THREE.CylinderGeometry(p.dimensions[0], p.dimensions[2], p.dimensions[1], 32);
      else if (p.shape === "cone") geo = new THREE.ConeGeometry(p.dimensions[0], p.dimensions[1], 32);
      else if (p.shape === "torus") geo = new THREE.TorusGeometry(p.dimensions[0], Math.max(0.04, p.dimensions[1]), 16, 48);
      else geo = new THREE.BoxGeometry(p.dimensions[0], p.dimensions[1], p.dimensions[2]);

      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(p.color),
        metalness: 0.45,
        roughness: 0.28,
        wireframe,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = p.name;
      mesh.position.set(...p.position);
      mesh.rotation.set(...p.rotation);
      group.add(mesh);

      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(geo, 20),
        new THREE.LineBasicMaterial({ color: p.id === selectedPartId ? 0xfbbf24 : 0x67e8f9, transparent: true, opacity: 0.55 })
      );
      edges.position.copy(mesh.position);
      edges.rotation.copy(mesh.rotation);
      group.add(edges);
    });
  }, [parts, wireframe, selectedPartId]);

  useEffect(() => {
    if (loadedAssetRef.current) {
      sceneGroupRef.current?.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          mats.forEach((m) => {
            if ("wireframe" in m) {
              (m as THREE.MeshStandardMaterial).wireframe = wireframe;
              m.needsUpdate = true;
            }
          });
        }
      });
      return;
    }
    rebuildParametricScene();
    if (studioLoadedRef.current) {
      void persistStudioState({ modelName, parts, wireframe });
    }
  }, [rebuildParametricScene, modelName, parts, wireframe, persistStudioState]);

  const handleClearEverything = async () => {
    try {
      const resp = await fetch("/api/models3d/studio", { method: "DELETE" });
      if (resp.ok) {
        const d = await resp.json();
        if (d.scene) applySyncedStudio(d.scene);
      } else {
        setParts([]);
        setSelectedPartId("");
        setBpyOutput("");
      }
      setLoadedAsset(null);
      setBlendReport(null);
      clearSceneGroup();
      setStatusMsg("3D Studio cleared — scene is empty (0 meshes)");
    } catch {
      setParts([]);
      setSelectedPartId("");
      setBpyOutput("");
      clearSceneGroup();
    }
  };

  const load3DArrayBufferOrUrl = async (
    ext: string,
    url: string,
    label: string,
    rawBytes?: ArrayBuffer,
    opts?: { sizeBytes?: number; convertedFromBlend?: boolean; blendInfo?: BlendFileHeaderInfo }
  ) => {
    const group = sceneGroupRef.current;
    if (!group) return;
    clearSceneGroup();

    const normExt = extractModelExtension(ext || label);
    try {
      const effectiveExt = opts?.convertedFromBlend ? ".glb" : normExt;
      const loaded = await load3DObjectFromSource({
        ext: effectiveExt,
        url,
        bytes: opts?.convertedFromBlend ? undefined : rawBytes,
        name: label,
        accentColor,
        wireframe,
      });

      const obj = loaded.object;
      const box = new THREE.Box3().setFromObject(obj);
      if (!box.isEmpty()) {
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);
        const maxDim = Math.max(0.001, size.x, size.y, size.z);
        const scale = 2.2 / maxDim;
        obj.position.sub(center.multiplyScalar(scale));
        obj.scale.multiplyScalar(scale);
      }
      group.add(obj);
      if (cameraRef.current && controlsRef.current) {
        controlsRef.current.target.set(0, 0, 0);
        cameraRef.current.position.set(1.85, 1.15, 2.15);
        controlsRef.current.update();
      }

      const bInfo = opts?.blendInfo || loaded.blendInfo || null;
      setBlendReport(bInfo);
      setLoadedAsset({
        name: label,
        ext: normExt,
        url,
        sizeBytes: opts?.sizeBytes,
        blendInfo: bInfo || undefined,
        convertedFromBlend: Boolean(opts?.convertedFromBlend || loaded.convertedFromBlend),
      });

      setStatusMsg(
        opts?.convertedFromBlend
          ? `Converted .blend → GLB via Blender CLI: ${label} (${loaded.meshCount} meshes, ${loaded.vertexCount.toLocaleString()} verts)`
          : loaded.note
          ? loaded.note
          : `Loaded ${getModelFormatLabel(normExt)}: ${label} (${loaded.meshCount} meshes, ${loaded.vertexCount.toLocaleString()} verts)`
      );
    } catch (err) {
      setStatusMsg(`3D Load note for ${label}: ${String(err)}`);
    }
  };

  const handleProjectToHologram = () => {
    if (loadedAsset) {
      const bp = buildImportedHologramBlueprint({
        name: loadedAsset.name,
        ext: loadedAsset.ext,
        url: loadedAsset.url,
        fileSize: loadedAsset.sizeBytes,
        accentColor,
        blendInfo: loadedAsset.blendInfo,
        convertedFromBlend: loadedAsset.convertedFromBlend,
      });
      window.dispatchEvent(new CustomEvent("jarvis-project-hologram", { detail: bp }));
      setStatusMsg(`Projected ${loadedAsset.name} into the main Hologram stage.`);
      return;
    }

    if (parts.length > 0) {
      const bp: HologramBlueprint = {
        id: `studio-proj-${Date.now()}`,
        title: modelName || "Studio 3D Model",
        category: "Blender Studio Scene",
        summary: `Parametric scene with ${parts.length} meshes projected live from 3D Studio.`,
        sourcePrompt: "Projected from 3D & Blender Studio",
        accentColor,
        createdAt: new Date().toISOString(),
        parts: parts.map((p, idx) => ({
          id: p.id || `sp-${idx}`,
          name: p.name,
          subsystem: "studio",
          description: `Studio ${p.shape}`,
          shape: p.shape,
          dimensions: p.dimensions,
          basePosition: p.position,
          baseRotation: p.rotation,
          explodeVector: [p.position[0] * 0.9, 0.7 + idx * 0.15, p.position[2] * 0.9],
          color: p.color,
          wireframeColor: "#bae6fd",
          metalness: 0.65,
          roughness: 0.25,
          opacity: 0.88,
          telemetryLabel: p.shape.toUpperCase(),
          telemetryValue: "LIVE",
          visible: true,
          scale: 1,
        })),
      };
      window.dispatchEvent(new CustomEvent("jarvis-project-hologram", { detail: bp }));
      setStatusMsg(`Projected ${modelName} (${parts.length} parts) to Hologram.`);
    }
  };

  const handleSaveBlenderAsset = async () => {
    const resp = await fetch("/api/models3d/blender-create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: modelName, parts }),
    });
    const data = (await resp.json()) as {
      script_path: string;
      script_content: string;
      blender_cli_available: boolean;
      rendered_blend_path?: string;
    };
    setBpyOutput(data.script_content || "");
    setStatusMsg(
      data.rendered_blend_path
        ? `Blender CLI built native ${data.rendered_blend_path}`
        : `Saved Blender Python script (${data.script_path}). Use Export .GLB below or execute with Blender CLI.`
    );
    void scanFolder();
  };

  const handleExportGlb = () => {
    const group = sceneGroupRef.current;
    if (!group) return;
    new GLTFExporter().parse(
      group,
      (res) => {
        const blob =
          res instanceof ArrayBuffer
            ? new Blob([res], { type: "model/gltf-binary" })
            : new Blob([JSON.stringify(res, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${modelName || "jarvis_model"}.${res instanceof ArrayBuffer ? "glb" : "gltf"}`;
        a.click();
        URL.revokeObjectURL(url);
        setStatusMsg(`Exported ${modelName}.glb from JARVIS 3D Studio`);
      },
      (err) => setStatusMsg(String(err)),
      { binary: true }
    );
  };

  const selectedPart = parts.find((p) => p.id === selectedPartId) || parts[0];

  return (
    <div data-testid="studio-3d-view" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-lg font-semibold text-slate-100">Native 3D Model Reader & Blender Studio</h3>
          <p className="text-xs text-slate-400">
            Supports 23 formats: .blend, .glb, .gltf, .obj, .stl, .fbx, .ply, .dae, .3mf, .amf, .3ds, .lwo, .pcd, .kmz, .md2, .off, .gcode, .pdb, .svg, .bvh, .splat, .ksplat, .spz
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept={MODEL_3D_ACCEPT_ATTR}
            className="hidden"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              const ext = extractModelExtension(f.name);
              const buf = await f.arrayBuffer();
              setStatusMsg(`Uploading ${f.name} (${getModelFormatLabel(ext)})...`);
              try {
                const upResp = await fetch(`/api/models3d/upload?name=${encodeURIComponent(f.name)}`, {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/octet-stream",
                    "x-filename": f.name,
                  },
                  body: buf,
                });
                if (upResp.ok) {
                  const data = (await upResp.json()) as {
                    name: string;
                    ext: string;
                    url: string;
                    size_bytes: number;
                    blend_info?: BlendFileHeaderInfo;
                    converted_from_blend?: boolean;
                    conversion_note?: string;
                  };
                  await load3DArrayBufferOrUrl(data.ext, data.url, data.name, data.converted_from_blend ? undefined : buf, {
                    sizeBytes: data.size_bytes,
                    convertedFromBlend: data.converted_from_blend,
                    blendInfo: data.blend_info,
                  });
                  void scanFolder();
                  return;
                }
              } catch {
                // Offline/fallback to direct client-side blob parsing
              }
              const blobUrl = URL.createObjectURL(f);
              const blendInfo = ext === ".blend" ? parseBlendHeaderAndBlocks(new Uint8Array(buf)) : undefined;
              await load3DArrayBufferOrUrl(ext, blobUrl, f.name, buf, {
                sizeBytes: f.size,
                blendInfo,
              });
            }}
          />
          <button
            type="button"
            data-testid="studio-open-3d-file-btn"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-white/15 bg-white/5 text-xs text-slate-200 hover:bg-white/10"
          >
            <Upload className="w-3.5 h-3.5" />
            Open 3D / .blend
          </button>
          <button
            type="button"
            data-testid="studio-project-hologram-btn"
            onClick={handleProjectToHologram}
            disabled={!loadedAsset && parts.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-cyan-400/50 bg-cyan-950/35 text-xs font-medium text-cyan-200 hover:bg-cyan-900/45 disabled:opacity-40"
          >
            <Orbit className="w-3.5 h-3.5" />
            Project to Hologram
          </button>
          <button
            type="button"
            onClick={handleExportGlb}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold text-slate-950"
            style={{ backgroundColor: accentColor }}
          >
            <Download className="w-3.5 h-3.5" />
            Export .GLB
          </button>
        </div>
      </div>

      {/* Connected Folder Bar */}
      <div className="rounded-lg border border-white/10 bg-black/35 p-3 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <FolderOpen className="w-4 h-4 shrink-0" style={{ color: accentColor }} />
          <input
            type="text"
            value={folderInput}
            onChange={(e) => setFolderInput(e.target.value)}
            placeholder="Path inside workspace or home directory..."
            className="flex-1 min-w-[200px] bg-black/60 border border-white/15 rounded px-2.5 py-1.5 text-xs font-mono text-slate-100"
          />
          <button
            type="button"
            onClick={() => void handleConnectFolder()}
            className="px-3 py-1.5 rounded border border-cyan-500/40 bg-cyan-950/30 text-xs font-medium text-cyan-200"
          >
            Connect Folder to AI
          </button>
          <button
            type="button"
            onClick={() => void scanFolder()}
            className="p-1.5 rounded border border-white/15 text-slate-300"
            title="Rescan Folder"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          {onSendPromptToAi && (
            <button
              type="button"
              onClick={() => onSendPromptToAi(`Inspect everything inside my connected folder (${connectedRoot || folderInput})`)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-amber-500/40 bg-amber-950/30 text-xs text-amber-200"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Ask AI About Folder
            </button>
          )}
        </div>
        <div className="text-[11px] font-mono text-cyan-300/90">{statusMsg}</div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Connected Folder Inventory & 3D Assets */}
        <div className="lg:col-span-4 rounded-lg border border-white/10 bg-black/30 p-3 space-y-3">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-200">
            <span>Connected Folder Assets ({models3d.length} 3D / {files.length} total)</span>
          </div>

          <div className="max-h-48 overflow-y-auto space-y-1">
            {models3d.map((f) => (
              <div key={f.relPath} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    void load3DArrayBufferOrUrl(f.ext, `/api/models3d/file?rel=${encodeURIComponent(f.relPath)}`, f.name)
                  }
                  className="flex-1 min-w-0 text-left px-2.5 py-1.5 rounded border border-cyan-500/25 bg-cyan-950/20 text-[11px] font-mono text-cyan-100 hover:bg-cyan-900/30 flex items-center justify-between"
                >
                  <span className="truncate">{f.relPath}</span>
                  <span className="text-[10px] text-cyan-400 shrink-0 ml-2">{f.ext.toUpperCase()}</span>
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${f.name}`}
                  onClick={async () => {
                    await fetch(`/api/models3d/files/${encodeURIComponent(f.name)}`, { method: "DELETE" });
                    void scanFolder();
                  }}
                  className="p-1.5 rounded border border-rose-500/30 text-rose-300 hover:bg-rose-950/30"
                  title="Delete model file"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
            {files.slice(0, 20).map((f) => (
              <div key={`f-${f.relPath}`} className="flex items-center justify-between px-2 py-1 text-[10px] font-mono text-slate-400">
                <span className="truncate">{f.relPath}</span>
                <span>{(f.size_bytes / 1024).toFixed(1)}K</span>
              </div>
            ))}
          </div>

          {blendReport && (
            <div className="max-h-36 overflow-y-auto rounded border border-amber-500/40 bg-amber-950/20 p-2.5 text-[11px] font-mono space-y-1 text-amber-200">
              <div className="font-semibold">Blender .blend Native DNA Inspector</div>
              <div>
                Version: v{blendReport.blenderVersion} · {blendReport.pointerSize}-bit · {blendReport.endianness}
              </div>
              <div>Blocks: {blendReport.blockCount} · {blendReport.objectHints.join(", ") || "Header OK"}</div>
              {blendReport.objectNames && blendReport.objectNames.length > 0 && (
                <div className="text-[10px] text-amber-100/90">Objects: {blendReport.objectNames.join(", ")}</div>
              )}
              {blendReport.meshNames && blendReport.meshNames.length > 0 && (
                <div className="text-[10px] text-cyan-200/90">Meshes: {blendReport.meshNames.join(", ")}</div>
              )}
              {blendReport.materialNames && blendReport.materialNames.length > 0 && (
                <div className="text-[10px] text-emerald-200/90">Materials: {blendReport.materialNames.join(", ")}</div>
              )}
              {blendReport.cameraNames && blendReport.cameraNames.length > 0 && (
                <div className="text-[10px] text-slate-300">Cameras: {blendReport.cameraNames.join(", ")}</div>
              )}
              {blendReport.lightNames && blendReport.lightNames.length > 0 && (
                <div className="text-[10px] text-amber-300/90">Lights: {blendReport.lightNames.join(", ")}</div>
              )}
              {blendReport.dnaStructs.length > 0 && (
                <div className="text-[10px] text-amber-300/80">DNA: {blendReport.dnaStructs.join(", ")}</div>
              )}
            </div>
          )}

          {/* Parametric Blender Part Builder */}
          <div className="border-t border-white/10 pt-2.5 space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-100">
              <span className="flex items-center gap-1.5">
                <Box className="w-3.5 h-3.5" style={{ color: accentColor }} />
                Built-In Blender Modeler
              </span>
              <button
                type="button"
                onClick={() => {
                  const id = `p${Date.now().toString(36)}`;
                  setParts((prev) => [
                    ...prev,
                    {
                      id,
                      name: `Mesh_${prev.length + 1}`,
                      shape: "box",
                      dimensions: [0.5, 0.5, 0.5],
                      position: [0, 0.4, 0],
                      rotation: [0, 0, 0],
                      color: accentColor,
                    },
                  ]);
                  setSelectedPartId(id);
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-white/15 text-[10px] text-slate-200"
              >
                <Plus className="w-3 h-3" /> Add Mesh
              </button>
            </div>

            <div className="flex flex-wrap gap-1">
              {parts.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedPartId(p.id)}
                  className="px-2 py-1 rounded border text-[10px] font-mono"
                  style={{
                    borderColor: selectedPart?.id === p.id ? accentColor : "rgba(255,255,255,0.12)",
                    backgroundColor: selectedPart?.id === p.id ? `${accentColor}22` : "transparent",
                    color: selectedPart?.id === p.id ? accentColor : "#CBD5E1",
                  }}
                >
                  {p.name}
                </button>
              ))}
            </div>

            {selectedPart && (
              <div className="space-y-1.5 text-[11px]">
                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    value={selectedPart.shape}
                    onChange={(e) =>
                      setParts((prev) =>
                        prev.map((x) =>
                          x.id === selectedPart.id ? { ...x, shape: e.target.value as StudioPartSpec["shape"] } : x
                        )
                      )
                    }
                    className="bg-black/60 border border-white/15 rounded px-2 py-1 text-[11px] text-slate-100"
                  >
                    <option value="box">Cube / Box</option>
                    <option value="sphere">UV Sphere</option>
                    <option value="cylinder">Cylinder</option>
                    <option value="cone">Cone</option>
                    <option value="torus">Torus Ring</option>
                  </select>
                  <input
                    type="color"
                    value={selectedPart.color}
                    onChange={(e) =>
                      setParts((prev) =>
                        prev.map((x) => (x.id === selectedPart.id ? { ...x, color: e.target.value } : x))
                      )
                    }
                    className="w-full h-7 rounded bg-transparent border border-white/15"
                  />
                </div>

                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      const newId = `p${Date.now().toString(36)}`;
                      setParts((prev) => [
                        ...prev,
                        {
                          ...selectedPart,
                          id: newId,
                          name: `${selectedPart.name}_copy`,
                          position: [selectedPart.position[0] + 0.3, selectedPart.position[1], selectedPart.position[2] + 0.3],
                        },
                      ]);
                      setSelectedPartId(newId);
                    }}
                    className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded border border-white/15 text-[10px] text-slate-200 hover:bg-white/5"
                  >
                    <Copy className="w-3 h-3 text-cyan-400" /> Duplicate
                  </button>
                  {parts.length >= 1 && (
                    <button
                      type="button"
                      data-testid="studio-delete-part-btn"
                      onClick={() => {
                        const remaining = parts.filter((p) => p.id !== selectedPart.id);
                        setParts(remaining);
                        setSelectedPartId(remaining[0]?.id || "");
                      }}
                      className="inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded border border-rose-500/30 text-[10px] text-rose-300 hover:bg-rose-950/20"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1 font-mono text-[10px]">
                  <label className="block text-slate-400">
                    Pos X ({selectedPart.position[0].toFixed(2)})
                    <input
                      type="range"
                      min={-2}
                      max={2}
                      step={0.05}
                      value={selectedPart.position[0]}
                      onChange={(e) =>
                        setParts((prev) =>
                          prev.map((x) =>
                            x.id === selectedPart.id
                              ? { ...x, position: [Number(e.target.value), x.position[1], x.position[2]] }
                              : x
                          )
                        )
                      }
                      className="w-full accent-cyan-400"
                    />
                  </label>
                  <label className="block text-slate-400">
                    Pos Y ({selectedPart.position[1].toFixed(2)})
                    <input
                      type="range"
                      min={-2}
                      max={2}
                      step={0.05}
                      value={selectedPart.position[1]}
                      onChange={(e) =>
                        setParts((prev) =>
                          prev.map((x) =>
                            x.id === selectedPart.id
                              ? { ...x, position: [x.position[0], Number(e.target.value), x.position[2]] }
                              : x
                          )
                        )
                      }
                      className="w-full accent-cyan-400"
                    />
                  </label>
                  <label className="block text-slate-400">
                    Rot Y ({(selectedPart.rotation[1] * (180 / Math.PI)).toFixed(0)}°)
                    <input
                      type="range"
                      min={-Math.PI}
                      max={Math.PI}
                      step={0.05}
                      value={selectedPart.rotation[1]}
                      onChange={(e) =>
                        setParts((prev) =>
                          prev.map((x) =>
                            x.id === selectedPart.id
                              ? { ...x, rotation: [x.rotation[0], Number(e.target.value), x.rotation[2]] }
                              : x
                          )
                        )
                      }
                      className="w-full accent-cyan-400"
                    />
                  </label>
                  <label className="block text-slate-400">
                    Extrude ({selectedPart.dimensions[1].toFixed(2)})
                    <input
                      type="range"
                      min={0.1}
                      max={2.4}
                      step={0.05}
                      value={selectedPart.dimensions[1]}
                      onChange={(e) =>
                        setParts((prev) =>
                          prev.map((x) =>
                            x.id === selectedPart.id
                              ? { ...x, dimensions: [x.dimensions[0], Number(e.target.value), x.dimensions[2]] }
                              : x
                          )
                        )
                      }
                      className="w-full accent-cyan-400"
                    />
                  </label>
                </div>
              </div>
            )}

            <div className="flex items-center gap-2 pt-1">
              <input
                type="text"
                value={modelName}
                onChange={(e) => setModelName(e.target.value)}
                className="flex-1 bg-black/60 border border-white/15 rounded px-2 py-1 text-[11px] font-mono text-slate-100"
              />
              <button
                type="button"
                onClick={() => void handleSaveBlenderAsset()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-cyan-500/40 bg-cyan-950/30 text-[11px] text-cyan-200"
              >
                <FileCode className="w-3.5 h-3.5" /> Save .bpy / .blend
              </button>
            </div>
          </div>
        </div>

        {/* Right: Hardware-Accelerated Three.js 3D Viewport */}
        <div className="lg:col-span-8 flex flex-col gap-2">
          <div className="flex items-center justify-between text-xs font-mono text-slate-300">
            <span>Interactive PBR / Wireframe 3D Viewport</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="studio-clear-all-btn"
                onClick={() => void handleClearEverything()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-rose-500/40 bg-rose-950/25 text-[11px] text-rose-300 hover:bg-rose-950/45"
              >
                <Trash2 className="w-3 h-3" /> Clear All
              </button>
              <button
                type="button"
                data-testid="studio-wireframe-btn"
                onClick={() => setWireframe((v) => !v)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/15 text-[11px]"
              >
                <Layers className="w-3 h-3" /> {wireframe ? "Solid" : "Wireframe"}
              </button>
              <button
                type="button"
                onClick={rebuildParametricScene}
                className="px-2 py-1 rounded border border-white/15 text-[11px]"
              >
                Refresh Viewport
              </button>
            </div>
          </div>
          <div ref={mountRef} className="w-full h-[340px] rounded-xl border border-white/10 overflow-hidden" />
          {bpyOutput && (
            <pre className="max-h-28 overflow-auto rounded border border-white/10 bg-black/60 p-2 text-[10px] font-mono text-cyan-200">
              {bpyOutput}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
