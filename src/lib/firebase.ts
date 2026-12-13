import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore, doc, getDocFromServer } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

// Explicitly use the provisioned Enterprise Firestore database ID
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({
  prompt: 'select_account',
});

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
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let connectionTested = false;

export async function testConnection(): Promise<boolean> {
  if (connectionTested) return true;
  connectionTested = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return false;
    }
    // Permission error or missing test doc still confirms server reachability
    return true;
  }
}

testConnection();

// Blueprint & Security Rule Synchronicity Constants
export const BLUEPRINT_LIMITS = {
  ID_MAX: 128,
  ID_REGEX: /^[a-zA-Z0-9_-]+$/,
  EMAIL_MAX: 320,
  DISPLAY_NAME_MAX: 150,
  COMPANIES_MAX: 50,
  COMPANY_NAME_MAX: 120,
  YEARS_MAX: 50,
  YEAR_MIN: 2000,
  YEAR_MAX: 2100,
  CATEGORIES_MAX: 200,
  CATEGORY_NAME_MAX: 100,
  STOCK_CATEGORY_MAX: 120,
  PRODUCT_NAME_MAX: 250,
  UNIT_MAX: 40,
  DATE_MAX: 32,
  INVOICE_NO_MAX: 120,
  FILE_NAME_MAX: 250,
  FILE_TYPE_MAX: 80,
  UPLOAD_DATE_MAX: 40,
  INVOICE_ITEMS_MAX: 200,
} as const;

export function sanitizeFirestoreId(rawId: string, fallbackPrefix = 'doc'): string {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, BLUEPRINT_LIMITS.ID_MAX);
  if (cleaned.length >= 1 && BLUEPRINT_LIMITS.ID_REGEX.test(cleaned)) {
    return cleaned;
  }
  return `${fallbackPrefix}_${Date.now()}`;
}

export function clampString(val: unknown, maxLen: number, fallback = ''): string {
  const str = typeof val === 'string' ? val.trim() : String(val ?? '').trim();
  const res = str.length > 0 ? str : fallback;
  return res.slice(0, maxLen);
}

export function clampNonEmptyString(val: unknown, maxLen: number, fallback: string): string {
  const str = typeof val === 'string' ? val.trim() : String(val ?? '').trim();
  const res = str.length > 0 ? str : fallback;
  return res.slice(0, maxLen);
}

export function finiteNumber(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function clampYear(val: unknown, fallback = 2026): number {
  const n = Math.round(finiteNumber(val, fallback));
  return Math.min(BLUEPRINT_LIMITS.YEAR_MAX, Math.max(BLUEPRINT_LIMITS.YEAR_MIN, n));
}

export function clampKdv(val: unknown, fallback = 20): number {
  const n = finiteNumber(val, fallback);
  return Math.min(100, Math.max(0, n));
}
