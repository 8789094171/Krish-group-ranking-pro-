import type { NextFunction, Request, Response } from 'express';
import { getApps } from 'firebase-admin/app';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { getOrCreateProfile } from '../db/users.ts';
import { adminAuth } from '../lib/firebase-admin.ts';

export async function checkFirebaseAdminHealth(): Promise<{ initialized: boolean }> {
  return { initialized: getApps().length > 0 && Boolean(adminAuth) };
}

export interface ProfileRecord {
  id: number;
  uid: string;
  email: string;
  displayName: string;
  photoUrl: string | null;
  telegramHandle: string | null;
  telegramUserId?: string | null;
  role: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  profile?: ProfileRecord;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication token is missing.' });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.user = decoded;

    const profile = await getOrCreateProfile({
      uid: decoded.uid,
      email: decoded.email || `${decoded.uid}@users.local`,
      displayName: typeof decoded.name === 'string' ? decoded.name : undefined,
      photoUrl: typeof decoded.picture === 'string' ? decoded.picture : null,
    });

    req.profile = profile;
    next();
  } catch (error) {
    console.error('Token verification failed:', error);
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
};

export const optionalAuth = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    next();
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    next();
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.user = decoded;
    req.profile = await getOrCreateProfile({
      uid: decoded.uid,
      email: decoded.email || `${decoded.uid}@users.local`,
      displayName: typeof decoded.name === 'string' ? decoded.name : undefined,
      photoUrl: typeof decoded.picture === 'string' ? decoded.picture : null,
    });
  } catch {
    // Ignore invalid optional tokens so public reads still work cleanly
  }
  next();
};

export const requireAdmin = (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  if (!req.profile) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  if (req.profile.role !== 'admin') {
    res.status(403).json({ error: 'Administrator privileges are required for this action.' });
    return;
  }

  next();
};
