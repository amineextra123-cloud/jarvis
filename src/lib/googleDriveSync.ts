import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from "firebase/auth";
import firebaseConfig from "../../firebase-applet-config.json";

const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";

let cachedApp: FirebaseApp | null = null;
// Access token is cached strictly in memory (never localStorage/sessionStorage).
let memoryAccessToken: string | null = null;
let memoryUser: { email: string | null; displayName: string | null; photoURL: string | null } | null =
  null;

function getFirebaseApp(): FirebaseApp {
  if (cachedApp) return cachedApp;
  const existing = getApps();
  cachedApp = existing.length > 0 ? existing[0] : initializeApp(firebaseConfig);
  return cachedApp;
}

export interface DriveAuthState {
  signedIn: boolean;
  hasToken: boolean;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}

export interface DriveFileEntry {
  id: string;
  name: string;
  modifiedTime?: string;
  size?: string;
}

export interface DriveAboutInfo {
  user?: { displayName?: string; emailAddress?: string };
  storageQuota?: { usage?: string; limit?: string };
}

export function getDriveAuthState(): DriveAuthState {
  const app = getFirebaseApp();
  const auth = getAuth(app);
  const current: User | null = auth.currentUser;
  return {
    signedIn: Boolean(current || memoryUser),
    hasToken: Boolean(memoryAccessToken),
    email: current?.email ?? memoryUser?.email ?? null,
    displayName: current?.displayName ?? memoryUser?.displayName ?? null,
    photoURL: current?.photoURL ?? memoryUser?.photoURL ?? null,
  };
}

export async function signInWithGoogleDrive(): Promise<DriveAuthState> {
  const app = getFirebaseApp();
  const auth = getAuth(app);
  const provider = new GoogleAuthProvider();
  provider.addScope(DRIVE_FILE_SCOPE);
  provider.setCustomParameters({ prompt: "consent" });

  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  memoryAccessToken = credential?.accessToken ?? null;
  memoryUser = {
    email: result.user.email,
    displayName: result.user.displayName,
    photoURL: result.user.photoURL,
  };

  if (!memoryAccessToken) {
    throw new Error("Google Drive permission token was not returned by sign-in.");
  }
  return getDriveAuthState();
}

export async function signOutGoogleDrive(): Promise<void> {
  memoryAccessToken = null;
  memoryUser = null;
  const app = getFirebaseApp();
  const auth = getAuth(app);
  await signOut(auth);
}

function requireToken(): string {
  if (!memoryAccessToken) {
    throw new Error("Please sign in with Google to authorize Drive access first.");
  }
  return memoryAccessToken;
}

async function driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const token = requireToken();
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  const resp = await fetch(url, { ...init, headers });
  if (!resp.ok) {
    const errBody = await resp.text();
    throw new Error(`Google Drive API error (${resp.status}): ${errBody.slice(0, 240)}`);
  }
  return resp;
}

export async function fetchDriveAbout(): Promise<DriveAboutInfo> {
  const resp = await driveFetch(
    "https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress),storageQuota(usage,limit)"
  );
  return (await resp.json()) as DriveAboutInfo;
}

async function ensureSyncFolder(folderName: string): Promise<string> {
  const safeName = folderName.replace(/'/g, "\\'") || "JARVIS_Conversations";
  const q = encodeURIComponent(
    `name = '${safeName}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const searchResp = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`
  );
  const searchJson = (await searchResp.json()) as { files?: Array<{ id: string; name: string }> };
  if (searchJson.files && searchJson.files.length > 0) {
    return searchJson.files[0].id;
  }

  const createResp = await driveFetch("https://www.googleapis.com/drive/v3/files", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: folderName || "JARVIS_Conversations",
      mimeType: "application/vnd.google-apps.folder",
    }),
  });
  const created = (await createResp.json()) as { id: string };
  return created.id;
}

export async function listDriveSyncFiles(folderName: string): Promise<DriveFileEntry[]> {
  const folderId = await ensureSyncFolder(folderName);
  const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
  const resp = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=modifiedTime desc&fields=files(id,name,modifiedTime,size)`
  );
  const data = (await resp.json()) as { files?: DriveFileEntry[] };
  return data.files || [];
}

export async function uploadConversationsToDrive(
  folderName: string,
  syncPayload: Record<string, unknown>,
  existingFileId?: string
): Promise<DriveFileEntry> {
  const folderId = await ensureSyncFolder(folderName);
  const fileName = "jarvis-conversations-sync.json";
  const boundary = `jarvis_sync_${Date.now()}`;

  const metadata = existingFileId
    ? { name: fileName }
    : { name: fileName, parents: [folderId] };

  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(syncPayload, null, 2)}\r\n` +
    `--${boundary}--`;

  const url = existingFileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=multipart&fields=id,name,modifiedTime,size`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size`;

  const resp = await driveFetch(url, {
    method: existingFileId ? "PATCH" : "POST",
    headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
    body: multipartBody,
  });
  return (await resp.json()) as DriveFileEntry;
}

export async function downloadConversationsFromDrive(fileId: string): Promise<Record<string, unknown>> {
  const resp = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`
  );
  return (await resp.json()) as Record<string, unknown>;
}

export async function deleteDriveSyncFile(fileId: string): Promise<void> {
  await driveFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
    method: "DELETE",
  });
}
