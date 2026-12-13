export interface BlendFileHeaderInfo {
  valid: boolean;
  pointerSize: 32 | 64;
  endianness: "little" | "big";
  blenderVersion: string;
  blockCount: number;
  dnaStructs: string[];
  objectHints: string[];
  blockCodes: Record<string, number>;
}

/**
 * Pure binary header & block walker for native Blender `.blend` files (`BLENDER-vXXX` or `BLENDER_vXXX`).
 * Extracts Blender version, pointer width, DNA/block structure counts, and scene block hints cleanly.
 */
export function parseBlendHeaderAndBlocks(bytes: Uint8Array): BlendFileHeaderInfo {
  if (bytes.length < 12) {
    return {
      valid: false,
      pointerSize: 64,
      endianness: "little",
      blenderVersion: "unknown",
      blockCount: 0,
      dnaStructs: [],
      objectHints: [],
      blockCodes: {},
    };
  }

  const magic = String.fromCharCode(...bytes.slice(0, 7));
  if (magic !== "BLENDER") {
    return {
      valid: false,
      pointerSize: 64,
      endianness: "little",
      blenderVersion: "unknown",
      blockCount: 0,
      dnaStructs: [],
      objectHints: [],
      blockCodes: {},
    };
  }

  const ptrChar = String.fromCharCode(bytes[7]);
  const endChar = String.fromCharCode(bytes[8]);
  const pointerSize: 32 | 64 = ptrChar === "-" ? 64 : 32;
  const endianness: "little" | "big" = endChar === "v" ? "little" : "big";
  const verRaw = String.fromCharCode(bytes[9], bytes[10], bytes[11]);
  const blenderVersion = /^\d{3}$/.test(verRaw) ? `${verRaw[0]}.${verRaw.slice(1)}` : verRaw;

  const blockCodes: Record<string, number> = {};
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const le = endianness === "little";
  const headerLen = pointerSize === 64 ? 24 : 16;

  let offset = 12;
  let blockCount = 0;
  let dnaOffset = -1;
  let dnaSize = 0;

  while (offset + headerLen <= bytes.length && blockCount < 20_000) {
    const code = String.fromCharCode(
      bytes[offset],
      bytes[offset + 1],
      bytes[offset + 2],
      bytes[offset + 3]
    ).replace(/\0/g, "");
    const size = view.getUint32(offset + 4, le);
    if (!code || size > bytes.length) break;

    blockCodes[code] = (blockCodes[code] || 0) + 1;
    blockCount++;

    if (code === "DNA1") {
      dnaOffset = offset + headerLen;
      dnaSize = size;
      break;
    }
    if (code === "ENDB") break;

    offset += headerLen + size;
  }

  const dnaStructs: string[] = [];
  if (dnaOffset > 0 && dnaOffset + Math.min(dnaSize, 4096) <= bytes.length) {
    const slice = bytes.slice(dnaOffset, Math.min(bytes.length, dnaOffset + Math.min(dnaSize, 8192)));
    const text = new TextDecoder("latin1").decode(slice);
    const known = ["Mesh", "Object", "Camera", "Light", "Scene", "Material", "bNodeTree", "Armature", "Collection"];
    for (const k of known) {
      if (text.includes(k)) dnaStructs.push(k);
    }
  }

  const objectHints: string[] = [];
  if (blockCodes.ME) objectHints.push(`${blockCodes.ME} Mesh block(s)`);
  if (blockCodes.OB) objectHints.push(`${blockCodes.OB} Object block(s)`);
  if (blockCodes.CA) objectHints.push(`${blockCodes.CA} Camera block(s)`);
  if (blockCodes.LA) objectHints.push(`${blockCodes.LA} Light block(s)`);
  if (blockCodes.MA) objectHints.push(`${blockCodes.MA} Material block(s)`);

  return {
    valid: true,
    pointerSize,
    endianness,
    blenderVersion,
    blockCount,
    dnaStructs,
    objectHints,
    blockCodes,
  };
}

export function generateBlenderPythonScript(opts: {
  name: string;
  parts: Array<{
    name: string;
    shape: string;
    dimensions: [number, number, number];
    position: [number, number, number];
    rotation: [number, number, number];
    color: string;
  }>;
}): string {
  const lines = [
    "import bpy",
    "import math",
    "",
    `# Generated cleanly by JARVIS MARK LVI Blender Engine — Model: ${opts.name}`,
    "bpy.ops.object.select_all(action='SELECT')",
    "bpy.ops.object.delete(use_global=False)",
    "",
  ];

  opts.parts.forEach((p, idx) => {
    const [sx, sy, sz] = p.dimensions;
    const [px, py, pz] = p.position;
    const [rx, ry, rz] = p.rotation;
    if (p.shape === "sphere" || p.shape === "icosahedron") {
      lines.push(`bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=${sx.toFixed(3)}, location=(${px.toFixed(3)}, ${pz.toFixed(3)}, ${py.toFixed(3)}))`);
    } else if (p.shape === "cylinder" || p.shape === "capsule") {
      lines.push(`bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=${sx.toFixed(3)}, depth=${sy.toFixed(3)}, location=(${px.toFixed(3)}, ${pz.toFixed(3)}, ${py.toFixed(3)}))`);
    } else if (p.shape === "cone") {
      lines.push(`bpy.ops.mesh.primitive_cone_add(vertices=32, radius1=${sx.toFixed(3)}, depth=${sy.toFixed(3)}, location=(${px.toFixed(3)}, ${pz.toFixed(3)}, ${py.toFixed(3)}))`);
    } else if (p.shape === "torus" || p.shape === "ring") {
      lines.push(`bpy.ops.mesh.primitive_torus_add(major_radius=${sx.toFixed(3)}, minor_radius=${Math.max(0.05, sy).toFixed(3)}, location=(${px.toFixed(3)}, ${pz.toFixed(3)}, ${py.toFixed(3)}))`);
    } else {
      lines.push(`bpy.ops.mesh.primitive_cube_add(size=1.0, location=(${px.toFixed(3)}, ${pz.toFixed(3)}, ${py.toFixed(3)}))`);
      lines.push(`bpy.context.active_object.scale = (${sx.toFixed(3)}, ${sz.toFixed(3)}, ${sy.toFixed(3)})`);
    }
    lines.push(`obj = bpy.context.active_object`);
    lines.push(`obj.name = ${JSON.stringify(p.name || `Part_${idx + 1}`)}`);
    lines.push(`obj.rotation_euler = (${rx.toFixed(3)}, ${rz.toFixed(3)}, ${ry.toFixed(3)})`);
    lines.push(`mat = bpy.data.materials.new(name=${JSON.stringify(`Mat_${idx + 1}`)})`);
    lines.push(`mat.use_nodes = True`);
    lines.push(`obj.data.materials.append(mat)`);
    lines.push("");
  });

  lines.push(`# Export directly to GLB when executed via blender --background --python`);
  lines.push(`# bpy.ops.export_scene.gltf(filepath=${JSON.stringify(`${opts.name}.glb`)}, export_format='GLB')`);
  return lines.join("\n");
}
