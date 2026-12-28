import { User, signInWithPopup, signOut } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  where,
  writeBatch,
  DocumentData,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  OperationType,
  handleFirestoreError,
  BLUEPRINT_LIMITS,
  sanitizeFirestoreId,
  clampString,
  clampNonEmptyString,
  finiteNumber,
  clampYear,
  clampKdv,
} from './firebase';
import {
  ProcessedInvoice,
  MizanStockItem,
  MizanMovement,
  INITIAL_MIZAN_CATEGORIES,
} from '../types';
import { sanitizeStockItem } from './mizanCalculations';

export interface CloudWorkspacePayload {
  companies: string[];
  activeCompany: string;
  years: number[];
  activeYear: number;
  mizanCategories: string[];
  mizanStockItems: MizanStockItem[];
  mizanMovements: MizanMovement[];
  invoices: ProcessedInvoice[];
}

export interface CloudSnapshotMeta {
  existsWorkspace: boolean;
  workspaceHash: string;
  stockHashes: Map<string, string>;
  movementHashes: Map<string, string>;
  invoiceHashes: Map<string, string>;
}

export interface CloudFetchResult {
  hasCloudData: boolean;
  data: CloudWorkspacePayload | null;
  meta: CloudSnapshotMeta;
  latestUpdatedAtMs: number;
}

export function createEmptyCloudMeta(): CloudSnapshotMeta {
  return {
    existsWorkspace: false,
    workspaceHash: '',
    stockHashes: new Map(),
    movementHashes: new Map(),
    invoiceHashes: new Map(),
  };
}

function getDocTimestampMs(data: DocumentData | undefined): number {
  if (!data) return 0;
  const ts = data.updatedAt ?? data.createdAt;
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') {
    const ms = ts.toMillis();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof ts.seconds === 'number') {
    return ts.seconds * 1000 + Math.floor((ts.nanoseconds || 0) / 1e6);
  }
  return 0;
}

export function extractFriendlyFirestoreError(err: unknown): string {
  const rawMessage = err instanceof Error ? err.message : String(err || '');
  let innerMsg = rawMessage;
  let path = '';
  try {
    const parsed = JSON.parse(rawMessage);
    if (parsed && typeof parsed === 'object') {
      innerMsg = String(parsed.error || rawMessage);
      path = parsed.path ? ` (${parsed.path})` : '';
    }
  } catch {
    // plain error message
  }

  const lower = innerMsg.toLowerCase();
  if (lower.includes('permission-denied') || lower.includes('missing or insufficient permissions')) {
    return `Yazma/okuma izni reddedildi. Google hesabınızın e-postası doğrulanmış olmalıdır${path}.`;
  }
  if (lower.includes('unavailable') || lower.includes('offline') || lower.includes('network')) {
    return 'İnternet bağlantısı kurulamadı. Değişiklikleriniz bu cihazda saklandı ve bağlantı gelince tekrar eşitlenecek.';
  }
  if (lower.includes('resource-exhausted') || lower.includes('quota')) {
    return 'Google bulut kotası geçici olarak doldu. Verileriniz bu cihazda güvenle saklanıyor.';
  }
  if (lower.includes('unauthenticated')) {
    return 'Google oturumunuz sona ermiş. Lütfen tekrar giriş yapın.';
  }
  if (lower.includes('not-found')) {
    return `Bulutta beklenen kayıt bulunamadı${path}. Lütfen tekrar eşitlemeyi deneyin.`;
  }
  if (lower.includes('failed-precondition')) {
    return 'Bulut veritabanı ön koşul hatası oluştu. Lütfen sayfayı yenileyip tekrar deneyin.';
  }
  return innerMsg || 'Bilinmeyen bulut eşitleme hatası.';
}

export function areMapsEqual(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a.entries()) {
    if (b.get(k) !== v) return false;
  }
  return true;
}

export function computeWorkspaceHashes(
  uid: string,
  user: User,
  payload: CloudWorkspacePayload
): Pick<CloudSnapshotMeta, 'workspaceHash' | 'stockHashes' | 'movementHashes' | 'invoiceHashes'> {
  const workspaceHash = stableHash(buildWorkspaceFields(uid, user, payload));

  const stockHashes = new Map<string, string>();
  for (const item of payload.mizanStockItems) {
    const built = buildStockFields(uid, item);
    if (!stockHashes.has(built.id)) {
      stockHashes.set(built.id, stableHash(built.updatable));
    }
  }

  const movementHashes = new Map<string, string>();
  for (const mov of payload.mizanMovements) {
    const built = buildMovementFields(uid, mov);
    if (!movementHashes.has(built.id)) {
      movementHashes.set(built.id, stableHash(built.updatable));
    }
  }

  const invoiceHashes = new Map<string, string>();
  for (const inv of payload.invoices) {
    const built = buildIssuedInvoiceFields(uid, inv);
    if (!invoiceHashes.has(built.id)) {
      invoiceHashes.set(built.id, stableHash(built.updatable));
    }
  }

  return { workspaceHash, stockHashes, movementHashes, invoiceHashes };
}

export function arePayloadsIdentical(
  uid: string,
  user: User,
  localData: CloudWorkspacePayload,
  cloudMeta: CloudSnapshotMeta
): boolean {
  const localHashes = computeWorkspaceHashes(uid, user, localData);
  return (
    localHashes.workspaceHash === cloudMeta.workspaceHash &&
    areMapsEqual(localHashes.stockHashes, cloudMeta.stockHashes) &&
    areMapsEqual(localHashes.movementHashes, cloudMeta.movementHashes) &&
    areMapsEqual(localHashes.invoiceHashes, cloudMeta.invoiceHashes)
  );
}

export async function signInWithGoogle(): Promise<User | null> {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    return result.user;
  } catch (error: any) {
    const code = error?.code || '';
    if (
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request'
    ) {
      return null;
    }
    if (code === 'auth/popup-blocked') {
      throw new Error(
        'Tarayıcı Google giriş penceresini engelledi. Lütfen açılır pencere (popup) izni verip tekrar deneyin.'
      );
    }
    if (code === 'auth/unauthorized-domain') {
      throw new Error(
        'Bu alan adı Firebase Authentication ayarlarında yetkili değil.'
      );
    }
    throw new Error(
      error?.message || 'Google hesabı ile giriş yapılırken bir hata oluştu.'
    );
  }
}

export async function signOutGoogle(): Promise<void> {
  await signOut(auth);
}

// =============================================================================
// Blueprint-Aligned Payload Builders & Deterministic Hashes
// =============================================================================
function buildWorkspaceFields(
  uid: string,
  user: User,
  payload: Pick<
    CloudWorkspacePayload,
    'companies' | 'activeCompany' | 'years' | 'activeYear' | 'mizanCategories'
  >
) {
  const companiesRaw =
    Array.isArray(payload.companies) && payload.companies.length > 0
      ? payload.companies
      : ['Varsayılan Şirket'];
  const companies = companiesRaw
    .map((c) => clampNonEmptyString(c, BLUEPRINT_LIMITS.COMPANY_NAME_MAX, 'Varsayılan Şirket'))
    .slice(0, BLUEPRINT_LIMITS.COMPANIES_MAX);

  const activeCompany = clampNonEmptyString(
    payload.activeCompany,
    BLUEPRINT_LIMITS.COMPANY_NAME_MAX,
    companies[0]
  );

  const yearsRaw =
    Array.isArray(payload.years) && payload.years.length > 0 ? payload.years : [2026];
  const years = yearsRaw
    .map((y) => clampYear(y, 2026))
    .slice(0, BLUEPRINT_LIMITS.YEARS_MAX);

  const activeYear = clampYear(payload.activeYear, years[0] || 2026);

  const catsRaw =
    Array.isArray(payload.mizanCategories) && payload.mizanCategories.length > 0
      ? payload.mizanCategories
      : INITIAL_MIZAN_CATEGORIES;
  const mizanCategories = catsRaw
    .map((c) => clampNonEmptyString(c, BLUEPRINT_LIMITS.CATEGORY_NAME_MAX, 'Diğer'))
    .slice(0, BLUEPRINT_LIMITS.CATEGORIES_MAX);

  const email = clampNonEmptyString(
    user.email,
    BLUEPRINT_LIMITS.EMAIL_MAX,
    `${uid}@google-user.local`
  );
  const displayName = clampString(
    user.displayName || email.split('@')[0] || 'Kullanıcı',
    BLUEPRINT_LIMITS.DISPLAY_NAME_MAX
  );

  return {
    email,
    displayName,
    companies,
    activeCompany,
    years,
    activeYear,
    mizanCategories,
  };
}

function buildStockFields(uid: string, item: MizanStockItem) {
  const id = sanitizeFirestoreId(item.id, 'stock');
  const today = new Date().toISOString().slice(0, 10);
  const kdvOrani = clampKdv(item.kdvOrani ?? 20, 20);
  const kalanMiktar = finiteNumber(item.kalanMiktar, 0);
  const ortalamaBirimFiyat = finiteNumber(item.ortalamaBirimFiyat, 0);
  const toplamDeger = finiteNumber(item.toplamDeger, kalanMiktar * ortalamaBirimFiyat);
  const toplamKdvTutari = finiteNumber(
    item.toplamKdvTutari,
    (toplamDeger * kdvOrani) / 100
  );
  const toplamKdvDahilDeger = finiteNumber(
    item.toplamKdvDahilDeger,
    toplamDeger + toplamKdvTutari
  );

  return {
    id,
    ownerUid: uid,
    updatable: {
      companyName: clampNonEmptyString(
        item.companyName,
        BLUEPRINT_LIMITS.COMPANY_NAME_MAX,
        'Varsayılan Şirket'
      ),
      year: clampYear(item.year, 2026),
      urunAdi: clampNonEmptyString(item.urunAdi, BLUEPRINT_LIMITS.PRODUCT_NAME_MAX, 'Ürün'),
      kategori: clampNonEmptyString(item.kategori, BLUEPRINT_LIMITS.STOCK_CATEGORY_MAX, 'Diğer'),
      birim: clampNonEmptyString(item.birim, BLUEPRINT_LIMITS.UNIT_MAX, 'Adet'),
      toplamGiris: finiteNumber(item.toplamGiris, 0),
      toplamCikis: finiteNumber(item.toplamCikis, 0),
      kalanMiktar,
      ortalamaBirimFiyat,
      kdvOrani,
      toplamDeger,
      toplamKdvTutari,
      toplamKdvDahilDeger,
      sonIslemTarihi: clampNonEmptyString(item.sonIslemTarihi, BLUEPRINT_LIMITS.DATE_MAX, today),
      hareketSayisi: Math.max(0, Math.round(finiteNumber(item.hareketSayisi, 0))),
    },
  };
}

function buildMovementFields(uid: string, mov: MizanMovement) {
  const id = sanitizeFirestoreId(mov.id, 'mov');
  const today = new Date().toISOString().slice(0, 10);
  const islemTipi: 'giris' | 'cikis' = mov.islemTipi === 'giris' ? 'giris' : 'cikis';
  const kdvOrani = clampKdv(mov.kdvOrani ?? 20, 20);
  const miktar = finiteNumber(mov.miktar, 0);
  const birimFiyat = finiteNumber(mov.birimFiyat, 0);
  const toplamTutar = finiteNumber(mov.toplamTutar, miktar * birimFiyat);
  const kdvTutari = finiteNumber(mov.kdvTutari, (toplamTutar * kdvOrani) / 100);

  return {
    id,
    ownerUid: uid,
    updatable: {
      companyName: clampNonEmptyString(
        mov.companyName,
        BLUEPRINT_LIMITS.COMPANY_NAME_MAX,
        'Varsayılan Şirket'
      ),
      year: clampYear(mov.year, 2026),
      tarih: clampNonEmptyString(mov.tarih, BLUEPRINT_LIMITS.DATE_MAX, today),
      islemTipi,
      urunAdi: clampNonEmptyString(mov.urunAdi, BLUEPRINT_LIMITS.PRODUCT_NAME_MAX, 'Ürün'),
      kategori: clampNonEmptyString(mov.kategori, BLUEPRINT_LIMITS.STOCK_CATEGORY_MAX, 'Diğer'),
      miktar,
      birim: clampNonEmptyString(mov.birim, BLUEPRINT_LIMITS.UNIT_MAX, 'Adet'),
      birimFiyat,
      kdvOrani,
      kdvTutari,
      toplamTutar,
      faturaNo: clampString(mov.faturaNo || '', BLUEPRINT_LIMITS.INVOICE_NO_MAX),
    },
  };
}

function buildIssuedInvoiceFields(uid: string, inv: ProcessedInvoice) {
  const id = sanitizeFirestoreId(inv.id, 'inv');
  const today = new Date().toISOString().slice(0, 10);
  const allowedStatuses = ['idle', 'processing', 'success', 'error'] as const;
  const status = allowedStatuses.includes(inv.status) ? inv.status : 'success';

  const rawMeta = inv.metadata || ({} as ProcessedInvoice['metadata']);
  const metadata: Record<string, string | number> = {
    faturaNo: clampString(rawMeta.faturaNo || '-', 80, '-'),
    faturaTarihi: clampString(rawMeta.faturaTarihi || today, 32, today),
    saticiUnvan: clampString(rawMeta.saticiUnvan || '-', 200, '-'),
    saticiVknTckn: clampString(rawMeta.saticiVknTckn || '-', 40, '-'),
    aliciUnvan: clampString(rawMeta.aliciUnvan || '-', 200, '-'),
    paraBirimi: clampString(rawMeta.paraBirimi || 'TRY', 12, 'TRY'),
    malHizmetToplamTutari: finiteNumber(rawMeta.malHizmetToplamTutari, 0),
    toplamKdv: finiteNumber(rawMeta.toplamKdv, 0),
    odenecekTutar: finiteNumber(rawMeta.odenecekTutar, 0),
  };

  if (rawMeta.duzenlemeSaati) metadata.duzenlemeSaati = clampString(rawMeta.duzenlemeSaati, 20);
  if (rawMeta.faturaTipi) metadata.faturaTipi = clampString(rawMeta.faturaTipi, 40);
  if (rawMeta.ettn) metadata.ettn = clampString(rawMeta.ettn, 80);
  if (rawMeta.saticiAdres) metadata.saticiAdres = clampString(rawMeta.saticiAdres, 300);
  if (rawMeta.saticiVergiDairesi) metadata.saticiVergiDairesi = clampString(rawMeta.saticiVergiDairesi, 120);
  if (rawMeta.aliciVknTckn) metadata.aliciVknTckn = clampString(rawMeta.aliciVknTckn, 40);
  if (rawMeta.aliciAdres) metadata.aliciAdres = clampString(rawMeta.aliciAdres, 300);
  if (rawMeta.odemeSekli) metadata.odemeSekli = clampString(rawMeta.odemeSekli, 80);
  if (rawMeta.toplamIskonto !== undefined) metadata.toplamIskonto = finiteNumber(rawMeta.toplamIskonto, 0);
  if (rawMeta.notlar) metadata.notlar = clampString(rawMeta.notlar, 500);

  const items = Array.isArray(inv.items)
    ? inv.items.slice(0, BLUEPRINT_LIMITS.INVOICE_ITEMS_MAX).map((it, idx) => ({
        id: clampNonEmptyString(it.id, 128, `item_${idx}`),
        siraNo: finiteNumber(it.siraNo, idx + 1),
        urunHizmetAdi: clampNonEmptyString(it.urunHizmetAdi, 250, 'Ürün'),
        miktar: finiteNumber(it.miktar, 0),
        birim: clampNonEmptyString(it.birim, 40, 'Adet'),
        birimFiyat: finiteNumber(it.birimFiyat, 0),
        kdvOrani: clampKdv(it.kdvOrani ?? 20, 20),
        kdvTutari: finiteNumber(it.kdvTutari, 0),
        satirToplami: finiteNumber(it.satirToplami, 0),
        kategori: clampString(it.kategori || 'Diğer', 120, 'Diğer'),
        paraBirimi: clampString(it.paraBirimi || 'TRY', 12, 'TRY'),
      }))
    : [];

  return {
    id,
    ownerUid: uid,
    updatable: {
      fileName: clampNonEmptyString(inv.fileName, BLUEPRINT_LIMITS.FILE_NAME_MAX, 'fatura.pdf'),
      fileSize: Math.max(0, finiteNumber(inv.fileSize, 0)),
      fileType: clampString(inv.fileType || 'application/pdf', BLUEPRINT_LIMITS.FILE_TYPE_MAX),
      uploadDate: clampNonEmptyString(inv.uploadDate, BLUEPRINT_LIMITS.UPLOAD_DATE_MAX, today),
      status,
      metadata,
      items,
    },
  };
}

function stableHash(obj: unknown): string {
  return JSON.stringify(obj);
}

function docToStockItem(docId: string, data: DocumentData): MizanStockItem {
  return sanitizeStockItem({
    id: data.id || docId,
    companyName: data.companyName || 'Varsayılan Şirket',
    year: Number(data.year) || 2026,
    urunAdi: data.urunAdi || '',
    kategori: data.kategori || 'Diğer',
    birim: data.birim || 'Adet',
    toplamGiris: Number(data.toplamGiris) || 0,
    toplamCikis: Number(data.toplamCikis) || 0,
    kalanMiktar: Number(data.kalanMiktar) || 0,
    ortalamaBirimFiyat: Number(data.ortalamaBirimFiyat) || 0,
    kdvOrani: data.kdvOrani !== undefined ? Number(data.kdvOrani) : 20,
    toplamDeger: Number(data.toplamDeger) || 0,
    toplamKdvTutari: Number(data.toplamKdvTutari) || 0,
    toplamKdvDahilDeger: Number(data.toplamKdvDahilDeger) || 0,
    sonIslemTarihi: data.sonIslemTarihi || '',
    hareketSayisi: Number(data.hareketSayisi) || 0,
  });
}

function docToMovement(docId: string, data: DocumentData): MizanMovement {
  return {
    id: data.id || docId,
    companyName: data.companyName || 'Varsayılan Şirket',
    year: Number(data.year) || 2026,
    tarih: data.tarih || '',
    islemTipi: data.islemTipi === 'giris' ? 'giris' : 'cikis',
    urunAdi: data.urunAdi || '',
    kategori: data.kategori || 'Diğer',
    miktar: Number(data.miktar) || 0,
    birim: data.birim || 'Adet',
    birimFiyat: Number(data.birimFiyat) || 0,
    kdvOrani: data.kdvOrani !== undefined ? Number(data.kdvOrani) : 20,
    kdvTutari: Number(data.kdvTutari) || 0,
    toplamTutar: Number(data.toplamTutar) || 0,
    faturaNo: data.faturaNo || '',
  };
}

function docToInvoice(docId: string, data: DocumentData): ProcessedInvoice {
  return {
    id: data.id || docId,
    fileName: data.fileName || 'fatura',
    fileSize: Number(data.fileSize) || 0,
    fileType: data.fileType || 'application/pdf',
    uploadDate: data.uploadDate || '',
    status: data.status || 'success',
    metadata: data.metadata || {},
    items: Array.isArray(data.items) ? data.items : [],
  };
}

// =============================================================================
// Initial One-Time Cloud Fetch
// =============================================================================
export async function fetchUserCloudState(
  uid: string,
  user: User
): Promise<CloudFetchResult> {
  const userDocPath = `users/${uid}`;
  let workspaceSnap;
  try {
    workspaceSnap = await getDoc(doc(db, 'users', uid));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userDocPath);
  }

  if (!workspaceSnap.exists()) {
    return {
      hasCloudData: false,
      data: null,
      meta: createEmptyCloudMeta(),
      latestUpdatedAtMs: 0,
    };
  }

  const wsData = workspaceSnap.data();
  let latestUpdatedAtMs = getDocTimestampMs(wsData);

  const stockPath = `users/${uid}/stockItems`;
  const movPath = `users/${uid}/movements`;
  const invPath = `users/${uid}/issuedInvoices`;

  let stockSnap, movSnap, invSnap;
  try {
    stockSnap = await getDocs(
      query(collection(db, stockPath), where('ownerUid', '==', uid), limit(5000))
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, stockPath);
  }

  try {
    movSnap = await getDocs(
      query(collection(db, movPath), where('ownerUid', '==', uid), limit(5000))
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, movPath);
  }

  try {
    invSnap = await getDocs(
      query(collection(db, invPath), where('ownerUid', '==', uid), limit(1000))
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, invPath);
  }

  const mizanStockItems: MizanStockItem[] = [];
  const stockHashes = new Map<string, string>();
  stockSnap.forEach((d) => {
    const raw = d.data();
    latestUpdatedAtMs = Math.max(latestUpdatedAtMs, getDocTimestampMs(raw));
    const item = docToStockItem(d.id, raw);
    mizanStockItems.push(item);
    stockHashes.set(d.id, stableHash(buildStockFields(uid, item).updatable));
  });

  const mizanMovements: MizanMovement[] = [];
  const movementHashes = new Map<string, string>();
  movSnap.forEach((d) => {
    const raw = d.data();
    latestUpdatedAtMs = Math.max(latestUpdatedAtMs, getDocTimestampMs(raw));
    const mov = docToMovement(d.id, raw);
    mizanMovements.push(mov);
    movementHashes.set(d.id, stableHash(buildMovementFields(uid, mov).updatable));
  });

  const invoices: ProcessedInvoice[] = [];
  const invoiceHashes = new Map<string, string>();
  invSnap.forEach((d) => {
    const raw = d.data();
    latestUpdatedAtMs = Math.max(latestUpdatedAtMs, getDocTimestampMs(raw));
    const inv = docToInvoice(d.id, raw);
    invoices.push(inv);
    invoiceHashes.set(d.id, stableHash(buildIssuedInvoiceFields(uid, inv).updatable));
  });

  const payload: CloudWorkspacePayload = {
    companies:
      Array.isArray(wsData.companies) && wsData.companies.length > 0
        ? wsData.companies
        : ['Varsayılan Şirket'],
    activeCompany: wsData.activeCompany || 'Varsayılan Şirket',
    years:
      Array.isArray(wsData.years) && wsData.years.length > 0
        ? wsData.years
        : [2026],
    activeYear: Number(wsData.activeYear) || 2026,
    mizanCategories:
      Array.isArray(wsData.mizanCategories) && wsData.mizanCategories.length > 0
        ? wsData.mizanCategories
        : INITIAL_MIZAN_CATEGORIES,
    mizanStockItems,
    mizanMovements,
    invoices,
  };

  const wsNormalized = buildWorkspaceFields(uid, user, payload);

  return {
    hasCloudData: true,
    data: payload,
    meta: {
      existsWorkspace: true,
      workspaceHash: stableHash(wsNormalized),
      stockHashes,
      movementHashes,
      invoiceHashes,
    },
    latestUpdatedAtMs,
  };
}

// =============================================================================
// Diff-Based Batched Cloud Sync (Quota-Friendly: Writes Only Changed Docs)
// =============================================================================
export async function syncWorkspaceDiffToCloud(
  uid: string,
  user: User,
  localData: CloudWorkspacePayload,
  cloudMeta: CloudSnapshotMeta
): Promise<CloudSnapshotMeta> {
  interface BatchOp {
    type: 'set' | 'update' | 'delete';
    path: string;
    ref: ReturnType<typeof doc>;
    data?: Record<string, unknown>;
    createFallbackData?: Record<string, unknown>;
    collectionKind: 'workspace' | 'stock' | 'movement' | 'invoice';
    docId?: string;
    hash?: string;
  }

  const ops: BatchOp[] = [];
  const committedMeta: CloudSnapshotMeta = {
    existsWorkspace: cloudMeta.existsWorkspace,
    workspaceHash: cloudMeta.workspaceHash,
    stockHashes: new Map(cloudMeta.stockHashes),
    movementHashes: new Map(cloudMeta.movementHashes),
    invoiceHashes: new Map(cloudMeta.invoiceHashes),
  };

  // 1. Workspace root document (must be first so Master Gate passes for subcollections)
  const wsUpdatable = buildWorkspaceFields(uid, user, localData);
  const wsHash = stableHash(wsUpdatable);
  const wsCreateData = {
    ownerUid: uid,
    ...wsUpdatable,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (!cloudMeta.existsWorkspace) {
    ops.push({
      type: 'set',
      path: `users/${uid}`,
      ref: doc(db, 'users', uid),
      data: wsCreateData,
      createFallbackData: wsCreateData,
      collectionKind: 'workspace',
      hash: wsHash,
    });
  } else if (wsHash !== cloudMeta.workspaceHash) {
    ops.push({
      type: 'update',
      path: `users/${uid}`,
      ref: doc(db, 'users', uid),
      data: {
        ...wsUpdatable,
        updatedAt: serverTimestamp(),
      },
      createFallbackData: wsCreateData,
      collectionKind: 'workspace',
      hash: wsHash,
    });
  }

  // 2. Stock Items diff
  const seenStockIds = new Set<string>();
  for (const item of localData.mizanStockItems) {
    const built = buildStockFields(uid, item);
    if (seenStockIds.has(built.id)) continue;
    seenStockIds.add(built.id);

    const hash = stableHash(built.updatable);
    const prevHash = cloudMeta.stockHashes.get(built.id);
    const createData = {
      id: built.id,
      ownerUid: built.ownerUid,
      ...built.updatable,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (!prevHash) {
      ops.push({
        type: 'set',
        path: `users/${uid}/stockItems/${built.id}`,
        ref: doc(db, 'users', uid, 'stockItems', built.id),
        data: createData,
        createFallbackData: createData,
        collectionKind: 'stock',
        docId: built.id,
        hash,
      });
    } else if (prevHash !== hash) {
      ops.push({
        type: 'update',
        path: `users/${uid}/stockItems/${built.id}`,
        ref: doc(db, 'users', uid, 'stockItems', built.id),
        data: {
          ...built.updatable,
          updatedAt: serverTimestamp(),
        },
        createFallbackData: createData,
        collectionKind: 'stock',
        docId: built.id,
        hash,
      });
    }
  }
  for (const oldId of cloudMeta.stockHashes.keys()) {
    if (!seenStockIds.has(oldId)) {
      ops.push({
        type: 'delete',
        path: `users/${uid}/stockItems/${oldId}`,
        ref: doc(db, 'users', uid, 'stockItems', oldId),
        collectionKind: 'stock',
        docId: oldId,
      });
    }
  }

  // 3. Movements diff
  const seenMovementIds = new Set<string>();
  for (const mov of localData.mizanMovements) {
    const built = buildMovementFields(uid, mov);
    if (seenMovementIds.has(built.id)) continue;
    seenMovementIds.add(built.id);

    const hash = stableHash(built.updatable);
    const prevHash = cloudMeta.movementHashes.get(built.id);
    const createData = {
      id: built.id,
      ownerUid: built.ownerUid,
      ...built.updatable,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (!prevHash) {
      ops.push({
        type: 'set',
        path: `users/${uid}/movements/${built.id}`,
        ref: doc(db, 'users', uid, 'movements', built.id),
        data: createData,
        createFallbackData: createData,
        collectionKind: 'movement',
        docId: built.id,
        hash,
      });
    } else if (prevHash !== hash) {
      ops.push({
        type: 'update',
        path: `users/${uid}/movements/${built.id}`,
        ref: doc(db, 'users', uid, 'movements', built.id),
        data: {
          ...built.updatable,
          updatedAt: serverTimestamp(),
        },
        createFallbackData: createData,
        collectionKind: 'movement',
        docId: built.id,
        hash,
      });
    }
  }
  for (const oldId of cloudMeta.movementHashes.keys()) {
    if (!seenMovementIds.has(oldId)) {
      ops.push({
        type: 'delete',
        path: `users/${uid}/movements/${oldId}`,
        ref: doc(db, 'users', uid, 'movements', oldId),
        collectionKind: 'movement',
        docId: oldId,
      });
    }
  }

  // 4. Issued Invoices diff
  const seenInvoiceIds = new Set<string>();
  for (const inv of localData.invoices) {
    const built = buildIssuedInvoiceFields(uid, inv);
    if (seenInvoiceIds.has(built.id)) continue;
    seenInvoiceIds.add(built.id);

    const hash = stableHash(built.updatable);
    const prevHash = cloudMeta.invoiceHashes.get(built.id);
    const createData = {
      id: built.id,
      ownerUid: built.ownerUid,
      ...built.updatable,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (!prevHash) {
      ops.push({
        type: 'set',
        path: `users/${uid}/issuedInvoices/${built.id}`,
        ref: doc(db, 'users', uid, 'issuedInvoices', built.id),
        data: createData,
        createFallbackData: createData,
        collectionKind: 'invoice',
        docId: built.id,
        hash,
      });
    } else if (prevHash !== hash) {
      ops.push({
        type: 'update',
        path: `users/${uid}/issuedInvoices/${built.id}`,
        ref: doc(db, 'users', uid, 'issuedInvoices', built.id),
        data: {
          ...built.updatable,
          updatedAt: serverTimestamp(),
        },
        createFallbackData: createData,
        collectionKind: 'invoice',
        docId: built.id,
        hash,
      });
    }
  }
  for (const oldId of cloudMeta.invoiceHashes.keys()) {
    if (!seenInvoiceIds.has(oldId)) {
      ops.push({
        type: 'delete',
        path: `users/${uid}/issuedInvoices/${oldId}`,
        ref: doc(db, 'users', uid, 'issuedInvoices', oldId),
        collectionKind: 'invoice',
        docId: oldId,
      });
    }
  }

  if (ops.length === 0) {
    return committedMeta;
  }

  const applyCommittedOps = (committedOps: BatchOp[]) => {
    for (const op of committedOps) {
      if (op.collectionKind === 'workspace') {
        committedMeta.existsWorkspace = true;
        if (op.hash !== undefined) committedMeta.workspaceHash = op.hash;
      } else if (op.collectionKind === 'stock' && op.docId) {
        if (op.type === 'delete') committedMeta.stockHashes.delete(op.docId);
        else if (op.hash !== undefined) committedMeta.stockHashes.set(op.docId, op.hash);
      } else if (op.collectionKind === 'movement' && op.docId) {
        if (op.type === 'delete') committedMeta.movementHashes.delete(op.docId);
        else if (op.hash !== undefined) committedMeta.movementHashes.set(op.docId, op.hash);
      } else if (op.collectionKind === 'invoice' && op.docId) {
        if (op.type === 'delete') committedMeta.invoiceHashes.delete(op.docId);
        else if (op.hash !== undefined) committedMeta.invoiceHashes.set(op.docId, op.hash);
      }
    }
  };

  const commitChunk = async (chunk: BatchOp[]) => {
    const batch = writeBatch(db);
    for (const op of chunk) {
      if (op.type === 'set' && op.data) {
        batch.set(op.ref, op.data);
      } else if (op.type === 'update' && op.data) {
        batch.update(op.ref, op.data);
      } else if (op.type === 'delete') {
        batch.delete(op.ref);
      }
    }
    await batch.commit();
  };

  // Commit in chunks of <= 400 ops (Firestore batch limit is 500)
  const CHUNK_SIZE = 400;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const chunk = ops.slice(i, i + CHUNK_SIZE);
    try {
      await commitChunk(chunk);
      applyCommittedOps(chunk);
    } catch (error: any) {
      const code = String(error?.code || '').toLowerCase();
      const message = String(error?.message || '').toLowerCase();
      // Self-heal stale metadata: if any updated doc vanished remotely, convert missing updates to sets
      if (code === 'not-found' || message.includes('no document to update') || message.includes('not-found')) {
        const repairedOps: BatchOp[] = [];
        for (const op of chunk) {
          if (op.type === 'update' && op.createFallbackData) {
            const snap = await getDoc(op.ref);
            if (!snap.exists()) {
              repairedOps.push({ ...op, type: 'set', data: op.createFallbackData });
            } else {
              repairedOps.push(op);
            }
          } else if (op.type === 'delete') {
            const snap = await getDoc(op.ref);
            if (snap.exists()) {
              repairedOps.push(op);
            }
          } else {
            repairedOps.push(op);
          }
        }
        try {
          if (repairedOps.length > 0) {
            // Ensure workspace doc create comes first if recreated
            repairedOps.sort((a, b) =>
              a.collectionKind === 'workspace' ? -1 : b.collectionKind === 'workspace' ? 1 : 0
            );
            await commitChunk(repairedOps);
          }
          applyCommittedOps(chunk);
          continue;
        } catch (retryError) {
          handleFirestoreError(retryError, OperationType.WRITE, chunk[0]?.path || `users/${uid}`);
        }
      }
      handleFirestoreError(error, OperationType.WRITE, chunk[0]?.path || `users/${uid}`);
    }
  }

  return committedMeta;
}

// =============================================================================
// Live Cross-Device Synchronization (onSnapshot Listeners)
// =============================================================================
export interface LiveSyncCallbacks {
  onWorkspaceUpdate: (
    ws: Pick<
      CloudWorkspacePayload,
      'companies' | 'activeCompany' | 'years' | 'activeYear' | 'mizanCategories'
    >,
    wsHash: string
  ) => void;
  onStockUpdate: (items: MizanStockItem[], hashes: Map<string, string>) => void;
  onMovementsUpdate: (movs: MizanMovement[], hashes: Map<string, string>) => void;
  onInvoicesUpdate: (invs: ProcessedInvoice[], hashes: Map<string, string>) => void;
  onError: (error: Error) => void;
}

export function subscribeToUserCloudState(
  uid: string,
  user: User,
  callbacks: LiveSyncCallbacks
): () => void {
  const userDocPath = `users/${uid}`;
  const stockPath = `users/${uid}/stockItems`;
  const movPath = `users/${uid}/movements`;
  const invPath = `users/${uid}/issuedInvoices`;

  const unsubWs = onSnapshot(
    doc(db, 'users', uid),
    (snap) => {
      if (snap.metadata.hasPendingWrites || snap.metadata.fromCache || !snap.exists()) return;
      const d = snap.data();
      const ws = {
        companies:
          Array.isArray(d.companies) && d.companies.length > 0
            ? d.companies
            : ['Varsayılan Şirket'],
        activeCompany: d.activeCompany || 'Varsayılan Şirket',
        years: Array.isArray(d.years) && d.years.length > 0 ? d.years : [2026],
        activeYear: Number(d.activeYear) || 2026,
        mizanCategories:
          Array.isArray(d.mizanCategories) && d.mizanCategories.length > 0
            ? d.mizanCategories
            : INITIAL_MIZAN_CATEGORIES,
      };
      const wsHash = stableHash(buildWorkspaceFields(uid, user, ws));
      callbacks.onWorkspaceUpdate(ws, wsHash);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, userDocPath);
      } catch (wrapped) {
        callbacks.onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  const unsubStock = onSnapshot(
    query(collection(db, stockPath), where('ownerUid', '==', uid), limit(5000)),
    (snap) => {
      if (snap.metadata.hasPendingWrites || snap.metadata.fromCache) return;
      const items: MizanStockItem[] = [];
      const hashes = new Map<string, string>();
      snap.forEach((d) => {
        const item = docToStockItem(d.id, d.data());
        items.push(item);
        hashes.set(d.id, stableHash(buildStockFields(uid, item).updatable));
      });
      callbacks.onStockUpdate(items, hashes);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, stockPath);
      } catch (wrapped) {
        callbacks.onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  const unsubMov = onSnapshot(
    query(collection(db, movPath), where('ownerUid', '==', uid), limit(5000)),
    (snap) => {
      if (snap.metadata.hasPendingWrites || snap.metadata.fromCache) return;
      const movs: MizanMovement[] = [];
      const hashes = new Map<string, string>();
      snap.forEach((d) => {
        const mov = docToMovement(d.id, d.data());
        movs.push(mov);
        hashes.set(d.id, stableHash(buildMovementFields(uid, mov).updatable));
      });
      callbacks.onMovementsUpdate(movs, hashes);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, movPath);
      } catch (wrapped) {
        callbacks.onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  const unsubInv = onSnapshot(
    query(collection(db, invPath), where('ownerUid', '==', uid), limit(1000)),
    (snap) => {
      if (snap.metadata.hasPendingWrites || snap.metadata.fromCache) return;
      const invs: ProcessedInvoice[] = [];
      const hashes = new Map<string, string>();
      snap.forEach((d) => {
        const inv = docToInvoice(d.id, d.data());
        invs.push(inv);
        hashes.set(d.id, stableHash(buildIssuedInvoiceFields(uid, inv).updatable));
      });
      callbacks.onInvoicesUpdate(invs, hashes);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, invPath);
      } catch (wrapped) {
        callbacks.onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  return () => {
    unsubWs();
    unsubStock();
    unsubMov();
    unsubInv();
  };
}
