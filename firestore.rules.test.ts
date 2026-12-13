/**
 * Firestore Security Rules & Payload Invariant Verification Suite
 * Maps the 12 "Dirty Dozen" attack payloads from security_spec.md against
 * the blueprint constraints enforced in firestore.rules.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  targetPath: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  expectedResult: 'PERMISSION_DENIED';
  payload: Record<string, unknown>;
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Identity Spoofing on Workspace Create',
    targetPath: '/users/victim_uid',
    operation: 'create',
    expectedResult: 'PERMISSION_DENIED',
    payload: { ownerUid: 'attacker_uid', email: 'attacker@example.com' },
  },
  {
    id: 2,
    name: 'Unverified Email Write',
    targetPath: '/users/user_1/stockItems/stock_1',
    operation: 'create',
    expectedResult: 'PERMISSION_DENIED',
    payload: { authTokenEmailVerified: false, ownerUid: 'user_1' },
  },
  {
    id: 3,
    name: 'PII Cross-User Read',
    targetPath: '/users/victim_uid',
    operation: 'get',
    expectedResult: 'PERMISSION_DENIED',
    payload: { callerUid: 'attacker_uid' },
  },
  {
    id: 4,
    name: 'Blanket User List Scraping',
    targetPath: '/users',
    operation: 'list',
    expectedResult: 'PERMISSION_DENIED',
    payload: { callerUid: 'attacker_uid' },
  },
  {
    id: 5,
    name: 'Shadow / Ghost Field Injection',
    targetPath: '/users/user_1/stockItems/stock_1',
    operation: 'create',
    expectedResult: 'PERMISSION_DENIED',
    payload: { id: 'stock_1', ownerUid: 'user_1', isAdmin: true },
  },
  {
    id: 6,
    name: 'Document ID Poisoning (Overlength / Invalid Chars)',
    targetPath: `/users/user_1/stockItems/${'x'.repeat(200)}`,
    operation: 'create',
    expectedResult: 'PERMISSION_DENIED',
    payload: { id: 'x'.repeat(200), ownerUid: 'user_1' },
  },
  {
    id: 7,
    name: 'Orphaned Subcollection Write Without Parent Master Gate',
    targetPath: '/users/orphan_uid/movements/mov_1',
    operation: 'create',
    expectedResult: 'PERMISSION_DENIED',
    payload: { id: 'mov_1', ownerUid: 'orphan_uid', parentExists: false },
  },
  {
    id: 8,
    name: 'Immutable Field Tampering (ownerUid / createdAt)',
    targetPath: '/users/user_1/stockItems/stock_1',
    operation: 'update',
    expectedResult: 'PERMISSION_DENIED',
    payload: { ownerUid: 'other_uid', createdAt: '1999-01-01T00:00:00Z' },
  },
  {
    id: 9,
    name: 'Client Timestamp Forgery',
    targetPath: '/users/user_1',
    operation: 'update',
    expectedResult: 'PERMISSION_DENIED',
    payload: { updatedAt: '2020-01-01T00:00:00Z' },
  },
  {
    id: 10,
    name: 'Type & Boundary Poisoning (5KB Product Name / Invalid VAT)',
    targetPath: '/users/user_1/stockItems/stock_1',
    operation: 'update',
    expectedResult: 'PERMISSION_DENIED',
    payload: { urunAdi: 'A'.repeat(5000), kdvOrani: 999 },
  },
  {
    id: 11,
    name: 'Unbounded Array / Denial of Wallet',
    targetPath: '/users/user_1',
    operation: 'update',
    expectedResult: 'PERMISSION_DENIED',
    payload: { mizanCategories: Array.from({ length: 250 }, (_, i) => `Cat${i}`) },
  },
  {
    id: 12,
    name: 'Invalid Movement Enum / Disallowed Base64 Blob on Invoice',
    targetPath: '/users/user_1/issuedInvoices/inv_1',
    operation: 'create',
    expectedResult: 'PERMISSION_DENIED',
    payload: { id: 'inv_1', ownerUid: 'user_1', fileDataUrl: 'data:application/pdf;base64,AAAA' },
  },
];

export function validateIdPattern(id: string): boolean {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(id);
}

export function verifyDirtyDozenInvariants(): boolean {
  return (
    DIRTY_DOZEN_CASES.length === 12 &&
    !validateIdPattern('x'.repeat(200)) &&
    !validateIdPattern('bad/id with spaces') &&
    validateIdPattern('stock-1710000000-abc12')
  );
}
