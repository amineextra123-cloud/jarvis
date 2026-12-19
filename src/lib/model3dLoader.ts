import * as THREE from "three";
import {
  parseBlendScene,
  type BlendFileHeaderInfo,
  type BlendMaterial,
  type BlendMaterialTexture,
  type BlendScene,
} from "./blendParser";
import type { HologramBlueprint, HologramPart } from "../types/jarvis";

export const SUPPORTED_3D_EXTENSIONS = [
  ".blend",
  ".glb",
  ".gltf",
  ".obj",
  ".stl",
  ".ply",
  ".fbx",
  ".dae",
  ".3mf",
  ".amf",
  ".3ds",
  ".lwo",
  ".pcd",
  ".kmz",
  ".md2",
  ".off",
  ".gcode",
  ".pdb",
  ".svg",
  ".bvh",
  ".splat",
  ".ksplat",
  ".spz",
] as const;

export const SUPPORTED_3D_EXT_SET = new Set<string>(SUPPORTED_3D_EXTENSIONS);

export const MODEL_3D_ACCEPT_ATTR = SUPPORTED_3D_EXTENSIONS.join(",");

export const FORMAT_LABELS: Record<string, string> = {
  ".blend": "Blender Scene",
  ".glb": "glTF Binary",
  ".gltf": "glTF JSON",
  ".obj": "Wavefront OBJ",
  ".stl": "Stereolithography STL",
  ".ply": "Polygon PLY",
  ".fbx": "Autodesk FBX",
  ".dae": "COLLADA DAE",
  ".3mf": "3D Manufacturing 3MF",
  ".amf": "Additive Mfg AMF",
  ".3ds": "Autodesk 3DS",
  ".lwo": "LightWave LWO",
  ".pcd": "Point Cloud PCD",
  ".kmz": "Google Earth KMZ",
  ".md2": "Quake MD2",
  ".off": "Object File Format OFF",
  ".gcode": "3D Print G-Code",
  ".pdb": "Protein Data Bank PDB",
  ".svg": "Extruded Vector SVG",
  ".bvh": "Motion Capture BVH",
  ".splat": "Gaussian Splat",
  ".ksplat": "Compressed Splat",
  ".spz": "SPZ Splat",
};

export function extractModelExtension(filenameOrExt: string): string {
  const cleaned = filenameOrExt.trim().toLowerCase();
  if (cleaned.startsWith(".") && !cleaned.includes("/")) {
    return cleaned;
  }
  const dot = cleaned.lastIndexOf(".");
  return dot >= 0 ? cleaned.slice(dot) : "";
}

export function isSupported3DExtension(filenameOrExt: string): boolean {
  return SUPPORTED_3D_EXT_SET.has(extractModelExtension(filenameOrExt));
}

export function getModelFormatLabel(ext: string): string {
  const norm = extractModelExtension(ext);
  return FORMAT_LABELS[norm] || norm.replace(/^\./, "").toUpperCase() || "3D Asset";
}

/**
 * Pure ASCII OFF (Object File Format) mesh parser.
 * Supports arbitrary convex/fan polygon faces and computes vertex normals cleanly.
 */
export function parseOffGeometry(text: string): THREE.BufferGeometry {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/#.*$/, "").trim())
    .filter((l) => l.length > 0);
  if (!lines.length || !lines[0].toUpperCase().startsWith("OFF")) {
    throw new Error("Invalid OFF file header");
  }
  let idx = 1;
  let countsLine = lines[0].length > 3 ? lines[0].slice(3).trim() : "";
  if (!countsLine) {
    countsLine = lines[idx++] || "";
  }
  const [vertCountStr, faceCountStr] = countsLine.split(/\s+/);
  const vertCount = parseInt(vertCountStr || "0", 10);
  const faceCount = parseInt(faceCountStr || "0", 10);
  if (!Number.isFinite(vertCount) || vertCount <= 0) {
    throw new Error("OFF file contains no vertices");
  }

  const rawVerts: number[] = [];
  for (let i = 0; i < vertCount && idx < lines.length; i++, idx++) {
    const parts = lines[idx].split(/\s+/).map(Number);
    if (parts.length >= 3 && parts.slice(0, 3).every(Number.isFinite)) {
      rawVerts.push(parts[0], parts[1], parts[2]);
    }
  }

  const positions: number[] = [];
  for (let f = 0; f < faceCount && idx < lines.length; f++, idx++) {
    const parts = lines[idx].split(/\s+/).map(Number);
    const n = parts[0];
    if (!Number.isFinite(n) || n < 3 || parts.length < n + 1) continue;
    const i0 = parts[1];
    for (let k = 1; k < n - 1; k++) {
      const i1 = parts[k + 1];
      const i2 = parts[k + 2];
      for (const vi of [i0, i1, i2]) {
        const base = vi * 3;
        if (base + 2 < rawVerts.length) {
          positions.push(rawVerts[base], rawVerts[base + 1], rawVerts[base + 2]);
        }
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  if (positions.length > 0) {
    geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geom.computeVertexNormals();
  } else {
    geom.setAttribute("position", new THREE.Float32BufferAttribute(rawVerts, 3));
  }
  return geom;
}

export interface Loaded3DResult {
  object: THREE.Object3D;
  formatLabel: string;
  meshCount: number;
  vertexCount: number;
  triangleCount?: number;
  blendInfo?: BlendFileHeaderInfo;
  convertedFromBlend?: boolean;
  externalTextureNames?: string[];
  note?: string;
}

function createTextureFromPacked(tex: BlendMaterialTexture, colorSpace: THREE.ColorSpace): THREE.Texture | null {
  try {
    if (typeof Blob === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      return null;
    }
    const copy = new Uint8Array(tex.bytes.byteLength);
    copy.set(tex.bytes);
    const blob = new Blob([copy], { type: tex.mimeType });
    const url = URL.createObjectURL(blob);
    const loader = new THREE.TextureLoader();
    const texture = loader.load(url, () => {
      URL.revokeObjectURL(url);
    });
    texture.flipY = true;
    texture.colorSpace = colorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    return texture;
  } catch {
    return null;
  }
}

function buildThreeMaterialFromBlend(
  bMat: BlendMaterial | undefined,
  accentColor: string,
  wireframe: boolean
): THREE.MeshStandardMaterial {
  if (!bMat) {
    return new THREE.MeshStandardMaterial({
      color: new THREE.Color(accentColor),
      metalness: 0.3,
      roughness: 0.45,
      wireframe,
      side: THREE.DoubleSide,
    });
  }

  const [r, g, b, a] = bMat.baseColor;
  const color = new THREE.Color();
  if (bMat.baseColorTexture) {
    color.setRGB(1, 1, 1);
  } else {
    const maxC = Math.max(r, g, b);
    if (maxC < 0.04) {
      color.setRGB(Math.min(1, r * 4 + 0.04), Math.min(1, g * 4 + 0.06), Math.min(1, b * 4 + 0.03));
    } else {
      color.setRGB(r, g, b);
    }
  }

  const mat = new THREE.MeshStandardMaterial({
    name: bMat.name,
    color,
    metalness: Math.max(0, Math.min(1, Number.isFinite(bMat.metallic) ? bMat.metallic : 0.1)),
    roughness: Math.max(0.04, Math.min(1, Number.isFinite(bMat.roughness) ? bMat.roughness : 0.5)),
    transparent: a < 0.99,
    opacity: Math.max(0.05, Math.min(1, Number.isFinite(a) ? a : 1)),
    wireframe,
    side: bMat.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
  });

  if (bMat.baseColorTexture) {
    const tex = createTextureFromPacked(bMat.baseColorTexture, THREE.SRGBColorSpace);
    if (tex) mat.map = tex;
  }
  if (bMat.normalTexture) {
    const tex = createTextureFromPacked(bMat.normalTexture, THREE.NoColorSpace);
    if (tex) mat.normalMap = tex;
  }
  if (bMat.roughnessTexture) {
    const tex = createTextureFromPacked(bMat.roughnessTexture, THREE.NoColorSpace);
    if (tex) mat.roughnessMap = tex;
  }

  return mat;
}

function blenderEulerOrder(rotationMode: number): THREE.EulerOrder {
  switch (rotationMode) {
    case 2:
      return "XZY";
    case 3:
      return "YXZ";
    case 4:
      return "YZX";
    case 5:
      return "ZXY";
    case 6:
      return "ZYX";
    case 1:
    default:
      return "XYZ";
  }
}

/**
 * Reconstructs the REAL decoded Blender `.blend` 3D scene inside Three.js:
 * exact vertices, triangulated faces, UVs, normals, edge-only meshes,
 * Principled BSDF materials, packed textures, and object transform hierarchy.
 */
export function buildBlendSceneGroup(
  blendScene: BlendScene,
  accentColor: string,
  wireframe: boolean
): THREE.Group {
  const root = new THREE.Group();
  root.name = `BLENDER_v${blendScene.header.blenderVersion}_SCENE`;
  root.rotation.x = -Math.PI / 2;

  const builtMaterials = blendScene.materials.map((m) =>
    buildThreeMaterialFromBlend(m, accentColor, wireframe)
  );
  const fallbackMaterial = buildThreeMaterialFromBlend(undefined, accentColor, wireframe);

  const nodesByName = new Map<string, THREE.Object3D>();
  const pendingParents: Array<{ child: THREE.Object3D; parentName: string }> = [];

  for (const obj of blendScene.objects) {
    const hasTris = obj.geometry.positions.length >= 9;
    const hasEdges = Boolean(obj.geometry.edgePositions && obj.geometry.edgePositions.length >= 6);
    if (!hasTris && !hasEdges) continue;

    let threeObj: THREE.Object3D;

    if (hasTris) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(obj.geometry.positions, 3));
      if (obj.geometry.uvs && obj.geometry.uvs.length === (obj.geometry.positions.length / 3) * 2) {
        geo.setAttribute("uv", new THREE.BufferAttribute(obj.geometry.uvs, 2));
      }
      geo.computeVertexNormals();

      const groups = obj.geometry.groups;
      if (groups.length > 1) {
        geo.clearGroups();
        const usedMats: THREE.Material[] = [];
        const slotToLocalIdx = new Map<number, number>();
        for (const g of groups) {
          let localIdx = slotToLocalIdx.get(g.materialIndex);
          if (localIdx === undefined) {
            const globalMatIdx = obj.materials[g.materialIndex] ?? -1;
            const mat = globalMatIdx >= 0 ? builtMaterials[globalMatIdx] || fallbackMaterial : fallbackMaterial;
            localIdx = usedMats.length;
            usedMats.push(mat);
            slotToLocalIdx.set(g.materialIndex, localIdx);
          }
          geo.addGroup(g.start, g.count, localIdx);
        }
        threeObj = new THREE.Mesh(geo, usedMats);
      } else {
        const slotIdx = groups[0]?.materialIndex ?? 0;
        const globalMatIdx = obj.materials[slotIdx] ?? obj.materials[0] ?? -1;
        const mat = globalMatIdx >= 0 ? builtMaterials[globalMatIdx] || fallbackMaterial : fallbackMaterial;
        threeObj = new THREE.Mesh(geo, mat);
      }
    } else {
      const edgeGeo = new THREE.BufferGeometry();
      edgeGeo.setAttribute("position", new THREE.BufferAttribute(obj.geometry.edgePositions!, 3));
      threeObj = new THREE.LineSegments(
        edgeGeo,
        new THREE.LineBasicMaterial({ color: accentColor, transparent: true, opacity: 0.9 })
      );
    }

    threeObj.name = obj.name || obj.meshName || "BlenderObject";
    threeObj.position.set(obj.location[0], obj.location[1], obj.location[2]);
    if (obj.rotationMode === 0) {
      threeObj.quaternion.set(
        obj.rotationQuat[1],
        obj.rotationQuat[2],
        obj.rotationQuat[3],
        obj.rotationQuat[0]
      );
    } else {
      threeObj.rotation.order = blenderEulerOrder(obj.rotationMode);
      threeObj.rotation.set(obj.rotationEuler[0], obj.rotationEuler[1], obj.rotationEuler[2]);
    }
    threeObj.scale.set(
      Math.abs(obj.scale[0]) > 1e-6 ? obj.scale[0] : 1,
      Math.abs(obj.scale[1]) > 1e-6 ? obj.scale[1] : 1,
      Math.abs(obj.scale[2]) > 1e-6 ? obj.scale[2] : 1
    );
    threeObj.visible = !obj.hidden;

    nodesByName.set(threeObj.name, threeObj);
    if (obj.parentName) {
      pendingParents.push({ child: threeObj, parentName: obj.parentName });
    } else {
      root.add(threeObj);
    }
  }

  for (const { child, parentName } of pendingParents) {
    const parent = nodesByName.get(parentName);
    if (parent && parent !== child) {
      parent.add(child);
    } else {
      root.add(child);
    }
  }

  return root;
}

export function buildImportedHologramBlueprint(opts: {
  name: string;
  ext: string;
  url: string;
  fileSize?: number;
  accentColor: string;
  blendInfo?: BlendFileHeaderInfo;
  convertedFromBlend?: boolean;
}): HologramBlueprint {
  const ext = extractModelExtension(opts.ext || opts.name);
  const formatLabel = getModelFormatLabel(ext);
  const cleanTitle = opts.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Imported 3D Asset";
  const parts: HologramPart[] = [];

  return {
    id: `imported-${Date.now()}`,
    title: cleanTitle,
    category: formatLabel,
    summary: opts.convertedFromBlend
      ? `Converted native Blender (.blend) asset via Blender CLI to interactive GLB hologram.`
      : ext === ".blend" && opts.blendInfo
      ? `Native Blender v${opts.blendInfo.blenderVersion} (${opts.blendInfo.compression || "raw"}, ${opts.blendInfo.totalVertices ?? 0} verts, ${opts.blendInfo.totalFaces ?? 0} faces) decoded directly via SDNA engine.`
      : `Real imported ${formatLabel} (${ext.toUpperCase()}) 3D asset rendered natively inside the JARVIS hologram stage.`,
    sourcePrompt: `Imported 3D model: ${opts.name}`,
    accentColor: opts.accentColor,
    createdAt: new Date().toISOString(),
    parts,
    importedModel: {
      name: opts.name,
      ext,
      url: opts.url,
      formatLabel,
      fileSize: opts.fileSize,
      convertedFromBlend: opts.convertedFromBlend,
      blendInfo: opts.blendInfo,
    },
  };
}

function countObjectGeometry(root: THREE.Object3D): { meshCount: number; vertexCount: number } {
  let meshCount = 0;
  let vertexCount = 0;
  root.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.Points || child instanceof THREE.LineSegments) {
      meshCount++;
      const pos = child.geometry?.attributes?.position;
      if (pos) vertexCount += pos.count;
    }
  });
  return { meshCount, vertexCount };
}

function ensureGeometryMaterial(geom: THREE.BufferGeometry, accentColor: string, wireframe: boolean): THREE.Object3D {
  if (!geom.attributes.normal) {
    try {
      geom.computeVertexNormals();
    } catch {
      // ignore non-indexed point cloud
    }
  }
  const hasVertexColors = Boolean(geom.attributes.color);
  if (!geom.index && geom.attributes.position && geom.attributes.position.count > 0 && !geom.attributes.normal) {
    return new THREE.Points(
      geom,
      new THREE.PointsMaterial({
        color: hasVertexColors ? 0xffffff : accentColor,
        vertexColors: hasVertexColors,
        size: 0.035,
      })
    );
  }
  return new THREE.Mesh(
    geom,
    new THREE.MeshStandardMaterial({
      color: hasVertexColors ? 0xffffff : accentColor,
      vertexColors: hasVertexColors,
      wireframe,
      metalness: 0.65,
      roughness: 0.28,
    })
  );
}

export async function load3DObjectFromSource(opts: {
  ext: string;
  url: string;
  bytes?: ArrayBuffer;
  name: string;
  accentColor: string;
  wireframe?: boolean;
}): Promise<Loaded3DResult> {
  const ext = extractModelExtension(opts.ext || opts.name);
  const formatLabel = getModelFormatLabel(ext);
  const wireframe = Boolean(opts.wireframe);

  if (ext === ".blend") {
    const raw = opts.bytes
      ? new Uint8Array(opts.bytes)
      : new Uint8Array(await (await fetch(opts.url)).arrayBuffer());
    const blendScene = await parseBlendScene(raw);
    if (blendScene.objects.length === 0) {
      throw new Error(
        `Blender v${blendScene.header.blenderVersion} file (${blendScene.header.blockCount} blocks) contains no decodable mesh geometry.`
      );
    }
    const group = buildBlendSceneGroup(blendScene, opts.accentColor, wireframe);
    const stats = countObjectGeometry(group);
    const extTexNames = [
      ...new Set(blendScene.materials.flatMap((m) => m.externalTextureNames || [])),
    ];
    const texNote =
      extTexNames.length > 0 && !blendScene.materials.some((m) => m.baseColorTexture)
        ? ` · ${extTexNames.length} external texture ref(s) not packed in .blend`
        : "";
    return {
      object: group,
      formatLabel,
      meshCount: stats.meshCount,
      vertexCount: blendScene.totalVertices,
      triangleCount: blendScene.totalTriangles,
      blendInfo: blendScene.header,
      convertedFromBlend: false,
      externalTextureNames: extTexNames,
      note: `Decoded Blender v${blendScene.header.blenderVersion} (${blendScene.header.compression || "raw"}): ${stats.meshCount} meshes, ${blendScene.totalVertices.toLocaleString()} verts, ${blendScene.totalTriangles.toLocaleString()} tris${texNote}`,
    };
  }

  let object: THREE.Object3D;

  switch (ext) {
    case ".glb":
    case ".gltf": {
      const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
      const gltf = await new GLTFLoader().loadAsync(opts.url);
      object = gltf.scene;
      break;
    }
    case ".obj": {
      const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
      object = await new OBJLoader().loadAsync(opts.url);
      break;
    }
    case ".stl": {
      const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
      const geom = await new STLLoader().loadAsync(opts.url);
      object = ensureGeometryMaterial(geom, opts.accentColor, wireframe);
      break;
    }
    case ".ply": {
      const { PLYLoader } = await import("three/examples/jsm/loaders/PLYLoader.js");
      const geom = await new PLYLoader().loadAsync(opts.url);
      object = ensureGeometryMaterial(geom, opts.accentColor, wireframe);
      break;
    }
    case ".fbx": {
      const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js");
      object = await new FBXLoader().loadAsync(opts.url);
      break;
    }
    case ".dae": {
      const { ColladaLoader } = await import("three/examples/jsm/loaders/ColladaLoader.js");
      const dae = await new ColladaLoader().loadAsync(opts.url);
      object = dae?.scene ?? new THREE.Group();
      break;
    }
    case ".3mf": {
      const { ThreeMFLoader } = await import("three/examples/jsm/loaders/3MFLoader.js");
      object = await new ThreeMFLoader().loadAsync(opts.url);
      break;
    }
    case ".amf": {
      const { AMFLoader } = await import("three/examples/jsm/loaders/AMFLoader.js");
      object = await new AMFLoader().loadAsync(opts.url);
      break;
    }
    case ".3ds": {
      const { TDSLoader } = await import("three/examples/jsm/loaders/TDSLoader.js");
      object = await new TDSLoader().loadAsync(opts.url);
      break;
    }
    case ".lwo": {
      const { LWOLoader } = await import("three/examples/jsm/loaders/LWOLoader.js");
      const lwo = await new LWOLoader().loadAsync(opts.url);
      object = lwo.meshes?.length ? new THREE.Group().add(...lwo.meshes) : new THREE.Group();
      break;
    }
    case ".pcd": {
      const { PCDLoader } = await import("three/examples/jsm/loaders/PCDLoader.js");
      object = await new PCDLoader().loadAsync(opts.url);
      break;
    }
    case ".kmz": {
      const { KMZLoader } = await import("three/examples/jsm/loaders/KMZLoader.js");
      const kmz = await new KMZLoader().loadAsync(opts.url);
      object = kmz.scene;
      break;
    }
    case ".md2": {
      const { MD2Loader } = await import("three/examples/jsm/loaders/MD2Loader.js");
      const geom = await new MD2Loader().loadAsync(opts.url);
      object = ensureGeometryMaterial(geom, opts.accentColor, wireframe);
      break;
    }
    case ".off": {
      const text = opts.bytes
        ? new TextDecoder("utf-8").decode(opts.bytes)
        : await (await fetch(opts.url)).text();
      const geom = parseOffGeometry(text);
      object = ensureGeometryMaterial(geom, opts.accentColor, wireframe);
      break;
    }
    case ".gcode": {
      const { GCodeLoader } = await import("three/examples/jsm/loaders/GCodeLoader.js");
      object = await new GCodeLoader().loadAsync(opts.url);
      break;
    }
    case ".pdb": {
      const { PDBLoader } = await import("three/examples/jsm/loaders/PDBLoader.js");
      const pdb = await new PDBLoader().loadAsync(opts.url);
      const grp = new THREE.Group();
      const atomGeo = new THREE.SphereGeometry(0.18, 12, 12);
      const pos = pdb.geometryAtoms.attributes.position;
      const col = pdb.geometryAtoms.attributes.color;
      for (let i = 0; i < pos.count; i++) {
        const c = col ? new THREE.Color().fromBufferAttribute(col, i) : new THREE.Color(opts.accentColor);
        const m = new THREE.Mesh(atomGeo, new THREE.MeshStandardMaterial({ color: c, roughness: 0.3, metalness: 0.4 }));
        m.position.fromBufferAttribute(pos, i);
        grp.add(m);
      }
      grp.add(
        new THREE.LineSegments(
          pdb.geometryBonds,
          new THREE.LineBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.75 })
        )
      );
      object = grp;
      break;
    }
    case ".svg": {
      const { SVGLoader } = await import("three/examples/jsm/loaders/SVGLoader.js");
      const svg = await new SVGLoader().loadAsync(opts.url);
      const grp = new THREE.Group();
      svg.paths.forEach((p, idx) => {
        const shapes = SVGLoader.createShapes(p);
        shapes.forEach((shape) => {
          const geo = new THREE.ExtrudeGeometry(shape, { depth: 6, bevelEnabled: true, bevelSize: 0.5, bevelThickness: 0.5 });
          const color = p.color?.getStyle?.() || opts.accentColor;
          const m = new THREE.Mesh(
            geo,
            new THREE.MeshStandardMaterial({ color, wireframe, metalness: 0.55, roughness: 0.35 })
          );
          m.name = `SVG_Shape_${idx + 1}`;
          grp.add(m);
        });
      });
      grp.scale.set(1, -1, 1);
      object = grp;
      break;
    }
    case ".bvh": {
      const { BVHLoader } = await import("three/examples/jsm/loaders/BVHLoader.js");
      const bvh = await new BVHLoader().loadAsync(opts.url);
      const grp = new THREE.Group();
      const skel = new THREE.SkeletonHelper(bvh.skeleton.bones[0]);
      grp.add(bvh.skeleton.bones[0]);
      grp.add(skel);
      object = grp;
      break;
    }
    case ".splat": {
      const { SPLATLoader } = await import("three/examples/jsm/loaders/SPLATLoader.js");
      object = (await new SPLATLoader().loadAsync(opts.url)) as unknown as THREE.Object3D;
      break;
    }
    case ".ksplat": {
      const { KSPLATLoader } = await import("three/examples/jsm/loaders/KSPLATLoader.js");
      object = (await new KSPLATLoader().loadAsync(opts.url)) as unknown as THREE.Object3D;
      break;
    }
    case ".spz": {
      const { SPZLoader } = await import("three/examples/jsm/loaders/SPZLoader.js");
      object = (await new SPZLoader().loadAsync(opts.url)) as unknown as THREE.Object3D;
      break;
    }
    default:
      throw new Error(`Unsupported 3D format: ${ext}`);
  }

  const stats = countObjectGeometry(object);
  return {
    object,
    formatLabel,
    meshCount: stats.meshCount,
    vertexCount: stats.vertexCount,
    convertedFromBlend: false,
  };
}
