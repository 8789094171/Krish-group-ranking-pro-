import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore, enableNetwork } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const firestoreDb = (() => {
  try {
    const db = firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
      ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
      : getFirestore(app);
    enableNetwork(db).catch(() => {});
    return db;
  } catch (e) {
    console.warn('Failed to initialize named Firestore db, falling back to default:', e);
    const db = getFirestore(app);
    enableNetwork(db).catch(() => {});
    return db;
  }
})();
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let connectionTested = false;

export async function testFirestoreConnection(): Promise<{
  connected: boolean;
  offline: boolean;
  error?: string;
}> {
  try {
    await getDocFromServer(doc(firestoreDb, 'test', 'connection'));
    connectionTested = true;
    return { connected: true, offline: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = (error as { code?: string }).code;
    if (code === 'not-found' || message.toLowerCase().includes('not found')) {
      connectionTested = true;
      return { connected: true, offline: false };
    }
    const offline = message.toLowerCase().includes('the client is offline') || code === 'unavailable';
    if (offline) {
      console.error('Please check your Firebase configuration (Firestore client offline).');
    }
    return { connected: false, offline, error: message };
  }
}

if (typeof window !== 'undefined' && !connectionTested) {
  testFirestoreConnection().catch(() => {
    // Non-blocking startup probe
  });
}
