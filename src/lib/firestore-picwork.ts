import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { auth, firestoreDb, handleFirestoreError, OperationType } from './firebase';

export interface FirestorePicWorkProjectInput {
  projectId: number;
  title: string;
  studioSection: string;
  tool: string;
  settingsJson: Record<string, unknown>;
  outputMimeType: string;
  width: number;
  height: number;
  isPrivate: boolean;
}

export interface FirestorePicWorkProjectRecord {
  docId: string;
  ownerUid: string;
  title: string;
  studioSection: string;
  tool: string;
  settingsJson: Record<string, unknown>;
  outputMimeType: string;
  width: number;
  height: number;
  isPrivate: boolean;
}

export async function syncPicWorkProjectToFirestore(
  input: FirestorePicWorkProjectInput
): Promise<string | null> {
  const uid = auth.currentUser?.uid;
  if (!uid) return null;

  const docId = `${uid}_pw_${input.projectId}`;
  const path = `picwork_projects/${docId}`;
  try {
    await setDoc(doc(firestoreDb, 'picwork_projects', docId), {
      ownerUid: uid,
      title: input.title.trim().slice(0, 120),
      studioSection: input.studioSection.slice(0, 60),
      tool: input.tool.slice(0, 60),
      settingsJson: JSON.stringify(input.settingsJson || {}).slice(0, 4000),
      outputMimeType: input.outputMimeType.slice(0, 60),
      width: Math.max(0, Math.round(input.width || 0)),
      height: Math.max(0, Math.round(input.height || 0)),
      isPrivate: Boolean(input.isPrivate),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return docId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
    return null;
  }
}

export async function listFirestorePicWorkProjects(): Promise<FirestorePicWorkProjectRecord[]> {
  const uid = auth.currentUser?.uid;
  if (!uid) return [];
  const path = 'picwork_projects';
  try {
    const q = query(collection(firestoreDb, path), where('ownerUid', '==', uid));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      let parsedSettings: Record<string, unknown> = {};
      try {
        if (typeof data.settingsJson === 'string') parsedSettings = JSON.parse(data.settingsJson);
      } catch {
        parsedSettings = {};
      }
      return {
        docId: d.id,
        ownerUid: String(data.ownerUid || uid),
        title: String(data.title || ''),
        studioSection: String(data.studioSection || 'ai_photo_studio'),
        tool: String(data.tool || 'enhance'),
        settingsJson: parsedSettings,
        outputMimeType: String(data.outputMimeType || 'image/png'),
        width: Number(data.width || 0),
        height: Number(data.height || 0),
        isPrivate: Boolean(data.isPrivate ?? true),
      };
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
    return [];
  }
}

export async function deleteFirestorePicWorkProject(projectId: number): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const docId = `${uid}_pw_${projectId}`;
  const path = `picwork_projects/${docId}`;
  try {
    await deleteDoc(doc(firestoreDb, 'picwork_projects', docId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
