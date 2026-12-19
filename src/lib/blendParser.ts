import { decompress as zstdDecompress } from "fzstd";

export interface BlendFileHeaderInfo {
  valid: boolean;
  pointerSize: 32 | 64;
  endianness: "little" | "big";
  blenderVersion: string;
  formatVersion?: 0 | 1;
  compression?: "none" | "zstd" | "gzip";
  blockCount: number;
  dnaStructs: string[];
  objectHints: string[];
  blockCodes: Record<string, number>;
  objectNames?: string[];
  meshNames?: string[];
  materialNames?: string[];
  cameraNames?: string[];
  lightNames?: string[];
  totalVertices?: number;
  totalFaces?: number;
  totalEdges?: number;
}

export interface BlendMaterialTexture {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface BlendMaterial {
  name: string;
  baseColor: [number, number, number, number];
  metallic: number;
  roughness: number;
  emissive?: [number, number, number];
  doubleSided: boolean;
  baseColorTexture?: BlendMaterialTexture;
  normalTexture?: BlendMaterialTexture;
  roughnessTexture?: BlendMaterialTexture;
  externalTextureNames?: string[];
}

export interface BlendMeshGeometryData {
  positions: Float32Array;
  uvs?: Float32Array;
  normals?: Float32Array;
  colors?: Float32Array;
  edgePositions?: Float32Array;
  vertexCount: number;
  faceCount: number;
  triangleCount: number;
  groups: Array<{ start: number; count: number; materialIndex: number }>;
}

export interface BlendMeshObject {
  name: string;
  meshName: string;
  type: number;
  location: [number, number, number];
  rotationEuler: [number, number, number];
  rotationQuat: [number, number, number, number];
  rotationMode: number;
  scale: [number, number, number];
  parentName: string | null;
  hidden: boolean;
  materials: number[];
  geometry: BlendMeshGeometryData;
}

export interface BlendScene {
  header: BlendFileHeaderInfo;
  materials: BlendMaterial[];
  objects: BlendMeshObject[];
  totalVertices: number;
  totalFaces: number;
  totalTriangles: number;
}

interface BlendBlock {
  code: string;
  len: number;
  old: bigint;
  sdna: number;
  nr: number;
  body: number;
}

interface SdnaField {
  type: string;
  rawName: string;
  cleanName: string;
  off: number;
  size: number;
  isPtr: boolean;
  elementCount: number;
}

interface SdnaStruct {
  index: number;
  name: string;
  size: number;
  fields: SdnaField[];
  fieldMap: Map<string, SdnaField>;
}

interface ParsedSdna {
  names: string[];
  types: string[];
  tlens: number[];
  structs: SdnaStruct[];
  structByName: Map<string, SdnaStruct>;
}

interface UnpackedBlend {
  bytes: Uint8Array;
  compression: "none" | "zstd" | "gzip";
}

interface ParsedBlendStream {
  bytes: Uint8Array;
  view: DataView;
  le: boolean;
  ptrSize: 32 | 64;
  formatVersion: 0 | 1;
  blenderVersion: string;
  compression: "none" | "zstd" | "gzip";
  blocks: BlendBlock[];
  byOld: Map<bigint, BlendBlock>;
  blockCodes: Record<string, number>;
  dnaBlock: BlendBlock | null;
  sdna: ParsedSdna | null;
}

const latin1Decoder = new TextDecoder("latin1");

function isZstdMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x28 &&
    bytes[1] === 0xb5 &&
    bytes[2] === 0x2f &&
    bytes[3] === 0xfd
  );
}

function isSkippableZstdMagic(bytes: Uint8Array, offset = 0): boolean {
  if (offset + 8 > bytes.length) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const m = view.getUint32(offset, true);
  return m >= 0x184d2a50 && m <= 0x184d2a5f;
}

function isGzipMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * Decompresses single-frame or seekable multi-frame Zstandard `.blend` files
 * (skipping Blender seek-table skippable frames 0x184D2A50..0x184D2A5F).
 */
export function decompressZstdBlend(bytes: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  while (offset + 8 <= bytes.length && isSkippableZstdMagic(bytes, offset)) {
    const skipLen = view.getUint32(offset + 4, true);
    offset += 8 + skipLen;
  }

  if (offset === 0) {
    try {
      return zstdDecompress(bytes);
    } catch {
      // Fall through to frame-scanning loop below for seekable multi-frame streams
    }
  }

  while (offset + 4 <= bytes.length) {
    if (isSkippableZstdMagic(bytes, offset)) {
      const skipLen = view.getUint32(offset + 4, true);
      offset += 8 + skipLen;
      continue;
    }
    if (
      bytes[offset] !== 0x28 ||
      bytes[offset + 1] !== 0xb5 ||
      bytes[offset + 2] !== 0x2f ||
      bytes[offset + 3] !== 0xfd
    ) {
      break;
    }
    let next = bytes.length;
    for (let i = offset + 4; i + 4 <= bytes.length; i++) {
      if (
        (bytes[i] === 0x28 && bytes[i + 1] === 0xb5 && bytes[i + 2] === 0x2f && bytes[i + 3] === 0xfd) ||
        isSkippableZstdMagic(bytes, i)
      ) {
        try {
          chunks.push(zstdDecompress(bytes.subarray(offset, i)));
          next = i;
          break;
        } catch {
          // False positive magic bytes inside compressed payload; keep scanning
        }
      }
    }
    if (next === bytes.length) {
      chunks.push(zstdDecompress(bytes.subarray(offset)));
      break;
    }
    offset = next;
  }

  if (chunks.length === 1) return chunks[0];
  if (chunks.length === 0) throw new Error("Failed to decompress zstd .blend stream");
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

function unpackBlendBytesSync(input: Uint8Array): UnpackedBlend {
  if (isZstdMagic(input) || isSkippableZstdMagic(input)) {
    return { bytes: decompressZstdBlend(input), compression: "zstd" };
  }
  if (isGzipMagic(input)) {
    return { bytes: input, compression: "gzip" };
  }
  return { bytes: input, compression: "none" };
}

async function unpackBlendBytesAsync(input: Uint8Array): Promise<UnpackedBlend> {
  if (isZstdMagic(input) || isSkippableZstdMagic(input)) {
    return { bytes: decompressZstdBlend(input), compression: "zstd" };
  }
  if (isGzipMagic(input)) {
    if (typeof DecompressionStream !== "undefined") {
      const ds = new DecompressionStream("gzip");
      const writer = ds.writable.getWriter();
      const copy = new Uint8Array(input.byteLength);
      copy.set(input);
      void writer.write(copy).then(() => writer.close());
      const buf = await new Response(ds.readable).arrayBuffer();
      return { bytes: new Uint8Array(buf), compression: "gzip" };
    }
    throw new Error("Gzip .blend decompression requires DecompressionStream support.");
  }
  return { bytes: input, compression: "none" };
}

function readCString(bytes: Uint8Array, start: number, maxEnd = bytes.length): { str: string; next: number } {
  let end = start;
  const limit = Math.min(maxEnd, bytes.length);
  while (end < limit && bytes[end] !== 0) end++;
  return {
    str: latin1Decoder.decode(bytes.subarray(start, end)),
    next: end + 1,
  };
}

function readFixedString(bytes: Uint8Array, offset: number, maxLen: number): string {
  if (offset < 0 || offset >= bytes.length) return "";
  const limit = Math.min(bytes.length, offset + maxLen);
  let end = offset;
  while (end < limit && bytes[end] !== 0) end++;
  return latin1Decoder.decode(bytes.subarray(offset, end));
}

function parseSdna(bytes: Uint8Array, view: DataView, dnaBlock: BlendBlock, le: boolean, ptrBytes: number): ParsedSdna {
  const base = dnaBlock.body;
  const endLimit = Math.min(bytes.length, base + dnaBlock.len);
  const align4 = (rel: number) => (rel + 3) & ~3;

  let r = 0;
  const id = latin1Decoder.decode(bytes.subarray(base + r, base + r + 4));
  if (id !== "SDNA") {
    throw new Error(`Invalid SDNA marker: ${id}`);
  }
  r += 4;

  // NAME section
  r += 4;
  const nNames = view.getInt32(base + r, le);
  r += 4;
  const names: string[] = new Array(nNames);
  for (let i = 0; i < nNames && base + r < endLimit; i++) {
    const res = readCString(bytes, base + r, endLimit);
    names[i] = res.str;
    r = res.next - base;
  }
  r = align4(r);

  // TYPE section
  r += 4;
  const nTypes = view.getInt32(base + r, le);
  r += 4;
  const types: string[] = new Array(nTypes);
  const typeIndexMap = new Map<string, number>();
  for (let i = 0; i < nTypes && base + r < endLimit; i++) {
    const res = readCString(bytes, base + r, endLimit);
    types[i] = res.str;
    typeIndexMap.set(res.str, i);
    r = res.next - base;
  }
  r = align4(r);

  // TLEN section
  r += 4;
  const tlens: number[] = new Array(nTypes);
  for (let i = 0; i < nTypes && base + r + 2 <= endLimit; i++) {
    tlens[i] = view.getUint16(base + r, le);
    r += 2;
  }
  r = align4(r);

  // STRC section
  r += 4;
  const nStructs = view.getInt32(base + r, le);
  r += 4;

  const structs: SdnaStruct[] = [];
  const structByName = new Map<string, SdnaStruct>();

  for (let i = 0; i < nStructs && base + r + 4 <= endLimit; i++) {
    const typeIdx = view.getUint16(base + r, le);
    r += 2;
    const nFields = view.getUint16(base + r, le);
    r += 2;
    const fields: SdnaField[] = [];
    const fieldMap = new Map<string, SdnaField>();
    let off = 0;

    for (let j = 0; j < nFields && base + r + 4 <= endLimit; j++) {
      const fTypeIdx = view.getUint16(base + r, le);
      r += 2;
      const fNameIdx = view.getUint16(base + r, le);
      r += 2;
      const fType = types[fTypeIdx] || "";
      const rawName = names[fNameIdx] || "";
      const isPtr = rawName.includes("*") || rawName.startsWith("(");
      let elementCount = 1;
      for (const m of rawName.matchAll(/\[(\d+)\]/g)) {
        elementCount *= Math.max(1, parseInt(m[1], 10));
      }
      const elemSize = isPtr ? ptrBytes : tlens[fTypeIdx] ?? (typeIndexMap.has(fType) ? tlens[typeIndexMap.get(fType)!] : 0);
      const byteSize = elemSize * elementCount;
      const cleanName = rawName.replace(/[()*]/g, "").replace(/\[.*\]/g, "");
      const field: SdnaField = {
        type: fType,
        rawName,
        cleanName,
        off,
        size: byteSize,
        isPtr,
        elementCount,
      };
      fields.push(field);
      fieldMap.set(cleanName, field);
      off += byteSize;
    }

    const sName = types[typeIdx] || `Struct_${i}`;
    const struct: SdnaStruct = {
      index: i,
      name: sName,
      size: tlens[typeIdx] || off,
      fields,
      fieldMap,
    };
    structs.push(struct);
    structByName.set(sName, struct);
  }

  return { names, types, tlens, structs, structByName };
}

function parseBlendStream(bytes: Uint8Array, compression: "none" | "zstd" | "gzip"): ParsedBlendStream | null {
  if (bytes.length < 12) return null;
  const magic = latin1Decoder.decode(bytes.subarray(0, 7));
  if (magic !== "BLENDER") return null;

  let formatVersion: 0 | 1 = 0;
  let ptrSize: 32 | 64 = 64;
  let le = true;
  let blenderVersion = "unknown";
  let startOffset = 12;
  let bheadLen = 24;

  // Format v1 (Blender 5.0+): "BLENDER17-01v0500" (17 bytes, LargeBHead8 = 32 bytes)
  if (
    bytes.length >= 17 &&
    bytes[7] >= 0x30 &&
    bytes[7] <= 0x39 &&
    bytes[8] >= 0x30 &&
    bytes[8] <= 0x39
  ) {
    const hdrLen = parseInt(latin1Decoder.decode(bytes.subarray(7, 9)), 10);
    if (hdrLen === 17 && bytes[9] === 0x2d) {
      formatVersion = 1;
      ptrSize = 64;
      const verStart = bytes[12] === 0x76 || bytes[12] === 0x56 ? 13 : bytes[11] === 0x76 || bytes[11] === 0x56 ? 12 : 13;
      const verRaw = latin1Decoder.decode(bytes.subarray(verStart, Math.min(hdrLen, verStart + 4))).trim();
      if (/^\d{4}$/.test(verRaw)) {
        blenderVersion = `${parseInt(verRaw.slice(0, 2), 10)}.${verRaw.slice(2)}`;
      } else if (/^\d{3}$/.test(verRaw)) {
        blenderVersion = `${verRaw[0]}.${verRaw.slice(1)}`;
      } else {
        blenderVersion = verRaw || "5.0";
      }
      le = bytes[verStart - 1] !== 0x56;
      startOffset = hdrLen;
      bheadLen = 32;
    }
  }

  if (formatVersion === 0) {
    const ptrChar = latin1Decoder.decode(bytes.subarray(7, 8));
    const endChar = latin1Decoder.decode(bytes.subarray(8, 9));
    ptrSize = ptrChar === "-" ? 64 : 32;
    le = endChar === "v";
    const verRaw = latin1Decoder.decode(bytes.subarray(9, 12));
    blenderVersion = /^\d{3}$/.test(verRaw) ? `${verRaw[0]}.${verRaw.slice(1)}` : verRaw;
    startOffset = 12;
    bheadLen = ptrSize === 64 ? 24 : 20;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const blocks: BlendBlock[] = [];
  const byOld = new Map<bigint, BlendBlock>();
  const blockCodes: Record<string, number> = {};
  let dnaBlock: BlendBlock | null = null;

  let pos = startOffset;
  const maxBlocks = 200_000;
  while (pos + bheadLen <= bytes.length && blocks.length < maxBlocks) {
    const code = latin1Decoder.decode(bytes.subarray(pos, pos + 4)).replace(/\0/g, "");
    if (!code) break;

    let len = 0;
    let nr = 0;
    let sdnaIdx = 0;
    let old = 0n;

    if (formatVersion === 1) {
      sdnaIdx = view.getInt32(pos + 4, le);
      old = view.getBigUint64(pos + 8, le);
      len = Number(view.getBigInt64(pos + 16, le));
      nr = Number(view.getBigInt64(pos + 24, le));
    } else if (ptrSize === 64) {
      len = view.getInt32(pos + 4, le);
      old = view.getBigUint64(pos + 8, le);
      sdnaIdx = view.getInt32(pos + 16, le);
      nr = view.getInt32(pos + 20, le);
    } else {
      len = view.getInt32(pos + 4, le);
      old = BigInt(view.getUint32(pos + 8, le));
      sdnaIdx = view.getInt32(pos + 12, le);
      nr = view.getInt32(pos + 16, le);
    }

    const body = pos + bheadLen;
    if (len < 0 || body + len > bytes.length) break;

    const block: BlendBlock = { code, len, old, sdna: sdnaIdx, nr, body };
    blocks.push(block);
    if (old !== 0n && !byOld.has(old)) {
      byOld.set(old, block);
    }
    blockCodes[code] = (blockCodes[code] || 0) + 1;

    if (code === "DNA1") dnaBlock = block;
    if (code === "ENDB") break;

    pos = body + len;
  }

  let sdna: ParsedSdna | null = null;
  if (dnaBlock) {
    try {
      sdna = parseSdna(bytes, view, dnaBlock, le, ptrSize / 8);
    } catch {
      sdna = null;
    }
  }

  return {
    bytes,
    view,
    le,
    ptrSize,
    formatVersion,
    blenderVersion,
    compression,
    blocks,
    byOld,
    blockCodes,
    dnaBlock,
    sdna,
  };
}

function readPtr(stream: ParsedBlendStream, offset: number): bigint {
  if (offset < 0 || offset + stream.ptrSize / 8 > stream.bytes.length) return 0n;
  if (stream.ptrSize === 64) return stream.view.getBigUint64(offset, stream.le);
  return BigInt(stream.view.getUint32(offset, stream.le));
}

function readIdNameFromBlock(stream: ParsedBlendStream, block: BlendBlock): string {
  const idStruct = stream.sdna?.structByName.get("ID");
  const nameField = idStruct?.fieldMap.get("name");
  if (nameField && block.body + nameField.off + 2 <= stream.bytes.length) {
    const raw = readFixedString(stream.bytes, block.body + nameField.off, nameField.size || 66);
    if (raw.length > 2 && /^(OB|ME|MA|CA|LA|SC|AR|CO|IM|NT|WO|GR)/.test(raw)) {
      return raw.slice(2).trim();
    }
    if (raw.trim()) return raw.trim();
  }
  const fallbackOffsets = [
    block.body + stream.ptrSize / 4,
    block.body + (stream.ptrSize / 8) * 3,
    block.body + (stream.ptrSize / 8) * 4,
    block.body + (stream.ptrSize / 8) * 5,
  ];
  for (const off of fallbackOffsets) {
    if (off + 4 > stream.bytes.length || off >= block.body + block.len) continue;
    const prefix = latin1Decoder.decode(stream.bytes.subarray(off, off + 2));
    if (!/^(OB|ME|MA|CA|LA|SC|AR|CO|IM)$/.test(prefix)) continue;
    const raw = readFixedString(stream.bytes, off + 2, Math.min(64, block.body + block.len - (off + 2)));
    if (raw.trim() && /^[\x20-\x7e]+$/.test(raw.trim())) return raw.trim();
  }
  return "";
}

function extractHeaderInfo(stream: ParsedBlendStream): BlendFileHeaderInfo {
  const objectNames: string[] = [];
  const meshNames: string[] = [];
  const materialNames: string[] = [];
  const cameraNames: string[] = [];
  const lightNames: string[] = [];
  let totalVertices = 0;
  let totalFaces = 0;
  let totalEdges = 0;

  const pushUnique = (arr: string[], name: string) => {
    if (name && arr.length < 128 && !arr.includes(name)) arr.push(name);
  };

  const meshStruct = stream.sdna?.structByName.get("Mesh");
  const tvField = meshStruct?.fieldMap.get("totvert") || meshStruct?.fieldMap.get("verts_num");
  const teField = meshStruct?.fieldMap.get("totedge") || meshStruct?.fieldMap.get("edges_num");
  const tpField = meshStruct?.fieldMap.get("totpoly") || meshStruct?.fieldMap.get("faces_num");

  for (const b of stream.blocks) {
    if (b.code === "OB") pushUnique(objectNames, readIdNameFromBlock(stream, b));
    else if (b.code === "ME") {
      pushUnique(meshNames, readIdNameFromBlock(stream, b));
      if (tvField && b.body + tvField.off + 4 <= stream.bytes.length) {
        const v = stream.view.getInt32(b.body + tvField.off, stream.le);
        if (v > 0 && v < 100_000_000) totalVertices += v;
      }
      if (teField && b.body + teField.off + 4 <= stream.bytes.length) {
        const e = stream.view.getInt32(b.body + teField.off, stream.le);
        if (e > 0 && e < 100_000_000) totalEdges += e;
      }
      if (tpField && b.body + tpField.off + 4 <= stream.bytes.length) {
        const f = stream.view.getInt32(b.body + tpField.off, stream.le);
        if (f > 0 && f < 100_000_000) totalFaces += f;
      }
    } else if (b.code === "MA") pushUnique(materialNames, readIdNameFromBlock(stream, b));
    else if (b.code === "CA") pushUnique(cameraNames, readIdNameFromBlock(stream, b));
    else if (b.code === "LA") pushUnique(lightNames, readIdNameFromBlock(stream, b));
  }

  const dnaStructs: string[] = [];
  if (stream.sdna) {
    const interesting = ["Mesh", "Object", "Camera", "Light", "Scene", "Material", "bNodeTree", "Armature", "Collection", "AttributeStorage"];
    for (const k of interesting) {
      if (stream.sdna.structByName.has(k)) dnaStructs.push(k);
    }
  } else if (stream.dnaBlock) {
    const slice = stream.bytes.subarray(
      stream.dnaBlock.body,
      Math.min(stream.bytes.length, stream.dnaBlock.body + Math.min(stream.dnaBlock.len, 8192))
    );
    const text = latin1Decoder.decode(slice);
    for (const k of ["Mesh", "Object", "Camera", "Light", "Scene", "Material", "bNodeTree", "Armature", "Collection"]) {
      if (text.includes(k)) dnaStructs.push(k);
    }
  }

  const objectHints: string[] = [];
  if (stream.blockCodes.ME) objectHints.push(`${stream.blockCodes.ME} Mesh block(s)`);
  if (stream.blockCodes.OB) objectHints.push(`${stream.blockCodes.OB} Object block(s)`);
  if (stream.blockCodes.CA) objectHints.push(`${stream.blockCodes.CA} Camera block(s)`);
  if (stream.blockCodes.LA) objectHints.push(`${stream.blockCodes.LA} Light block(s)`);
  if (stream.blockCodes.MA) objectHints.push(`${stream.blockCodes.MA} Material block(s)`);

  return {
    valid: true,
    pointerSize: stream.ptrSize,
    endianness: stream.le ? "little" : "big",
    blenderVersion: stream.blenderVersion,
    formatVersion: stream.formatVersion,
    compression: stream.compression,
    blockCount: stream.blocks.length,
    dnaStructs,
    objectHints,
    blockCodes: stream.blockCodes,
    objectNames,
    meshNames,
    materialNames,
    cameraNames,
    lightNames,
    totalVertices,
    totalFaces,
    totalEdges,
  };
}

function emptyHeaderInfo(compression: "none" | "zstd" | "gzip" = "none"): BlendFileHeaderInfo {
  return {
    valid: false,
    pointerSize: 64,
    endianness: "little",
    blenderVersion: "unknown",
    compression,
    blockCount: 0,
    dnaStructs: [],
    objectHints: [],
    blockCodes: {},
    objectNames: [],
    meshNames: [],
    materialNames: [],
    cameraNames: [],
    lightNames: [],
    totalVertices: 0,
    totalFaces: 0,
    totalEdges: 0,
  };
}

/**
 * Synchronous header, compression & SDNA datablock parser for native Blender `.blend` files.
 * Supports uncompressed (`BLENDER`), Zstandard-compressed (`0x28 0xB5 0x2F 0xFD`, Blender 3.0–5.x),
 * legacy v0 (`BHead4`/`BHead8`), and Blender 5.0 `BLENDER17` (`LargeBHead8`).
 */
export function parseBlendHeaderAndBlocks(bytes: Uint8Array): BlendFileHeaderInfo {
  try {
    const unpacked = unpackBlendBytesSync(bytes);
    if (unpacked.compression === "gzip") {
      return { ...emptyHeaderInfo("gzip"), valid: true };
    }
    const stream = parseBlendStream(unpacked.bytes, unpacked.compression);
    if (!stream) return emptyHeaderInfo(unpacked.compression);
    return extractHeaderInfo(stream);
  } catch {
    return emptyHeaderInfo();
  }
}

interface CustomDataLayerInfo {
  name: string;
  type: number;
  dataBlock: BlendBlock | null;
}

function readCustomDataLayers(
  stream: ParsedBlendStream,
  cdOffset: number
): CustomDataLayerInfo[] {
  const cdStruct = stream.sdna?.structByName.get("CustomData");
  const cdlStruct = stream.sdna?.structByName.get("CustomDataLayer");
  if (!cdStruct || !cdlStruct) return [];

  const layersField = cdStruct.fieldMap.get("layers");
  const totField = cdStruct.fieldMap.get("totlayer");
  if (!layersField || !totField) return [];

  const totlayer = stream.view.getInt32(cdOffset + totField.off, stream.le);
  const layersPtr = readPtr(stream, cdOffset + layersField.off);
  if (totlayer <= 0 || totlayer > 512 || layersPtr === 0n) return [];
  const layersBlock = stream.byOld.get(layersPtr);
  if (!layersBlock) return [];

  const typeField = cdlStruct.fieldMap.get("type");
  const nameField = cdlStruct.fieldMap.get("name");
  const dataField = cdlStruct.fieldMap.get("data");
  if (!typeField || !nameField || !dataField) return [];

  const stride = cdlStruct.size > 0 ? cdlStruct.size : Math.floor(layersBlock.len / totlayer);
  const out: CustomDataLayerInfo[] = [];

  for (let i = 0; i < totlayer; i++) {
    const lo = layersBlock.body + i * stride;
    if (lo + stride > layersBlock.body + layersBlock.len) break;
    const type = stream.view.getInt32(lo + typeField.off, stream.le);
    const name = readFixedString(stream.bytes, lo + nameField.off, nameField.size || 68);
    const dataPtr = readPtr(stream, lo + dataField.off);
    const dataBlock = dataPtr !== 0n ? stream.byOld.get(dataPtr) ?? null : null;
    out.push({ name, type, dataBlock });
  }
  return out;
}

interface AttributeLayerInfo {
  name: string;
  domain: number;
  dataType: number;
  dataBlock: BlendBlock | null;
}

function readAttributeStorageLayers(
  stream: ParsedBlendStream,
  asOffset: number
): AttributeLayerInfo[] {
  const asStruct = stream.sdna?.structByName.get("AttributeStorage");
  const attrStruct = stream.sdna?.structByName.get("Attribute");
  if (!asStruct || !attrStruct) return [];

  const arrField = asStruct.fieldMap.get("dna_attributes");
  const numField = asStruct.fieldMap.get("dna_attributes_num");
  if (!arrField || !numField) return [];

  const count = stream.view.getInt32(asOffset + numField.off, stream.le);
  const arrPtr = readPtr(stream, asOffset + arrField.off);
  if (count <= 0 || count > 512 || arrPtr === 0n) return [];
  const arrBlock = stream.byOld.get(arrPtr);
  if (!arrBlock) return [];

  const nameField = attrStruct.fieldMap.get("name");
  const dtField = attrStruct.fieldMap.get("data_type");
  const domField = attrStruct.fieldMap.get("domain");
  const dataField = attrStruct.fieldMap.get("data");
  if (!nameField || !dtField || !domField || !dataField) return [];

  const stride = attrStruct.size > 0 ? attrStruct.size : Math.floor(arrBlock.len / count);
  const out: AttributeLayerInfo[] = [];

  for (let i = 0; i < count; i++) {
    const ao = arrBlock.body + i * stride;
    if (ao + stride > arrBlock.body + arrBlock.len) break;
    const namePtr = readPtr(stream, ao + nameField.off);
    const nameBlock = namePtr !== 0n ? stream.byOld.get(namePtr) : null;
    const name = nameBlock ? readFixedString(stream.bytes, nameBlock.body, nameBlock.len) : "";
    const dataType = stream.view.getInt16(ao + dtField.off, stream.le);
    const domain = stream.view.getInt8(ao + domField.off);
    const storagePtr = readPtr(stream, ao + dataField.off);
    const storageBlock = storagePtr !== 0n ? stream.byOld.get(storagePtr) ?? null : null;

    let dataBlock: BlendBlock | null = storageBlock;
    if (storageBlock && stream.sdna) {
      const storageStruct = stream.sdna.structs[storageBlock.sdna];
      const innerDataField = storageStruct?.fieldMap.get("data");
      if (innerDataField) {
        const innerPtr = readPtr(stream, storageBlock.body + innerDataField.off);
        const innerBlock = innerPtr !== 0n ? stream.byOld.get(innerPtr) ?? null : null;
        if (innerBlock) dataBlock = innerBlock;
      }
    }
    out.push({ name, domain, dataType, dataBlock });
  }
  return out;
}

function triangulatePolygon(
  verts: Float32Array,
  vertCount: number,
  faceVertIndices: number[]
): Array<[number, number, number]> {
  const n = faceVertIndices.length;
  if (n < 3) return [];
  if (n === 3) return [[0, 1, 2]];
  if (n === 4) {
    const i0 = faceVertIndices[0];
    const i1 = faceVertIndices[1];
    const i2 = faceVertIndices[2];
    const i3 = faceVertIndices[3];
    if (i0 < vertCount && i1 < vertCount && i2 < vertCount && i3 < vertCount) {
      const dx02 = verts[i0 * 3] - verts[i2 * 3];
      const dy02 = verts[i0 * 3 + 1] - verts[i2 * 3 + 1];
      const dz02 = verts[i0 * 3 + 2] - verts[i2 * 3 + 2];
      const d02 = dx02 * dx02 + dy02 * dy02 + dz02 * dz02;

      const dx13 = verts[i1 * 3] - verts[i3 * 3];
      const dy13 = verts[i1 * 3 + 1] - verts[i3 * 3 + 1];
      const dz13 = verts[i1 * 3 + 2] - verts[i3 * 3 + 2];
      const d13 = dx13 * dx13 + dy13 * dy13 + dz13 * dz13;
      if (d13 < d02) {
        return [
          [0, 1, 3],
          [1, 2, 3],
        ];
      }
    }
    return [
      [0, 1, 2],
      [0, 2, 3],
    ];
  }

  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < n; i++) {
    const a = faceVertIndices[i] * 3;
    const b = faceVertIndices[(i + 1) % n] * 3;
    if (a + 2 >= verts.length || b + 2 >= verts.length) continue;
    nx += (verts[a + 1] - verts[b + 1]) * (verts[a + 2] + verts[b + 2]);
    ny += (verts[a + 2] - verts[b + 2]) * (verts[a] + verts[b]);
    nz += (verts[a] - verts[b]) * (verts[a + 1] + verts[b + 1]);
  }
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  const az = Math.abs(nz);
  const dropAxis = az >= ax && az >= ay ? 2 : ay >= ax ? 1 : 0;
  const pts2d: Array<[number, number]> = faceVertIndices.map((vi) => {
    const o = vi * 3;
    const vx = verts[o] || 0;
    const vy = verts[o + 1] || 0;
    const vz = verts[o + 2] || 0;
    if (dropAxis === 2) return [vx, vy];
    if (dropAxis === 1) return [vx, vz];
    return [vy, vz];
  });

  let signedArea = 0;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = pts2d[i];
    const [x2, y2] = pts2d[(i + 1) % n];
    signedArea += x1 * y2 - x2 * y1;
  }
  const indices = Array.from({ length: n }, (_, i) => i);
  if (signedArea < 0) indices.reverse();

  const cross = (a: [number, number], b: [number, number], c: [number, number]) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

  const pointInTri = (
    p: [number, number],
    a: [number, number],
    b: [number, number],
    c: [number, number]
  ) =>
    cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;

  const tris: Array<[number, number, number]> = [];
  let guard = n * n + 10;
  while (indices.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < indices.length; i++) {
      const iPrev = indices[(i + indices.length - 1) % indices.length];
      const iCurr = indices[i];
      const iNext = indices[(i + 1) % indices.length];
      const a = pts2d[iPrev];
      const b = pts2d[iCurr];
      const c = pts2d[iNext];
      if (cross(a, b, c) <= 1e-10) continue;

      let inside = false;
      for (let j = 0; j < indices.length; j++) {
        const ij = indices[j];
        if (ij === iPrev || ij === iCurr || ij === iNext) continue;
        if (pointInTri(pts2d[ij], a, b, c)) {
          inside = true;
          break;
        }
      }
      if (!inside) {
        tris.push([iPrev, iCurr, iNext]);
        indices.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) break;
  }
  if (indices.length === 3) {
    tris.push([indices[0], indices[1], indices[2]]);
  } else if (tris.length === 0) {
    for (let i = 1; i < n - 1; i++) {
      tris.push([0, i, i + 1]);
    }
  }
  return tris;
}

function sniffImageMime(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function extractPackedImage(stream: ParsedBlendStream, imgBlock: BlendBlock): BlendMaterialTexture | undefined {
  const imgStruct = stream.sdna?.structByName.get("Image");
  const pfStruct = stream.sdna?.structByName.get("PackedFile");
  if (!imgStruct || !pfStruct) return undefined;

  const pfField = imgStruct.fieldMap.get("packedfile");
  if (!pfField) return undefined;
  const pfPtr = readPtr(stream, imgBlock.body + pfField.off);
  if (pfPtr === 0n) return undefined;
  const pfBlock = stream.byOld.get(pfPtr);
  if (!pfBlock) return undefined;

  const sizeField = pfStruct.fieldMap.get("size");
  const dataField = pfStruct.fieldMap.get("data");
  if (!sizeField || !dataField) return undefined;

  const sz = stream.view.getInt32(pfBlock.body + sizeField.off, stream.le);
  const dataPtr = readPtr(stream, pfBlock.body + dataField.off);
  const dataBlock = dataPtr !== 0n ? stream.byOld.get(dataPtr) : null;
  if (!dataBlock || sz <= 0 || sz > dataBlock.len) return undefined;

  const raw = stream.bytes.slice(dataBlock.body, dataBlock.body + sz);
  const mime = sniffImageMime(raw);
  if (!mime) return undefined;

  return {
    name: readIdNameFromBlock(stream, imgBlock) || "embedded_texture",
    mimeType: mime,
    bytes: raw,
  };
}

function parseMaterialBlock(stream: ParsedBlendStream, maBlock: BlendBlock): BlendMaterial {
  const name = readIdNameFromBlock(stream, maBlock) || "Material";
  const mat: BlendMaterial = {
    name,
    baseColor: [0.8, 0.8, 0.8, 1],
    metallic: 0.2,
    roughness: 0.5,
    doubleSided: true,
    externalTextureNames: [],
  };

  const maStruct = stream.sdna?.structByName.get("Material");
  if (!maStruct) return mat;

  const rf = maStruct.fieldMap.get("r");
  const gf = maStruct.fieldMap.get("g");
  const bf = maStruct.fieldMap.get("b");
  const af = maStruct.fieldMap.get("a");
  const metf = maStruct.fieldMap.get("metallic");
  const rghf = maStruct.fieldMap.get("roughness");
  if (rf && gf && bf) {
    mat.baseColor = [
      stream.view.getFloat32(maBlock.body + rf.off, stream.le),
      stream.view.getFloat32(maBlock.body + gf.off, stream.le),
      stream.view.getFloat32(maBlock.body + bf.off, stream.le),
      af ? stream.view.getFloat32(maBlock.body + af.off, stream.le) : 1,
    ];
  }
  if (metf) mat.metallic = stream.view.getFloat32(maBlock.body + metf.off, stream.le);
  if (rghf) mat.roughness = stream.view.getFloat32(maBlock.body + rghf.off, stream.le);

  const ntField = maStruct.fieldMap.get("nodetree");
  const ntStruct = stream.sdna?.structByName.get("bNodeTree");
  const lbStruct = stream.sdna?.structByName.get("ListBase");
  const nodeStruct = stream.sdna?.structByName.get("bNode");
  const sockStruct = stream.sdna?.structByName.get("bNodeSocket");
  const rgbaValStruct = stream.sdna?.structByName.get("bNodeSocketValueRGBA");
  const floatValStruct = stream.sdna?.structByName.get("bNodeSocketValueFloat");
  if (!ntField || !ntStruct || !lbStruct || !nodeStruct || !sockStruct) return mat;

  const ntPtr = readPtr(stream, maBlock.body + ntField.off);
  const ntBlock = ntPtr !== 0n ? stream.byOld.get(ntPtr) : null;
  if (!ntBlock) return mat;

  const nodesLbField = ntStruct.fieldMap.get("nodes");
  const firstField = lbStruct.fieldMap.get("first");
  const nodeNext = nodeStruct.fieldMap.get("next");
  const nodeIdName = nodeStruct.fieldMap.get("idname");
  const nodeId = nodeStruct.fieldMap.get("id");
  const nodeInputs = nodeStruct.fieldMap.get("inputs");
  const sockNext = sockStruct.fieldMap.get("next");
  const sockName = sockStruct.fieldMap.get("name");
  const sockDefault = sockStruct.fieldMap.get("default_value");
  const rgbaValField = rgbaValStruct?.fieldMap.get("value");
  const floatValField = floatValStruct?.fieldMap.get("value");

  if (!nodesLbField || !firstField || !nodeNext || !nodeIdName) return mat;

  let np = readPtr(stream, ntBlock.body + nodesLbField.off + firstField.off);
  let safety = 0;
  while (np !== 0n && safety++ < 256) {
    const nb = stream.byOld.get(np);
    if (!nb) break;
    const idName = readFixedString(stream.bytes, nb.body + nodeIdName.off, nodeIdName.size || 64);

    if (idName.includes("TexImage") && nodeId) {
      const imgPtr = readPtr(stream, nb.body + nodeId.off);
      const imgBlock = imgPtr !== 0n ? stream.byOld.get(imgPtr) : null;
      if (imgBlock) {
        const imgName = readIdNameFromBlock(stream, imgBlock);
        const packed = extractPackedImage(stream, imgBlock);
        const lower = imgName.toLowerCase();
        if (packed) {
          if (/nor|normal|nrm|bump/.test(lower) && !mat.normalTexture) {
            mat.normalTexture = packed;
          } else if (/rough|rgh/.test(lower) && !mat.roughnessTexture) {
            mat.roughnessTexture = packed;
          } else if (/diff|albedo|base|col|color/.test(lower) || !mat.baseColorTexture) {
            mat.baseColorTexture = packed;
          }
        } else if (imgName) {
          mat.externalTextureNames?.push(imgName);
        }
      }
    }

    if (idName.includes("BsdfPrincipled") && nodeInputs && sockNext && sockName && sockDefault) {
      let sp = readPtr(stream, nb.body + nodeInputs.off + firstField.off);
      let sSafety = 0;
      while (sp !== 0n && sSafety++ < 128) {
        const sb = stream.byOld.get(sp);
        if (!sb) break;
        const sName = readFixedString(stream.bytes, sb.body + sockName.off, sockName.size || 64);
        const dvPtr = readPtr(stream, sb.body + sockDefault.off);
        const dvBlock = dvPtr !== 0n ? stream.byOld.get(dvPtr) : null;
        if (dvBlock) {
          if (sName === "Base Color" && rgbaValField && dvBlock.len >= rgbaValField.off + 16) {
            mat.baseColor = [
              stream.view.getFloat32(dvBlock.body + rgbaValField.off, stream.le),
              stream.view.getFloat32(dvBlock.body + rgbaValField.off + 4, stream.le),
              stream.view.getFloat32(dvBlock.body + rgbaValField.off + 8, stream.le),
              stream.view.getFloat32(dvBlock.body + rgbaValField.off + 12, stream.le),
            ];
          } else if (sName === "Metallic" && floatValField && dvBlock.len >= floatValField.off + 4) {
            mat.metallic = stream.view.getFloat32(dvBlock.body + floatValField.off, stream.le);
          } else if (sName === "Roughness" && floatValField && dvBlock.len >= floatValField.off + 4) {
            mat.roughness = stream.view.getFloat32(dvBlock.body + floatValField.off, stream.le);
          }
        }
        sp = readPtr(stream, sb.body + sockNext.off);
      }
    }

    np = readPtr(stream, nb.body + nodeNext.off);
  }

  return mat;
}

function decodeMeshBlock(stream: ParsedBlendStream, meBlock: BlendBlock): {
  meshName: string;
  geometry: BlendMeshGeometryData;
  materialOldPtrs: bigint[];
} | null {
  const meStruct = stream.sdna?.structByName.get("Mesh");
  if (!meStruct || !stream.sdna) return null;

  const meshName = readIdNameFromBlock(stream, meBlock) || "Mesh";
  const tvField = meStruct.fieldMap.get("totvert") || meStruct.fieldMap.get("verts_num");
  const teField = meStruct.fieldMap.get("totedge") || meStruct.fieldMap.get("edges_num");
  const tpField = meStruct.fieldMap.get("totpoly") || meStruct.fieldMap.get("faces_num");
  const tlField = meStruct.fieldMap.get("totloop") || meStruct.fieldMap.get("corners_num");

  const totvert = tvField ? stream.view.getInt32(meBlock.body + tvField.off, stream.le) : 0;
  const totedge = teField ? stream.view.getInt32(meBlock.body + teField.off, stream.le) : 0;
  const totpoly = tpField ? stream.view.getInt32(meBlock.body + tpField.off, stream.le) : 0;
  const totloop = tlField ? stream.view.getInt32(meBlock.body + tlField.off, stream.le) : 0;
  const totcolField = meStruct.fieldMap.get("totcol");
  const matField = meStruct.fieldMap.get("mat");

  const materialOldPtrs: bigint[] = [];
  if (totcolField && matField) {
    const totcol = stream.view.getInt16(meBlock.body + totcolField.off, stream.le);
    const matArrPtr = readPtr(stream, meBlock.body + matField.off);
    const matArrBlock = matArrPtr !== 0n ? stream.byOld.get(matArrPtr) : null;
    if (matArrBlock && totcol > 0) {
      const pBytes = stream.ptrSize / 8;
      for (let i = 0; i < totcol && (i + 1) * pBytes <= matArrBlock.len; i++) {
        materialOldPtrs.push(readPtr(stream, matArrBlock.body + i * pBytes));
      }
    }
  }

  if (totvert <= 0) return null;

  const vField = meStruct.fieldMap.get("vdata") || meStruct.fieldMap.get("vert_data");
  const eField = meStruct.fieldMap.get("edata") || meStruct.fieldMap.get("edge_data");
  const pField = meStruct.fieldMap.get("pdata") || meStruct.fieldMap.get("face_data");
  const lField = meStruct.fieldMap.get("ldata") || meStruct.fieldMap.get("corner_data");

  const vLayers = vField ? readCustomDataLayers(stream, meBlock.body + vField.off) : [];
  const eLayers = eField ? readCustomDataLayers(stream, meBlock.body + eField.off) : [];
  const pLayers = pField ? readCustomDataLayers(stream, meBlock.body + pField.off) : [];
  const lLayers = lField ? readCustomDataLayers(stream, meBlock.body + lField.off) : [];

  const asField = meStruct.fieldMap.get("attribute_storage");
  const attrLayers = asField ? readAttributeStorageLayers(stream, meBlock.body + asField.off) : [];
  const findAttr = (name: string) => attrLayers.find((a) => a.name === name)?.dataBlock ?? null;

  const verts = new Float32Array(totvert * 3);
  let gotVerts = false;

  const posBlock =
    vLayers.find((l) => l.name === "position")?.dataBlock ||
    findAttr("position");
  if (posBlock && posBlock.len >= totvert * 12) {
    for (let i = 0; i < totvert * 3; i++) {
      verts[i] = stream.view.getFloat32(posBlock.body + i * 4, stream.le);
    }
    gotVerts = true;
  } else {
    const mvertField = meStruct.fieldMap.get("mvert");
    const mvertPtr = mvertField ? readPtr(stream, meBlock.body + mvertField.off) : 0n;
    const mvertBlock = mvertPtr !== 0n ? stream.byOld.get(mvertPtr) : null;
    const mvertStruct = stream.sdna.structByName.get("MVert");
    const coField = mvertStruct?.fieldMap.get("co");
    if (mvertBlock && mvertStruct && coField) {
      const stride = mvertStruct.size > 0 ? mvertStruct.size : Math.floor(mvertBlock.len / totvert);
      for (let i = 0; i < totvert && (i + 1) * stride <= mvertBlock.len; i++) {
        const base = mvertBlock.body + i * stride + coField.off;
        verts[i * 3] = stream.view.getFloat32(base, stream.le);
        verts[i * 3 + 1] = stream.view.getFloat32(base + 4, stream.le);
        verts[i * 3 + 2] = stream.view.getFloat32(base + 8, stream.le);
      }
      gotVerts = true;
    }
  }

  if (!gotVerts) return null;

  let faceMatIndices: Int32Array | null = null;
  const matIdxBlock =
    pLayers.find((l) => l.name === "material_index")?.dataBlock ||
    findAttr("material_index");
  if (matIdxBlock && totpoly > 0 && matIdxBlock.len >= totpoly * 4) {
    faceMatIndices = new Int32Array(totpoly);
    for (let i = 0; i < totpoly; i++) {
      faceMatIndices[i] = stream.view.getInt32(matIdxBlock.body + i * 4, stream.le);
    }
  }

  let loopUvs: Float32Array | null = null;
  const uvLayer =
    lLayers.find((l) => l.type === 49 && l.dataBlock) ||
    lLayers.find((l) => l.type === 16 && l.dataBlock) ||
    lLayers.find((l) => /uv/i.test(l.name) && l.dataBlock);
  const uvBlock = uvLayer?.dataBlock || findAttr("UVMap");
  if (uvBlock && totloop > 0) {
    const uvStructName = stream.sdna.structs[uvBlock.sdna]?.name;
    const uvStruct = uvStructName ? stream.sdna.structByName.get(uvStructName) : null;
    if (uvBlock.len >= totloop * 8 && (!uvStruct || uvStructName === "vec2f" || uvStructName === "raw_data")) {
      loopUvs = new Float32Array(totloop * 2);
      for (let i = 0; i < totloop * 2; i++) {
        loopUvs[i] = stream.view.getFloat32(uvBlock.body + i * 4, stream.le);
      }
    } else if (uvStruct && uvStruct.fieldMap.has("uv")) {
      const uvField = uvStruct.fieldMap.get("uv")!;
      const stride = uvStruct.size || Math.floor(uvBlock.len / totloop);
      loopUvs = new Float32Array(totloop * 2);
      for (let i = 0; i < totloop && (i + 1) * stride <= uvBlock.len; i++) {
        const base = uvBlock.body + i * stride + uvField.off;
        loopUvs[i * 2] = stream.view.getFloat32(base, stream.le);
        loopUvs[i * 2 + 1] = stream.view.getFloat32(base + 4, stream.le);
      }
    }
  }

  const polyOffsetField =
    meStruct.fieldMap.get("poly_offset_indices") || meStruct.fieldMap.get("face_offset_indices");
  const polyOffsetPtr = polyOffsetField ? readPtr(stream, meBlock.body + polyOffsetField.off) : 0n;
  const polyOffsetBlock = polyOffsetPtr !== 0n ? stream.byOld.get(polyOffsetPtr) : null;

  const cornerVertBlock =
    lLayers.find((l) => l.name === ".corner_vert")?.dataBlock ||
    findAttr(".corner_vert");

  interface TriBucket {
    pos: number[];
    uv: number[];
  }
  const buckets = new Map<number, TriBucket>();
  const getBucket = (matIdx: number) => {
    let b = buckets.get(matIdx);
    if (!b) {
      b = { pos: [], uv: [] };
      buckets.set(matIdx, b);
    }
    return b;
  };
  let faceCount = 0;

  const pushTri = (matIdx: number, v0: number, v1: number, v2: number, l0: number, l1: number, l2: number) => {
    if (v0 < 0 || v1 < 0 || v2 < 0 || v0 >= totvert || v1 >= totvert || v2 >= totvert) return;
    const b = getBucket(matIdx);
    b.pos.push(
      verts[v0 * 3], verts[v0 * 3 + 1], verts[v0 * 3 + 2],
      verts[v1 * 3], verts[v1 * 3 + 1], verts[v1 * 3 + 2],
      verts[v2 * 3], verts[v2 * 3 + 1], verts[v2 * 3 + 2]
    );
    if (loopUvs && l0 >= 0 && l1 >= 0 && l2 >= 0 && l0 < totloop && l1 < totloop && l2 < totloop) {
      b.uv.push(
        loopUvs[l0 * 2], loopUvs[l0 * 2 + 1],
        loopUvs[l1 * 2], loopUvs[l1 * 2 + 1],
        loopUvs[l2 * 2], loopUvs[l2 * 2 + 1]
      );
    } else if (loopUvs) {
      b.uv.push(0, 0, 0, 0, 0, 0);
    }
  };

  if (polyOffsetBlock && cornerVertBlock && totpoly > 0 && totloop > 0 && polyOffsetBlock.len >= (totpoly + 1) * 4 && cornerVertBlock.len >= totloop * 4) {
    for (let f = 0; f < totpoly; f++) {
      const start = stream.view.getInt32(polyOffsetBlock.body + f * 4, stream.le);
      const end = stream.view.getInt32(polyOffsetBlock.body + (f + 1) * 4, stream.le);
      const n = end - start;
      if (n < 3 || start < 0 || end > totloop) continue;
      const faceVerts: number[] = new Array(n);
      for (let k = 0; k < n; k++) {
        faceVerts[k] = stream.view.getInt32(cornerVertBlock.body + (start + k) * 4, stream.le);
      }
      const matIdx = faceMatIndices ? Math.max(0, faceMatIndices[f]) : 0;
      const tris = triangulatePolygon(verts, totvert, faceVerts);
      for (const [a, b, c] of tris) {
        pushTri(matIdx, faceVerts[a], faceVerts[b], faceVerts[c], start + a, start + b, start + c);
      }
      faceCount++;
    }
  } else {
    const mpolyField = meStruct.fieldMap.get("mpoly");
    const mloopField = meStruct.fieldMap.get("mloop");
    const mpolyPtr = mpolyField ? readPtr(stream, meBlock.body + mpolyField.off) : 0n;
    const mloopPtr = mloopField ? readPtr(stream, meBlock.body + mloopField.off) : 0n;
    const mpolyBlock = mpolyPtr !== 0n ? stream.byOld.get(mpolyPtr) : null;
    const mloopBlock = mloopPtr !== 0n ? stream.byOld.get(mloopPtr) : null;
    const mpolyStruct = stream.sdna.structByName.get("MPoly");
    const mloopStruct = stream.sdna.structByName.get("MLoop");

    if (mpolyBlock && mloopBlock && mpolyStruct && mloopStruct && totpoly > 0 && totloop > 0) {
      const lsField = mpolyStruct.fieldMap.get("loopstart");
      const tlCntField = mpolyStruct.fieldMap.get("totloop");
      const matNrField = mpolyStruct.fieldMap.get("mat_nr");
      const lvField = mloopStruct.fieldMap.get("v");
      const pStride = mpolyStruct.size || Math.floor(mpolyBlock.len / totpoly);
      const lStride = mloopStruct.size || Math.floor(mloopBlock.len / totloop);

      if (lsField && tlCntField && lvField) {
        for (let f = 0; f < totpoly && (f + 1) * pStride <= mpolyBlock.len; f++) {
          const po = mpolyBlock.body + f * pStride;
          const start = stream.view.getInt32(po + lsField.off, stream.le);
          const n = stream.view.getInt32(po + tlCntField.off, stream.le);
          if (n < 3 || start < 0 || start + n > totloop) continue;
          const matIdx = matNrField
            ? Math.max(0, stream.view.getInt16(po + matNrField.off, stream.le))
            : 0;
          const faceVerts: number[] = new Array(n);
          for (let k = 0; k < n; k++) {
            const lo = mloopBlock.body + (start + k) * lStride;
            faceVerts[k] = stream.view.getInt32(lo + lvField.off, stream.le);
          }
          const tris = triangulatePolygon(verts, totvert, faceVerts);
          for (const [a, b, c] of tris) {
            pushTri(matIdx, faceVerts[a], faceVerts[b], faceVerts[c], start + a, start + b, start + c);
          }
          faceCount++;
        }
      }
    } else {
      const totfaceField = meStruct.fieldMap.get("totface");
      const mfaceField = meStruct.fieldMap.get("mface");
      const totface = totfaceField ? stream.view.getInt32(meBlock.body + totfaceField.off, stream.le) : 0;
      const mfacePtr = mfaceField ? readPtr(stream, meBlock.body + mfaceField.off) : 0n;
      const mfaceBlock = mfacePtr !== 0n ? stream.byOld.get(mfacePtr) : null;
      const mfaceStruct = stream.sdna.structByName.get("MFace");
      if (mfaceBlock && mfaceStruct && totface > 0) {
        const stride = mfaceStruct.size || Math.floor(mfaceBlock.len / totface);
        const f1 = mfaceStruct.fieldMap.get("v1");
        const f2 = mfaceStruct.fieldMap.get("v2");
        const f3 = mfaceStruct.fieldMap.get("v3");
        const f4 = mfaceStruct.fieldMap.get("v4");
        const fm = mfaceStruct.fieldMap.get("mat_nr");
        if (f1 && f2 && f3 && f4) {
          for (let f = 0; f < totface && (f + 1) * stride <= mfaceBlock.len; f++) {
            const fo = mfaceBlock.body + f * stride;
            const v1 = stream.view.getUint32(fo + f1.off, stream.le);
            const v2 = stream.view.getUint32(fo + f2.off, stream.le);
            const v3 = stream.view.getUint32(fo + f3.off, stream.le);
            const v4 = stream.view.getUint32(fo + f4.off, stream.le);
            const matIdx = fm ? Math.max(0, stream.view.getInt8(fo + fm.off)) : 0;
            pushTri(matIdx, v1, v2, v3, -1, -1, -1);
            if (v4 !== 0) pushTri(matIdx, v1, v3, v4, -1, -1, -1);
            faceCount++;
          }
        }
      }
    }
  }

  const groups: Array<{ start: number; count: number; materialIndex: number }> = [];
  let totalPosFloats = 0;
  let totalUvFloats = 0;
  const sortedMatKeys = [...buckets.keys()].sort((a, b) => a - b);
  for (const mk of sortedMatKeys) {
    const b = buckets.get(mk)!;
    totalPosFloats += b.pos.length;
    totalUvFloats += b.uv.length;
  }

  const positions = new Float32Array(totalPosFloats);
  const uvs = loopUvs && totalUvFloats === (totalPosFloats / 3) * 2 ? new Float32Array(totalUvFloats) : undefined;
  let cursor = 0;
  let uvCursor = 0;
  for (const mk of sortedMatKeys) {
    const b = buckets.get(mk)!;
    const vertStart = cursor / 3;
    const vertCount = b.pos.length / 3;
    positions.set(b.pos, cursor);
    cursor += b.pos.length;
    if (uvs) {
      uvs.set(b.uv, uvCursor);
      uvCursor += b.uv.length;
    }
    if (vertCount > 0) {
      groups.push({ start: vertStart, count: vertCount, materialIndex: mk });
    }
  }

  let edgePositions: Float32Array | undefined;
  if (positions.length === 0 && totedge > 0) {
    const edgeVertsBlock =
      eLayers.find((l) => l.name === ".edge_verts")?.dataBlock ||
      findAttr(".edge_verts");
    if (edgeVertsBlock && edgeVertsBlock.len >= totedge * 8) {
      edgePositions = new Float32Array(totedge * 6);
      for (let i = 0; i < totedge; i++) {
        const v1 = stream.view.getInt32(edgeVertsBlock.body + i * 8, stream.le);
        const v2 = stream.view.getInt32(edgeVertsBlock.body + i * 8 + 4, stream.le);
        if (v1 >= 0 && v1 < totvert && v2 >= 0 && v2 < totvert) {
          edgePositions[i * 6] = verts[v1 * 3];
          edgePositions[i * 6 + 1] = verts[v1 * 3 + 1];
          edgePositions[i * 6 + 2] = verts[v1 * 3 + 2];
          edgePositions[i * 6 + 3] = verts[v2 * 3];
          edgePositions[i * 6 + 4] = verts[v2 * 3 + 1];
          edgePositions[i * 6 + 5] = verts[v2 * 3 + 2];
        }
      }
    } else {
      const medgeField = meStruct.fieldMap.get("medge");
      const medgePtr = medgeField ? readPtr(stream, meBlock.body + medgeField.off) : 0n;
      const medgeBlock = medgePtr !== 0n ? stream.byOld.get(medgePtr) : null;
      const medgeStruct = stream.sdna.structByName.get("MEdge");
      const v1f = medgeStruct?.fieldMap.get("v1");
      const v2f = medgeStruct?.fieldMap.get("v2");
      if (medgeBlock && medgeStruct && v1f && v2f) {
        const stride = medgeStruct.size || Math.floor(medgeBlock.len / totedge);
        edgePositions = new Float32Array(totedge * 6);
        for (let i = 0; i < totedge && (i + 1) * stride <= medgeBlock.len; i++) {
          const eo = medgeBlock.body + i * stride;
          const v1 = stream.view.getUint32(eo + v1f.off, stream.le);
          const v2 = stream.view.getUint32(eo + v2f.off, stream.le);
          if (v1 < totvert && v2 < totvert) {
            edgePositions[i * 6] = verts[v1 * 3];
            edgePositions[i * 6 + 1] = verts[v1 * 3 + 1];
            edgePositions[i * 6 + 2] = verts[v1 * 3 + 2];
            edgePositions[i * 6 + 3] = verts[v2 * 3];
            edgePositions[i * 6 + 4] = verts[v2 * 3 + 1];
            edgePositions[i * 6 + 5] = verts[v2 * 3 + 2];
          }
        }
      }
    }
  }

  return {
    meshName,
    materialOldPtrs,
    geometry: {
      positions,
      uvs,
      edgePositions,
      vertexCount: totvert,
      faceCount,
      triangleCount: positions.length / 9,
      groups,
    },
  };
}

/**
 * Full binary Blender `.blend` scene & mesh decoder using the embedded SDNA reflection table.
 * Decodes real vertices, faces (triangles/quads/n-gons via ear-clipping), UVs, edges,
 * object transforms, parent hierarchy, Principled BSDF materials, and packed textures.
 * Supports Blender 2.4x–5.x (uncompressed, zstd including seekable multi-frame, and gzip).
 */
export async function parseBlendScene(rawBytes: Uint8Array): Promise<BlendScene> {
  const unpacked = await unpackBlendBytesAsync(rawBytes);
  const stream = parseBlendStream(unpacked.bytes, unpacked.compression);
  if (!stream) {
    throw new Error("Invalid .blend file header (expected BLENDER signature).");
  }
  const header = extractHeaderInfo(stream);
  if (!stream.sdna) {
    throw new Error("Missing SDNA (DNA1) structure table in .blend file.");
  }

  const materials: BlendMaterial[] = [];
  const matIndexByOldPtr = new Map<bigint, number>();
  for (const maBlock of stream.blocks) {
    if (maBlock.code !== "MA") continue;
    const matIdx = materials.length;
    materials.push(parseMaterialBlock(stream, maBlock));
    if (maBlock.old !== 0n) matIndexByOldPtr.set(maBlock.old, matIdx);
  }

  const decodedMeshes = new Map<
    bigint,
    { meshName: string; geometry: BlendMeshGeometryData; materialIndices: number[] }
  >();
  for (const meBlock of stream.blocks) {
    if (meBlock.code !== "ME") continue;
    const decoded = decodeMeshBlock(stream, meBlock);
    if (!decoded) continue;
    const materialIndices = decoded.materialOldPtrs.map((p) => matIndexByOldPtr.get(p) ?? -1);
    decodedMeshes.set(meBlock.old, {
      meshName: decoded.meshName,
      geometry: decoded.geometry,
      materialIndices,
    });
  }

  const obStruct = stream.sdna.structByName.get("Object");
  const obTypeField = obStruct?.fieldMap.get("type");
  const obDataField = obStruct?.fieldMap.get("data");
  const obParentField = obStruct?.fieldMap.get("parent");
  const obLocField = obStruct?.fieldMap.get("loc");
  const obDlocField = obStruct?.fieldMap.get("dloc");
  const obRotField = obStruct?.fieldMap.get("rot");
  const obDrotField = obStruct?.fieldMap.get("drot");
  const obQuatField = obStruct?.fieldMap.get("quat");
  const obRotModeField = obStruct?.fieldMap.get("rotmode");
  const obScaleField = obStruct?.fieldMap.get("scale") || obStruct?.fieldMap.get("size");
  const obDscaleField = obStruct?.fieldMap.get("dscale") || obStruct?.fieldMap.get("dsize");
  const obMatField = obStruct?.fieldMap.get("mat");
  const obTotcolField = obStruct?.fieldMap.get("totcol");
  const obRestrictField = obStruct?.fieldMap.get("restrictflag");

  const obNameByOld = new Map<bigint, string>();
  for (const b of stream.blocks) {
    if (b.code === "OB" && b.old !== 0n) {
      obNameByOld.set(b.old, readIdNameFromBlock(stream, b) || `Object_${b.old.toString(16)}`);
    }
  }

  const readVec3 = (off: number | undefined, body: number, fallback: [number, number, number]): [number, number, number] => {
    if (off === undefined || body + off + 12 > stream.bytes.length) return fallback;
    return [
      stream.view.getFloat32(body + off, stream.le),
      stream.view.getFloat32(body + off + 4, stream.le),
      stream.view.getFloat32(body + off + 8, stream.le),
    ];
  };

  const objects: BlendMeshObject[] = [];
  let totalVertices = 0;
  let totalFaces = 0;
  let totalTriangles = 0;
  const usedMeshPtrs = new Set<bigint>();

  for (const ob of stream.blocks) {
    if (ob.code !== "OB" || !obDataField) continue;
    const type = obTypeField ? stream.view.getInt16(ob.body + obTypeField.off, stream.le) : 1;
    if (type !== 1) continue;

    const dataPtr = readPtr(stream, ob.body + obDataField.off);
    const mesh = decodedMeshes.get(dataPtr);
    if (!mesh) continue;
    if (mesh.geometry.positions.length === 0 && !mesh.geometry.edgePositions?.length) continue;

    usedMeshPtrs.add(dataPtr);
    const name = readIdNameFromBlock(stream, ob) || mesh.meshName;
    const loc = readVec3(obLocField?.off, ob.body, [0, 0, 0]);
    const dloc = readVec3(obDlocField?.off, ob.body, [0, 0, 0]);
    const rot = readVec3(obRotField?.off, ob.body, [0, 0, 0]);
    const drot = readVec3(obDrotField?.off, ob.body, [0, 0, 0]);
    const scale = readVec3(obScaleField?.off, ob.body, [1, 1, 1]);
    const dscale = readVec3(obDscaleField?.off, ob.body, [1, 1, 1]);
    const quat: [number, number, number, number] =
      obQuatField && ob.body + obQuatField.off + 16 <= stream.bytes.length
        ? [
            stream.view.getFloat32(ob.body + obQuatField.off, stream.le),
            stream.view.getFloat32(ob.body + obQuatField.off + 4, stream.le),
            stream.view.getFloat32(ob.body + obQuatField.off + 8, stream.le),
            stream.view.getFloat32(ob.body + obQuatField.off + 12, stream.le),
          ]
        : [1, 0, 0, 0];
    const rotationMode = obRotModeField ? stream.view.getInt16(ob.body + obRotModeField.off, stream.le) : 1;
    const parentPtr = obParentField ? readPtr(stream, ob.body + obParentField.off) : 0n;
    const parentName = parentPtr !== 0n ? obNameByOld.get(parentPtr) ?? null : null;
    const restrictFlag = obRestrictField ? stream.view.getInt16(ob.body + obRestrictField.off, stream.le) : 0;

    const objMatIndices = [...mesh.materialIndices];
    if (obMatField && obTotcolField) {
      const totcol = stream.view.getInt16(ob.body + obTotcolField.off, stream.le);
      const matArrPtr = readPtr(stream, ob.body + obMatField.off);
      const matArrBlock = matArrPtr !== 0n ? stream.byOld.get(matArrPtr) : null;
      const pBytes = stream.ptrSize / 8;
      if (matArrBlock && totcol > 0) {
        for (let i = 0; i < totcol && (i + 1) * pBytes <= matArrBlock.len; i++) {
          const mp = readPtr(stream, matArrBlock.body + i * pBytes);
          const mi = matIndexByOldPtr.get(mp);
          if (mi !== undefined) objMatIndices[i] = mi;
        }
      }
    }

    objects.push({
      name,
      meshName: mesh.meshName,
      type,
      location: [loc[0] + dloc[0], loc[1] + dloc[1], loc[2] + dloc[2]],
      rotationEuler: [rot[0] + drot[0], rot[1] + drot[1], rot[2] + drot[2]],
      rotationQuat: quat,
      rotationMode,
      scale: [
        scale[0] * (dscale[0] || 1),
        scale[1] * (dscale[1] || 1),
        scale[2] * (dscale[2] || 1),
      ],
      parentName,
      hidden: Boolean(restrictFlag & 1),
      materials: objMatIndices,
      geometry: mesh.geometry,
    });

    totalVertices += mesh.geometry.vertexCount;
    totalFaces += mesh.geometry.faceCount;
    totalTriangles += mesh.geometry.triangleCount;
  }

  if (objects.length === 0 && decodedMeshes.size > 0) {
    for (const [ptr, mesh] of decodedMeshes.entries()) {
      if (usedMeshPtrs.has(ptr)) continue;
      if (mesh.geometry.positions.length === 0 && !mesh.geometry.edgePositions?.length) continue;
      objects.push({
        name: mesh.meshName,
        meshName: mesh.meshName,
        type: 1,
        location: [0, 0, 0],
        rotationEuler: [0, 0, 0],
        rotationQuat: [1, 0, 0, 0],
        rotationMode: 1,
        scale: [1, 1, 1],
        parentName: null,
        hidden: false,
        materials: mesh.materialIndices,
        geometry: mesh.geometry,
      });
      totalVertices += mesh.geometry.vertexCount;
      totalFaces += mesh.geometry.faceCount;
      totalTriangles += mesh.geometry.triangleCount;
    }
  }

  return {
    header: {
      ...header,
      totalVertices,
      totalFaces,
      totalEdges: header.totalEdges ?? 0,
    },
    materials,
    objects,
    totalVertices,
    totalFaces,
    totalTriangles,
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
