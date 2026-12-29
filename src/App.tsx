import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  CheckCircle2,
  Cloud,
  DownloadCloud,
  UploadCloud,
  AlertTriangle,
} from 'lucide-react';
import { onAuthStateChanged, User } from 'firebase/auth';
import {
  ProcessedInvoice,
  MasterExcelRow,
  MizanStockItem,
  MizanMovement,
  INITIAL_MIZAN_CATEGORIES,
} from './types';
import { Header, CloudSyncStatus } from './components/Header';
import { MizanView } from './components/MizanView';
import { OfflineIndicator } from './components/OfflineIndicator';
import { formatCurrency } from './lib/excelExport';
import {
  calculateWeightedAverageCost,
  calculateMizanItemValues,
  sanitizeStockItem,
  auditAndRecalculateStockFromMovements,
} from './lib/mizanCalculations';
import { inferCategoryForProduct, findMizanStockMatch } from './lib/categoryInferrer';
import {
  toTurkishLower,
  turkishEqual,
  deepSanitizeTurkish,
  fixTurkishMojibake,
} from './lib/turkishUtils';
import { auth } from './lib/firebase';
import {
  CloudSnapshotMeta,
  CloudWorkspacePayload,
  areMapsEqual,
  arePayloadsIdentical,
  createEmptyCloudMeta,
  extractFriendlyFirestoreError,
  fetchUserCloudState,
  signInWithGoogle,
  signOutGoogle,
  subscribeToUserCloudState,
  syncWorkspaceDiffToCloud,
} from './lib/cloudSync';

export interface BackupPayload {
  version: number;
  timestamp: string;
  exportDateStr: string;
  invoices: ProcessedInvoice[];
  masterExcelRows: MasterExcelRow[];
  mizanStockItems: MizanStockItem[];
  mizanMovements: MizanMovement[];
  mizanCategories: string[];
  companies: string[];
  activeCompany: string;
  years: number[];
  activeYear: number;
}

const STORAGE_INVOICES_KEY = 'FATURA_OCR_SAVED_INVOICES_V2';
const STORAGE_EXCEL_KEY = 'FATURA_OCR_MASTER_EXCEL_ROWS_V2';
const STORAGE_MIZAN_STOCK_KEY = 'FATURA_OCR_MIZAN_STOCK_V2';
const STORAGE_MIZAN_MOVEMENTS_KEY = 'FATURA_OCR_MIZAN_MOVEMENTS_V2';
const STORAGE_MIZAN_CATEGORIES_KEY = 'FATURA_OCR_MIZAN_CATEGORIES_V2';
const STORAGE_COMPANIES_KEY = 'FATURA_OCR_COMPANIES_V1';
const STORAGE_ACTIVE_COMPANY_KEY = 'FATURA_OCR_ACTIVE_COMPANY_V1';
const STORAGE_YEARS_KEY = 'FATURA_OCR_YEARS_V1';
const STORAGE_ACTIVE_YEAR_KEY = 'FATURA_OCR_ACTIVE_YEAR_V1';
const STORAGE_CLOUD_SYNCED_UID_KEY = 'FATURA_OCR_CLOUD_SYNCED_UID_V1';
const STORAGE_LOCAL_MODIFIED_AT_KEY = 'FATURA_OCR_LOCAL_MODIFIED_AT_V1';
const STORAGE_LOCAL_DIRTY_KEY = 'FATURA_OCR_LOCAL_DIRTY_V1';

const DEFAULT_COMPANIES = ['Varsayılan Şirket'];
const DEFAULT_YEARS = [2024, 2025, 2026, 2027];

export default function App() {

  // 1. Uploaded & parsed invoices state
  const [invoices, setInvoices] = useState<ProcessedInvoice[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_INVOICES_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      console.error('Failed to load saved invoices:', e);
    }
    return [];
  });

  // 2. Right-side Master Excel Table rows (Columns A, B, C, D, E, F)
  const [masterExcelRows, setMasterExcelRows] = useState<MasterExcelRow[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_EXCEL_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      console.error('Failed to load master excel rows:', e);
    }
    return [];
  });

  // 3. Mizan Stock Items & Movements
  const [mizanStockItems, setMizanStockItems] = useState<MizanStockItem[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_MIZAN_STOCK_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.map(sanitizeStockItem);
        }
      }
    } catch (e) {
      console.error('Failed to load mizan stock:', e);
    }
    return [];
  });

  const [mizanMovements, setMizanMovements] = useState<MizanMovement[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_MIZAN_MOVEMENTS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      console.error('Failed to load mizan movements:', e);
    }
    return [];
  });

  // 4. Mizan Categories State (Persisted)
  const [mizanCategories, setMizanCategories] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_MIZAN_CATEGORIES_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const merged = [...parsed];
          if (!merged.some((c) => turkishEqual(c, 'Muhtelif'))) {
            merged.push('Muhtelif');
          }
          if (!merged.some((c) => turkishEqual(c, 'Gün Sonları'))) {
            merged.push('Gün Sonları');
          }
          return merged;
        }
      }
    } catch (e) {
      console.error('Failed to load mizan categories:', e);
    }
    return INITIAL_MIZAN_CATEGORIES;
  });

  // 5. Companies & Active Company
  const [companies, setCompanies] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_COMPANIES_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) {
      console.error('Failed to load companies:', e);
    }
    return DEFAULT_COMPANIES;
  });

  const [activeCompany, setActiveCompany] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_ACTIVE_COMPANY_KEY);
      if (saved && saved.trim()) return saved;
    } catch (e) {
      console.error('Failed to load active company:', e);
    }
    return DEFAULT_COMPANIES[0];
  });

  // 6. Years & Active Year
  const [years, setYears] = useState<number[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_YEARS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) {
      console.error('Failed to load years:', e);
    }
    return DEFAULT_YEARS;
  });

  const [activeYear, setActiveYear] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_ACTIVE_YEAR_KEY);
      if (saved) {
        const parsed = Number(saved);
        if (!isNaN(parsed) && parsed > 2000) return parsed;
      }
    } catch (e) {
      console.error('Failed to load active year:', e);
    }
    return 2026;
  });

  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Google Auth & Cloud Sync State
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus>('idle');
  const [syncErrorMessage, setSyncErrorMessage] = useState<string | null>(null);
  const [cloudHydratedUid, setCloudHydratedUid] = useState<string | null>(null);
  const [cloudConflictModal, setCloudConflictModal] = useState<{
    user: User;
    cloudData: CloudWorkspacePayload;
    cloudMeta: CloudSnapshotMeta;
    localSummaryCount: number;
    cloudSummaryCount: number;
  } | null>(null);

  const cloudMetaRef = useRef<CloudSnapshotMeta>(createEmptyCloudMeta());
  const isUploadingRef = useRef<boolean>(false);
  const uploadQueuedRef = useRef<boolean>(false);
  const pendingUploadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localDirtyVersionRef = useRef<number>(0);
  const lastSyncedVersionRef = useRef<number>(0);
  const didMountDataEffectRef = useRef<boolean>(false);
  const latestWorkspaceRef = useRef<CloudWorkspacePayload>({
    companies,
    activeCompany,
    years,
    activeYear,
    mizanCategories,
    mizanStockItems,
    mizanMovements,
    invoices,
  });
  latestWorkspaceRef.current = {
    companies,
    activeCompany,
    years,
    activeYear,
    mizanCategories,
    mizanStockItems,
    mizanMovements,
    invoices,
  };

  // Sync to localStorage with debounced background writing to prevent main-thread lag with large datasets
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_INVOICES_KEY, JSON.stringify(invoices));
      } catch (e) {
        console.error('Failed to persist invoices:', e);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [invoices]);

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_EXCEL_KEY, JSON.stringify(masterExcelRows));
      } catch (e) {
        console.error('Failed to persist master excel rows:', e);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [masterExcelRows]);

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_MIZAN_STOCK_KEY, JSON.stringify(mizanStockItems));
      } catch (e) {
        console.error('Failed to persist mizan stock:', e);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [mizanStockItems]);

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_MIZAN_MOVEMENTS_KEY, JSON.stringify(mizanMovements));
      } catch (e) {
        console.error('Failed to persist mizan movements:', e);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [mizanMovements]);

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_MIZAN_CATEGORIES_KEY, JSON.stringify(mizanCategories));
      } catch (e) {
        console.error('Failed to persist mizan categories:', e);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [mizanCategories]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_COMPANIES_KEY, JSON.stringify(companies));
    } catch (e) {
      console.error('Failed to persist companies:', e);
    }
  }, [companies]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_ACTIVE_COMPANY_KEY, activeCompany);
    } catch (e) {
      console.error('Failed to persist active company:', e);
    }
  }, [activeCompany]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_YEARS_KEY, JSON.stringify(years));
    } catch (e) {
      console.error('Failed to persist years:', e);
    }
  }, [years]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_ACTIVE_YEAR_KEY, String(activeYear));
    } catch (e) {
      console.error('Failed to persist active year:', e);
    }
  }, [activeYear]);

  // Immediate save on page unload / pagehide to guarantee zero data loss
  useEffect(() => {
    const saveAllToLocalStorage = () => {
      try {
        localStorage.setItem(STORAGE_INVOICES_KEY, JSON.stringify(invoices));
        localStorage.setItem(STORAGE_EXCEL_KEY, JSON.stringify(masterExcelRows));
        localStorage.setItem(STORAGE_MIZAN_STOCK_KEY, JSON.stringify(mizanStockItems));
        localStorage.setItem(STORAGE_MIZAN_MOVEMENTS_KEY, JSON.stringify(mizanMovements));
        localStorage.setItem(STORAGE_MIZAN_CATEGORIES_KEY, JSON.stringify(mizanCategories));
        localStorage.setItem(STORAGE_COMPANIES_KEY, JSON.stringify(companies));
        localStorage.setItem(STORAGE_ACTIVE_COMPANY_KEY, activeCompany);
        localStorage.setItem(STORAGE_YEARS_KEY, JSON.stringify(years));
        localStorage.setItem(STORAGE_ACTIVE_YEAR_KEY, String(activeYear));
      } catch (e) {
        console.error('Unload save error:', e);
      }
    };
    window.addEventListener('beforeunload', saveAllToLocalStorage);
    window.addEventListener('pagehide', saveAllToLocalStorage);
    return () => {
      window.removeEventListener('beforeunload', saveAllToLocalStorage);
      window.removeEventListener('pagehide', saveAllToLocalStorage);
    };
  }, [
    invoices,
    masterExcelRows,
    mizanStockItems,
    mizanMovements,
    mizanCategories,
    companies,
    activeCompany,
    years,
    activeYear,
  ]);

  // Company and Year Management Helpers
  const handleAddCompany = (companyName: string) => {
    const trimmed = companyName.trim();
    if (!trimmed) return;
    if (companies.some((c) => turkishEqual(c, trimmed))) {
      showToast(`"${trimmed}" şirketi zaten mevcut.`);
      return;
    }
    setCompanies((prev) => [...prev, trimmed]);
    setActiveCompany(trimmed);
    showToast(`🏢 "${trimmed}" şirketi eklendi ve aktif şirket olarak seçildi.`);
  };

  const handleDeleteCompany = (companyName: string) => {
    if (companies.length <= 1) {
      showToast('En az bir şirket tanımlı olmalıdır.');
      return;
    }
    const filtered = companies.filter((c) => c !== companyName);
    setCompanies(filtered);
    if (activeCompany === companyName) {
      setActiveCompany(filtered[0]);
    }
    showToast(`"${companyName}" şirketi silindi.`);
  };

  const handleRenameCompany = (oldName: string, newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed || trimmed === oldName) return;
    if (companies.some((c) => c !== oldName && turkishEqual(c, trimmed))) {
      showToast(`"${trimmed}" adıyla başka bir şirket zaten mevcut.`);
      return;
    }

    setCompanies((prev) => prev.map((c) => (c === oldName ? trimmed : c)));

    if (activeCompany === oldName) {
      setActiveCompany(trimmed);
    }

    // Move all stock items & movements of oldName to trimmed
    setMizanStockItems((prev) =>
      prev.map((item) => {
        const itemCompany = item.companyName || DEFAULT_COMPANIES[0];
        if (itemCompany === oldName) {
          return { ...item, companyName: trimmed };
        }
        return item;
      })
    );

    setMizanMovements((prev) =>
      prev.map((mov) => {
        const movCompany = mov.companyName || DEFAULT_COMPANIES[0];
        if (movCompany === oldName) {
          return { ...mov, companyName: trimmed };
        }
        return mov;
      })
    );

    showToast(`🏢 "${oldName}" şirket ismi "${trimmed}" olarak değiştirildi.`);
  };

  const handleAddYear = (
    newYear: number,
    transferMode: 'none' | 'balances' | 'definitions_only' = 'none',
    sourceYear?: number
  ) => {
    if (isNaN(newYear) || newYear < 2000 || newYear > 2100) {
      showToast('Geçersiz mali yıl.');
      return;
    }
    if (!years.includes(newYear)) {
      setYears((prev) => [...prev, newYear].sort((a, b) => a - b));
    }
    setActiveYear(newYear);

    if (transferMode !== 'none') {
      handleTransferPreviousYearBalances(transferMode, sourceYear ?? newYear - 1, newYear);
      return;
    }

    showToast(`📅 ${newYear} yılı eklendi ve Mizan ${newYear} yılı için açıldı.`);
  };

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage(null);
    }, 3200);
  };

  const handleAddMizanCategory = (categoryName: string) => {
    const trimmed = categoryName.trim();
    if (!trimmed) return;
    if (mizanCategories.some((c) => turkishEqual(c, trimmed))) {
      showToast(`"${trimmed}" kategorisi zaten mevcut.`);
      return;
    }
    setMizanCategories((prev) => [...prev, trimmed]);
    showToast(`"${trimmed}" kategorisi Mizana eklendi ve tüm fatura işlemlerine tanımlandı.`);
  };

  const handleDeleteMizanCategory = (categoryName: string) => {
    if (mizanCategories.length <= 1) {
      showToast('En az bir kategori tanımlı kalmalıdır.');
      return;
    }

    // Kategori içerisinde stok ürünü mevcutsa silmeye izin verme
    const productsInStock = mizanStockItems.filter((item) =>
      turkishEqual(item.kategori, categoryName)
    );

    if (productsInStock.length > 0) {
      showToast(
        `❌ "${categoryName}" kategorisi silinemez! Bu kategoride ${productsInStock.length} adet kayıtlı stok ürünü bulunmaktadır.`
      );
      return;
    }

    // Fatura kuyruğundaki işlenmemiş kalemlerde bu kategori kullanılıyorsa kontrol et
    const itemsInQueue = invoices.flatMap((inv) =>
      inv.items.filter((it) => turkishEqual(it.kategori, categoryName))
    );
    if (itemsInQueue.length > 0) {
      showToast(
        `❌ "${categoryName}" kategorisi silinemez! Bekleyen faturalarda bu kategoriye ait ${itemsInQueue.length} adet satır bulunmaktadır.`
      );
      return;
    }

    setMizanCategories((prev) => prev.filter((c) => !turkishEqual(c, categoryName)));
    showToast(`🗑️ "${categoryName}" kategorisi başarıyla silindi.`);
  };

  const handleEditMizanCategory = (oldCategoryName: string, newCategoryName: string) => {
    const trimmed = newCategoryName.trim();
    if (!trimmed) return;
    if (trimmed === oldCategoryName) return;
    if (mizanCategories.some((c) => c !== oldCategoryName && turkishEqual(c, trimmed))) {
      showToast(`"${trimmed}" adında başka bir kategori zaten mevcut.`);
      return;
    }

    // 1. Update category in category list
    setMizanCategories((prev) =>
      prev.map((c) => (c === oldCategoryName ? trimmed : c))
    );

    // 2. Update stock items
    setMizanStockItems((prev) =>
      prev.map((item) => {
        if (item.kategori === oldCategoryName) {
          return { ...item, kategori: trimmed };
        }
        return item;
      })
    );

    // 3. Update stock movements
    setMizanMovements((prev) =>
      prev.map((mov) => {
        if (mov.kategori === oldCategoryName) {
          return { ...mov, kategori: trimmed };
        }
        return mov;
      })
    );

    // 4. Update in-queue invoice items
    setInvoices((prev) =>
      prev.map((inv) => ({
        ...inv,
        items: inv.items.map((it) =>
          it.kategori === oldCategoryName ? { ...it, kategori: trimmed } : it
        ),
      }))
    );

    // 5. Update Master Excel rows
    setMasterExcelRows((prev) =>
      prev.map((r) =>
        r.kategori === oldCategoryName ? { ...r, kategori: trimmed } : r
      )
    );

    showToast(`🏷️ "${oldCategoryName}" kategorisi "${trimmed}" olarak güncellendi ve tüm kayıtlara uygulandı.`);
  };

  const applyCloudPayloadToState = useCallback((cloudData: CloudWorkspacePayload) => {
    const mergedCategories = [...(cloudData.mizanCategories || INITIAL_MIZAN_CATEGORIES)];
    if (!mergedCategories.some((c) => turkishEqual(c, 'Muhtelif'))) {
      mergedCategories.push('Muhtelif');
    }
    if (!mergedCategories.some((c) => turkishEqual(c, 'Gün Sonları'))) {
      mergedCategories.push('Gün Sonları');
    }

    const nextCompanies =
      cloudData.companies && cloudData.companies.length > 0
        ? cloudData.companies
        : DEFAULT_COMPANIES;
    const nextActiveCompany = nextCompanies.includes(cloudData.activeCompany)
      ? cloudData.activeCompany
      : nextCompanies[0];

    const nextYears =
      cloudData.years && cloudData.years.length > 0 ? cloudData.years : DEFAULT_YEARS;
    const nextActiveYear = nextYears.includes(cloudData.activeYear)
      ? cloudData.activeYear
      : nextYears[nextYears.length - 1] || 2026;

    const nextStock = (cloudData.mizanStockItems || []).map(sanitizeStockItem);
    const nextMovements = cloudData.mizanMovements || [];
    const nextInvoices = cloudData.invoices || [];

    setCompanies(nextCompanies);
    setActiveCompany(nextActiveCompany);
    setYears(nextYears);
    setActiveYear(nextActiveYear);
    setMizanCategories(mergedCategories);
    setMizanStockItems(nextStock);
    setMizanMovements(nextMovements);
    setInvoices(nextInvoices);
  }, []);

  const hasUnsyncedLocalEdits = useCallback(() => {
    return (
      isUploadingRef.current ||
      pendingUploadTimerRef.current !== null ||
      localDirtyVersionRef.current > lastSyncedVersionRef.current ||
      localStorage.getItem(STORAGE_LOCAL_DIRTY_KEY) === '1'
    );
  }, []);

  // Serialized Cloud Upload Queue (prevents overlapping batch commits & stale cloudMeta overwrites)
  const flushCloudUpload = useCallback(
    async (targetUser: User, options?: { showSuccessToast?: boolean }) => {
      if (pendingUploadTimerRef.current) {
        clearTimeout(pendingUploadTimerRef.current);
        pendingUploadTimerRef.current = null;
      }

      if (isUploadingRef.current) {
        uploadQueuedRef.current = true;
        return;
      }

      isUploadingRef.current = true;
      setSyncStatus('syncing');
      setSyncErrorMessage(null);

      try {
        do {
          uploadQueuedRef.current = false;
          const versionSnapshot = localDirtyVersionRef.current;
          const dataSnapshot = latestWorkspaceRef.current;
          const metaSnapshot = cloudMetaRef.current;

          const nextMeta = await syncWorkspaceDiffToCloud(
            targetUser.uid,
            targetUser,
            dataSnapshot,
            metaSnapshot
          );
          cloudMetaRef.current = nextMeta;
          lastSyncedVersionRef.current = Math.max(
            lastSyncedVersionRef.current,
            versionSnapshot
          );
        } while (
          uploadQueuedRef.current ||
          localDirtyVersionRef.current > lastSyncedVersionRef.current
        );

        localStorage.setItem(STORAGE_CLOUD_SYNCED_UID_KEY, targetUser.uid);
        localStorage.setItem(STORAGE_LOCAL_DIRTY_KEY, '0');
        localStorage.setItem(STORAGE_LOCAL_MODIFIED_AT_KEY, String(Date.now()));
        setSyncStatus('synced');
        setSyncErrorMessage(null);
        if (options?.showSuccessToast) {
          showToast('✅ Tüm verileriniz Google hesabınızla eşitlendi.');
        }
      } catch (err: any) {
        const friendly = extractFriendlyFirestoreError(err);
        console.error('Cloud upload error:', err);
        localStorage.setItem(STORAGE_LOCAL_DIRTY_KEY, '1');
        setSyncStatus(navigator.onLine ? 'error' : 'offline');
        setSyncErrorMessage(friendly);
        showToast(`❌ Google eşitleme hatası: ${friendly}`);
      } finally {
        isUploadingRef.current = false;
      }
    },
    []
  );

  // Conflict-Safe Initial Cloud Handshake (supports both fresh-device pull & unsaved-local push)
  const runCloudHandshake = useCallback(
    async (firebaseUser: User, showSuccessToast = true) => {
      try {
        setSyncStatus('syncing');
        setSyncErrorMessage(null);

        const cloudResult = await fetchUserCloudState(firebaseUser.uid, firebaseUser);
        const localData = latestWorkspaceRef.current;
        const localHasMeaningfulData =
          localData.mizanStockItems.length > 0 ||
          localData.mizanMovements.length > 0 ||
          localData.companies.length > 1;

        const previouslySyncedUid = localStorage.getItem(STORAGE_CLOUD_SYNCED_UID_KEY);
        const localDirty = localStorage.getItem(STORAGE_LOCAL_DIRTY_KEY) === '1';
        const localModifiedAt = Number(localStorage.getItem(STORAGE_LOCAL_MODIFIED_AT_KEY)) || 0;

        // 1. Brand new cloud account -> push local data up
        if (!cloudResult.hasCloudData || !cloudResult.data) {
          const syncedMeta = await syncWorkspaceDiffToCloud(
            firebaseUser.uid,
            firebaseUser,
            localData,
            createEmptyCloudMeta()
          );
          cloudMetaRef.current = syncedMeta;
          lastSyncedVersionRef.current = localDirtyVersionRef.current;
          localStorage.setItem(STORAGE_CLOUD_SYNCED_UID_KEY, firebaseUser.uid);
          localStorage.setItem(STORAGE_LOCAL_DIRTY_KEY, '0');
          localStorage.setItem(STORAGE_LOCAL_MODIFIED_AT_KEY, String(Date.now()));
          setCloudHydratedUid(firebaseUser.uid);
          setSyncStatus('synced');
          if (showSuccessToast) {
            showToast('☁️ Google hesabına bağlanıldı ve verileriniz buluta kaydedildi!');
          }
          return;
        }

        // 2. Local and cloud are already identical
        if (arePayloadsIdentical(firebaseUser.uid, firebaseUser, localData, cloudResult.meta)) {
          cloudMetaRef.current = cloudResult.meta;
          lastSyncedVersionRef.current = localDirtyVersionRef.current;
          localStorage.setItem(STORAGE_CLOUD_SYNCED_UID_KEY, firebaseUser.uid);
          localStorage.setItem(STORAGE_LOCAL_DIRTY_KEY, '0');
          setCloudHydratedUid(firebaseUser.uid);
          setSyncStatus('synced');
          if (showSuccessToast) {
            showToast('☁️ Google hesabınızla verileriniz güncel ve eşit.');
          }
          return;
        }

        // 3. Empty/fresh device (e.g. phone first login) -> pull from cloud
        if (!localHasMeaningfulData && !localDirty) {
          cloudMetaRef.current = cloudResult.meta;
          lastSyncedVersionRef.current = localDirtyVersionRef.current;
          applyCloudPayloadToState(cloudResult.data);
          localStorage.setItem(STORAGE_CLOUD_SYNCED_UID_KEY, firebaseUser.uid);
          localStorage.setItem(STORAGE_LOCAL_DIRTY_KEY, '0');
          localStorage.setItem(
            STORAGE_LOCAL_MODIFIED_AT_KEY,
            String(cloudResult.latestUpdatedAtMs || Date.now())
          );
          setCloudHydratedUid(firebaseUser.uid);
          setSyncStatus('synced');
          if (showSuccessToast) {
            showToast('☁️ Google hesabınızdaki güncel veriler bu cihaza yüklendi!');
          }
          return;
        }

        // 4. Local has unsynced edits (edited offline or closed before upload finished) -> NEVER revert; upload local!
        if (localDirty && (!previouslySyncedUid || previouslySyncedUid === firebaseUser.uid)) {
          const syncedMeta = await syncWorkspaceDiffToCloud(
            firebaseUser.uid,
            firebaseUser,
            localData,
            cloudResult.meta
          );
          cloudMetaRef.current = syncedMeta;
          lastSyncedVersionRef.current = localDirtyVersionRef.current;
          localStorage.setItem(STORAGE_CLOUD_SYNCED_UID_KEY, firebaseUser.uid);
          localStorage.setItem(STORAGE_LOCAL_DIRTY_KEY, '0');
          localStorage.setItem(STORAGE_LOCAL_MODIFIED_AT_KEY, String(Date.now()));
          setCloudHydratedUid(firebaseUser.uid);
          setSyncStatus('synced');
          if (showSuccessToast) {
            showToast('☁️ Son yerel değişiklikleriniz Google hesabınıza kaydedildi!');
          }
          return;
        }

        // 5. Same previously synced account -> compare timestamps so newer device wins
        if (previouslySyncedUid === firebaseUser.uid) {
          if (localModifiedAt > cloudResult.latestUpdatedAtMs + 1500) {
            const syncedMeta = await syncWorkspaceDiffToCloud(
              firebaseUser.uid,
              firebaseUser,
              localData,
              cloudResult.meta
            );
            cloudMetaRef.current = syncedMeta;
            lastSyncedVersionRef.current = localDirtyVersionRef.current;
            localStorage.setItem(STORAGE_LOCAL_DIRTY_KEY, '0');
            localStorage.setItem(STORAGE_LOCAL_MODIFIED_AT_KEY, String(Date.now()));
            setCloudHydratedUid(firebaseUser.uid);
            setSyncStatus('synced');
            if (showSuccessToast) {
              showToast('☁️ Bu cihazdaki daha güncel veriler Google hesabınıza kaydedildi!');
            }
          } else {
            cloudMetaRef.current = cloudResult.meta;
            lastSyncedVersionRef.current = localDirtyVersionRef.current;
            applyCloudPayloadToState(cloudResult.data);
            localStorage.setItem(STORAGE_LOCAL_DIRTY_KEY, '0');
            localStorage.setItem(
              STORAGE_LOCAL_MODIFIED_AT_KEY,
              String(cloudResult.latestUpdatedAtMs || Date.now())
            );
            setCloudHydratedUid(firebaseUser.uid);
            setSyncStatus('synced');
            if (showSuccessToast) {
              showToast('☁️ Diğer cihazdaki güncel veriler Google hesabınızdan alındı!');
            }
          }
          return;
        }

        // 6. Ambiguous first-time link where both cloud and this device hold different data -> ask user safely
        setCloudConflictModal({
          user: firebaseUser,
          cloudData: cloudResult.data,
          cloudMeta: cloudResult.meta,
          localSummaryCount: localData.mizanStockItems.length,
          cloudSummaryCount: cloudResult.data.mizanStockItems.length,
        });
        setSyncStatus('idle');
      } catch (err: any) {
        const friendly = extractFriendlyFirestoreError(err);
        console.error('Initial cloud sync error:', err);
        setSyncStatus(navigator.onLine ? 'error' : 'offline');
        setSyncErrorMessage(friendly);
        showToast(`❌ Bulut eşitleme hatası: ${friendly}`);
      }
    },
    [applyCloudPayloadToState]
  );

  // Auth Readiness & Initial Cloud Handshake
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);

      if (!firebaseUser) {
        if (pendingUploadTimerRef.current) {
          clearTimeout(pendingUploadTimerRef.current);
          pendingUploadTimerRef.current = null;
        }
        cloudMetaRef.current = createEmptyCloudMeta();
        setCloudHydratedUid(null);
        setCloudConflictModal(null);
        setSyncStatus('idle');
        setSyncErrorMessage(null);
        return;
      }

      await runCloudHandshake(firebaseUser, true);
    });

    return () => unsubscribe();
  }, [runCloudHandshake]);

  // Live Cross-Device Cloud Listener (gated on authReady + user + completed handshake)
  useEffect(() => {
    if (!authReady || !user?.uid || cloudHydratedUid !== user.uid) return;

    const unsubscribe = subscribeToUserCloudState(user.uid, user, {
      onWorkspaceUpdate: (ws, wsHash) => {
        if (hasUnsyncedLocalEdits()) return;
        if (wsHash === cloudMetaRef.current.workspaceHash) return;

        cloudMetaRef.current = {
          ...cloudMetaRef.current,
          existsWorkspace: true,
          workspaceHash: wsHash,
        };

        const mergedCategories = [...(ws.mizanCategories || INITIAL_MIZAN_CATEGORIES)];
        if (!mergedCategories.some((c) => turkishEqual(c, 'Muhtelif'))) {
          mergedCategories.push('Muhtelif');
        }
        if (!mergedCategories.some((c) => turkishEqual(c, 'Gün Sonları'))) {
          mergedCategories.push('Gün Sonları');
        }

        setCompanies(ws.companies);
        setActiveCompany(ws.activeCompany);
        setYears(ws.years);
        setActiveYear(ws.activeYear);
        setMizanCategories(mergedCategories);
        localStorage.setItem(STORAGE_LOCAL_MODIFIED_AT_KEY, String(Date.now()));
        setSyncStatus('synced');
      },
      onStockUpdate: (items, hashes) => {
        if (hasUnsyncedLocalEdits()) return;
        if (areMapsEqual(hashes, cloudMetaRef.current.stockHashes)) return;

        cloudMetaRef.current = {
          ...cloudMetaRef.current,
          stockHashes: hashes,
        };
        setMizanStockItems(items);
        localStorage.setItem(STORAGE_LOCAL_MODIFIED_AT_KEY, String(Date.now()));
        setSyncStatus('synced');
      },
      onMovementsUpdate: (movs, hashes) => {
        if (hasUnsyncedLocalEdits()) return;
        if (areMapsEqual(hashes, cloudMetaRef.current.movementHashes)) return;

        cloudMetaRef.current = {
          ...cloudMetaRef.current,
          movementHashes: hashes,
        };
        setMizanMovements(movs);
        localStorage.setItem(STORAGE_LOCAL_MODIFIED_AT_KEY, String(Date.now()));
        setSyncStatus('synced');
      },
      onInvoicesUpdate: (invs, hashes) => {
        if (hasUnsyncedLocalEdits()) return;
        if (areMapsEqual(hashes, cloudMetaRef.current.invoiceHashes)) return;

        cloudMetaRef.current = {
          ...cloudMetaRef.current,
          invoiceHashes: hashes,
        };
        setInvoices(invs);
        localStorage.setItem(STORAGE_LOCAL_MODIFIED_AT_KEY, String(Date.now()));
        setSyncStatus('synced');
      },
      onError: (err) => {
        const friendly = extractFriendlyFirestoreError(err);
        console.error('Live cloud sync listener error:', err);
        setSyncStatus(navigator.onLine ? 'error' : 'offline');
        setSyncErrorMessage(friendly);
      },
    });

    return unsubscribe;
  }, [authReady, user, cloudHydratedUid, hasUnsyncedLocalEdits]);

  // Track Local Changes & Schedule Serialized Diff-Based Cloud Save
  useEffect(() => {
    if (!didMountDataEffectRef.current) {
      didMountDataEffectRef.current = true;
      return;
    }

    const now = Date.now();
    // If signed in and hydrated, compare hashes against cloudMetaRef so remote snapshots never trigger uploads
    if (authReady && user?.uid && cloudHydratedUid === user.uid) {
      if (arePayloadsIdentical(user.uid, user, latestWorkspaceRef.current, cloudMetaRef.current)) {
        return;
      }

      localDirtyVersionRef.current += 1;
      localStorage.setItem(STORAGE_LOCAL_MODIFIED_AT_KEY, String(now));
      localStorage.setItem(STORAGE_LOCAL_DIRTY_KEY, '1');
      setSyncStatus('syncing');

      if (pendingUploadTimerRef.current) {
        clearTimeout(pendingUploadTimerRef.current);
      }
      pendingUploadTimerRef.current = setTimeout(() => {
        pendingUploadTimerRef.current = null;
        void flushCloudUpload(user);
      }, 450);

      return () => {
        if (pendingUploadTimerRef.current) {
          clearTimeout(pendingUploadTimerRef.current);
          pendingUploadTimerRef.current = null;
        }
      };
    }

    // Even before login / while handshake runs, record local modification time & dirty state
    localDirtyVersionRef.current += 1;
    localStorage.setItem(STORAGE_LOCAL_MODIFIED_AT_KEY, String(now));
    localStorage.setItem(STORAGE_LOCAL_DIRTY_KEY, '1');
  }, [
    authReady,
    user,
    cloudHydratedUid,
    companies,
    activeCompany,
    years,
    activeYear,
    mizanCategories,
    mizanStockItems,
    mizanMovements,
    invoices,
    flushCloudUpload,
  ]);

  // Flush immediately when hiding tab or regaining internet connection
  useEffect(() => {
    if (!authReady || !user?.uid) return;

    const handleVisibilityChange = () => {
      if (
        document.visibilityState === 'hidden' &&
        cloudHydratedUid === user.uid &&
        hasUnsyncedLocalEdits()
      ) {
        void flushCloudUpload(user);
      }
    };

    const handleOnline = () => {
      if (cloudHydratedUid !== user.uid) {
        void runCloudHandshake(user, false);
      } else if (hasUnsyncedLocalEdits()) {
        void flushCloudUpload(user, false);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
    };
  }, [authReady, user, cloudHydratedUid, flushCloudUpload, runCloudHandshake, hasUnsyncedLocalEdits]);

  const handleGoogleSignIn = async () => {
    try {
      const signedInUser = await signInWithGoogle();
      if (!signedInUser) return;
      showToast(`👋 Hoş geldiniz, ${signedInUser.displayName || signedInUser.email}`);
    } catch (err: any) {
      showToast(`❌ ${err?.message || 'Google girişi başarısız oldu.'}`);
    }
  };

  const handleGoogleSignOut = async () => {
    try {
      localStorage.removeItem(STORAGE_CLOUD_SYNCED_UID_KEY);
      await signOutGoogle();
      showToast('Google hesabından çıkış yapıldı. Verileriniz bu cihazda yerel olarak korunuyor.');
    } catch (err: any) {
      showToast(`❌ Çıkış yapılırken hata: ${err?.message || 'Bilinmeyen hata'}`);
    }
  };

  const handleManualSyncNow = async () => {
    if (!user) return;
    if (cloudHydratedUid !== user.uid) {
      await runCloudHandshake(user, true);
      return;
    }
    await flushCloudUpload(user, true);
  };

  const handleResolveConflictUseCloud = () => {
    if (!cloudConflictModal) return;
    cloudMetaRef.current = cloudConflictModal.cloudMeta;
    lastSyncedVersionRef.current = localDirtyVersionRef.current;
    applyCloudPayloadToState(cloudConflictModal.cloudData);
    localStorage.setItem(STORAGE_CLOUD_SYNCED_UID_KEY, cloudConflictModal.user.uid);
    localStorage.setItem(STORAGE_LOCAL_DIRTY_KEY, '0');
    localStorage.setItem(STORAGE_LOCAL_MODIFIED_AT_KEY, String(Date.now()));
    setCloudHydratedUid(cloudConflictModal.user.uid);
    setCloudConflictModal(null);
    setSyncStatus('synced');
    setSyncErrorMessage(null);
    showToast('☁️ Google hesabınızdaki veriler bu cihaza başarıyla yüklendi!');
  };

  const handleResolveConflictKeepLocal = async () => {
    if (!cloudConflictModal) return;
    const { user: targetUser, cloudMeta } = cloudConflictModal;
    setCloudConflictModal(null);
    try {
      setSyncStatus('syncing');
      setSyncErrorMessage(null);
      const nextMeta = await syncWorkspaceDiffToCloud(
        targetUser.uid,
        targetUser,
        latestWorkspaceRef.current,
        cloudMeta
      );
      cloudMetaRef.current = nextMeta;
      lastSyncedVersionRef.current = localDirtyVersionRef.current;
      localStorage.setItem(STORAGE_CLOUD_SYNCED_UID_KEY, targetUser.uid);
      localStorage.setItem(STORAGE_LOCAL_DIRTY_KEY, '0');
      localStorage.setItem(STORAGE_LOCAL_MODIFIED_AT_KEY, String(Date.now()));
      setCloudHydratedUid(targetUser.uid);
      setSyncStatus('synced');
      showToast('☁️ Bu cihazdaki veriler Google hesabınıza kaydedildi!');
    } catch (err: any) {
      const friendly = extractFriendlyFirestoreError(err);
      console.error('Conflict local upload error:', err);
      setSyncStatus('error');
      setSyncErrorMessage(friendly);
      showToast(`❌ Yükleme hatası: ${friendly}`);
    }
  };

  // Active company and active year filtered Mizan Stock Items & Movements
  const activeCompanyStockItems = useMemo(() => {
    return mizanStockItems.filter((st) => {
      const c = st.companyName || DEFAULT_COMPANIES[0];
      const y = st.year || 2026;
      return c === activeCompany && y === activeYear;
    });
  }, [mizanStockItems, activeCompany, activeYear]);

  const activeCompanyMovements = useMemo(() => {
    return mizanMovements.filter((mov) => {
      const c = mov.companyName || DEFAULT_COMPANIES[0];
      const y = mov.year || 2026;
      return c === activeCompany && y === activeYear;
    });
  }, [mizanMovements, activeCompany, activeYear]);

  // Transfer previous year stock balances OR only stock names, units, and categories to target year
  const handleTransferPreviousYearBalances = (
    mode: 'balances' | 'definitions_only' = 'balances',
    customSourceYear?: number,
    customTargetYear?: number
  ) => {
    const targetYear = customTargetYear ?? activeYear;
    const prevYear = customSourceYear ?? targetYear - 1;
    const prevYearItems = mizanStockItems.filter((st) => {
      const c = st.companyName || DEFAULT_COMPANIES[0];
      const y = st.year || 2026;
      if (c !== activeCompany || y !== prevYear) return false;
      return mode === 'definitions_only' ? true : st.kalanMiktar > 0;
    });

    if (prevYearItems.length === 0) {
      showToast(
        mode === 'definitions_only'
          ? `${prevYear} yılına ait aktarılacak stok kartı bulunamadı.`
          : `${prevYear} yılına ait aktarılacak pozitif stok bakiyesi bulunamadı.`
      );
      return;
    }

    const today = `${targetYear}-01-01`;
    const newMovements: MizanMovement[] = [];
    const getStockKey = (uAdi: string, brm: string) =>
      `${toTurkishLower(uAdi || '').trim()}_${toTurkishLower(brm || 'Adet').trim()}`;

    // Ensure all transferred categories exist in mizanCategories
    const categoriesToEnsure: string[] = Array.from(
      new Set<string>(
        prevYearItems
          .map((item) => (item.kategori || '').trim())
          .filter((cat) => cat.length > 0)
      )
    );
    if (categoriesToEnsure.length > 0) {
      setMizanCategories((prev) => {
        const next = [...prev];
        let changed = false;
        categoriesToEnsure.forEach((cat) => {
          if (!next.some((existing) => turkishEqual(existing, cat))) {
            next.push(cat);
            changed = true;
          }
        });
        return changed ? next : prev;
      });
    }

    if (mode === 'definitions_only') {
      const existingKeys = new Set<string>(
        mizanStockItems
          .filter((st) => {
            const c = st.companyName || DEFAULT_COMPANIES[0];
            const y = st.year || 2026;
            return c === activeCompany && y === targetYear;
          })
          .map((st) => getStockKey(st.urunAdi, st.birim))
      );

      const newItemsToAdd: MizanStockItem[] = [];
      const seenKeys = new Set<string>();

      prevYearItems.forEach((item, idx) => {
        const key = getStockKey(item.urunAdi, item.birim);
        if (seenKeys.has(key) || existingKeys.has(key)) return;
        seenKeys.add(key);

        const kdv = Number.isFinite(Number(item.kdvOrani)) ? Number(item.kdvOrani) : 20;
        newItemsToAdd.push({
          id: `stock-${Date.now()}-${idx}-${Math.random().toString(36).substr(2, 5)}`,
          companyName: activeCompany,
          year: targetYear,
          urunAdi: item.urunAdi,
          kategori: item.kategori || mizanCategories[0] || 'Diğer',
          birim: item.birim || 'Adet',
          toplamGiris: 0,
          toplamCikis: 0,
          kalanMiktar: 0,
          ortalamaBirimFiyat: 0,
          kdvOrani: kdv,
          toplamDeger: 0,
          toplamKdvTutari: 0,
          toplamKdvDahilDeger: 0,
          sonIslemTarihi: today,
          hareketSayisi: 0,
        });
      });

      if (newItemsToAdd.length === 0) {
        showToast(
          `${prevYear} yılındaki tüm stok isimleri ve kategorileri ${targetYear} yılında zaten mevcut.`
        );
      } else {
        setMizanStockItems((prevStock) => {
          const targetKeys = new Set<string>(
            prevStock
              .filter((st) => {
                const c = st.companyName || DEFAULT_COMPANIES[0];
                const y = st.year || 2026;
                return c === activeCompany && y === targetYear;
              })
              .map((st) => getStockKey(st.urunAdi, st.birim))
          );
          const uniqueToAppend = newItemsToAdd.filter(
            (st) => !targetKeys.has(getStockKey(st.urunAdi, st.birim))
          );
          return [...prevStock, ...uniqueToAppend];
        });
        showToast(
          `✅ ${prevYear} yılından ${newItemsToAdd.length} ürünün adı, birimi ve kategorisi bakiyesiz (0) olarak ${targetYear} yılına devredildi!`
        );
      }
      return;
    }

    setMizanStockItems((prevStock) => {
      // Keep other companies / years
      const otherStock = prevStock.filter((st) => {
        const c = st.companyName || DEFAULT_COMPANIES[0];
        const y = st.year || 2026;
        return !(c === activeCompany && y === targetYear);
      });

      const activeStock = prevStock.filter((st) => {
        const c = st.companyName || DEFAULT_COMPANIES[0];
        const y = st.year || 2026;
        return c === activeCompany && y === targetYear;
      });

      const stockMap = new Map<string, MizanStockItem>();
      activeStock.forEach((st) => stockMap.set(getStockKey(st.urunAdi, st.birim), { ...st }));

      prevYearItems.forEach((item) => {
        const key = getStockKey(item.urunAdi, item.birim);
        const miktar = item.kalanMiktar;
        const fiyat = item.ortalamaBirimFiyat;
        const tutar = miktar * fiyat;
        const kdv = Number(item.kdvOrani) || 20;
        const kdvTutari = (tutar * kdv) / 100;

        newMovements.push({
          id: `mov-devir-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
          companyName: activeCompany,
          year: targetYear,
          tarih: today,
          islemTipi: 'giris',
          urunAdi: item.urunAdi,
          kategori: item.kategori,
          miktar: miktar,
          birim: item.birim,
          birimFiyat: fiyat,
          kdvOrani: kdv,
          kdvTutari: kdvTutari,
          toplamTutar: tutar,
          faturaNo: `${prevYear} Yılı Devir Bakiyesi`,
        });

        if (stockMap.has(key)) {
          const stItem = stockMap.get(key)!;
          stItem.toplamGiris += miktar;
          stItem.kalanMiktar = stItem.toplamGiris - stItem.toplamCikis;
          stItem.kdvOrani = kdv;
          stItem.toplamDeger = stItem.kalanMiktar * stItem.ortalamaBirimFiyat;
          stItem.toplamKdvTutari = (stItem.toplamDeger * kdv) / 100;
          stItem.toplamKdvDahilDeger = stItem.toplamDeger + stItem.toplamKdvTutari;
          stItem.hareketSayisi += 1;
        } else {
          stockMap.set(key, {
            id: `stock-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
            companyName: activeCompany,
            year: targetYear,
            urunAdi: item.urunAdi,
            kategori: item.kategori,
            birim: item.birim,
            toplamGiris: miktar,
            toplamCikis: 0,
            kalanMiktar: miktar,
            ortalamaBirimFiyat: fiyat,
            kdvOrani: kdv,
            toplamDeger: tutar,
            toplamKdvTutari: kdvTutari,
            toplamKdvDahilDeger: tutar + kdvTutari,
            sonIslemTarihi: today,
            hareketSayisi: 1,
          });
        }
      });

      return [...otherStock, ...Array.from(stockMap.values())];
    });

    setMizanMovements((prev) => [...newMovements, ...prev]);
    showToast(`✅ ${prevYear} yılından ${prevYearItems.length} ürünün devir bakiyesi ${targetYear} yılına başarıyla aktarıldı!`);
  };

  // 🌟 MİZANA STOK EKLE (+) ACTION
  const handleAddToMizan = (rowsToAdd: MasterExcelRow[]) => {
    if (rowsToAdd.length === 0) return;

    const today = new Date().toISOString().slice(0, 10);
    const newMovements: MizanMovement[] = [];

    const getStockKey = (uAdi: string, brm: string) =>
      `${toTurkishLower(uAdi || '').trim()}_${toTurkishLower(brm || 'Adet').trim()}`;

    setMizanStockItems((prevStock) => {
      // Keep items from other companies / years
      const otherStock = prevStock.filter((st) => {
        const c = st.companyName || DEFAULT_COMPANIES[0];
        const y = st.year || 2026;
        return !(c === activeCompany && y === activeYear);
      });

      const activeStock = prevStock.filter((st) => {
        const c = st.companyName || DEFAULT_COMPANIES[0];
        const y = st.year || 2026;
        return c === activeCompany && y === activeYear;
      });

      const stockMap = new Map<string, MizanStockItem>();
      activeStock.forEach((st) => stockMap.set(getStockKey(st.urunAdi, st.birim), { ...st }));

      rowsToAdd.forEach((row) => {
        const uAdi = row.urunAdi || '';
        const brm = row.birim || 'Adet';
        let key = getStockKey(uAdi, brm);
        const miktar = Number(row.miktar) || 0;
        const fiyat = Number(row.fiyat) || 0;
        const kdv = row.kdvOrani !== undefined && row.kdvOrani !== null ? Number(row.kdvOrani) : 20;
        const tutar = miktar * fiyat;
        const kdvTutari = (tutar * kdv) / 100;

        let rowCat = row.kategori;
        const mizanMatch = findMizanStockMatch(uAdi, Array.from(stockMap.values()));
        if (mizanMatch) {
          if (mizanMatch.kategori) {
            rowCat = mizanMatch.kategori;
          }
          const matchKey = getStockKey(mizanMatch.urunAdi, mizanMatch.birim);
          if (stockMap.has(matchKey)) {
            key = matchKey;
          }
        } else if (!rowCat || rowCat.trim() === '' || rowCat === 'Genel Gider' || rowCat === 'Diğer') {
          rowCat = inferCategoryForProduct(uAdi, mizanCategories, Array.from(stockMap.values()));
        }

        newMovements.push({
          id: `mov-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
          companyName: activeCompany,
          year: activeYear,
          tarih: today,
          islemTipi: 'giris',
          urunAdi: uAdi,
          kategori: rowCat,
          miktar: miktar,
          birim: brm,
          birimFiyat: fiyat,
          kdvOrani: kdv,
          kdvTutari: kdvTutari,
          toplamTutar: tutar,
          faturaNo: row.sourceInvoiceNo || 'Fatura Girişi',
        });

        if (stockMap.has(key)) {
          const item = stockMap.get(key)!;
          const newAvgPrice = calculateWeightedAverageCost(
            item.kalanMiktar,
            item.ortalamaBirimFiyat,
            miktar,
            fiyat
          );
          item.toplamGiris += miktar;
          item.kalanMiktar = item.toplamGiris - item.toplamCikis;
          if (!item.kategori || item.kategori === 'Genel Gider' || item.kategori === 'Diğer') {
            item.kategori = rowCat;
          }
          item.ortalamaBirimFiyat = newAvgPrice;
          item.kdvOrani = kdv;
          const values = calculateMizanItemValues(item.kalanMiktar, item.ortalamaBirimFiyat, kdv);
          item.toplamDeger = values.toplamDeger;
          item.toplamKdvTutari = values.toplamKdvTutari;
          item.toplamKdvDahilDeger = values.toplamKdvDahilDeger;
          item.sonIslemTarihi = today;
          item.hareketSayisi += 1;
        } else {
          const values = calculateMizanItemValues(miktar, fiyat, kdv);
          stockMap.set(key, {
            id: `stock-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
            companyName: activeCompany,
            year: activeYear,
            urunAdi: uAdi,
            kategori: rowCat,
            birim: brm,
            toplamGiris: miktar,
            toplamCikis: 0,
            kalanMiktar: miktar,
            ortalamaBirimFiyat: fiyat,
            kdvOrani: kdv,
            toplamDeger: values.toplamDeger,
            toplamKdvTutari: values.toplamKdvTutari,
            toplamKdvDahilDeger: values.toplamKdvDahilDeger,
            sonIslemTarihi: today,
            hareketSayisi: 1,
          });
        }
      });

      return [...otherStock, ...Array.from(stockMap.values())];
    });

    setMizanMovements((prev) => [...newMovements, ...prev]);
    showToast(`✅ ${rowsToAdd.length} kalem ürün ${activeCompany} (${activeYear}) Mizanına Stok Girişi (+) olarak eklendi!`);
  };

  // 🌟 MİZANA STOK DÜŞÜR (-) ACTION
  const handleDeductFromMizan = (rowsToDeduct: MasterExcelRow[]) => {
    if (rowsToDeduct.length === 0) return;

    const today = new Date().toISOString().slice(0, 10);
    const newMovements: MizanMovement[] = [];

    const getStockKey = (uAdi: string, brm: string) =>
      `${toTurkishLower(uAdi || '').trim()}_${toTurkishLower(brm || 'Adet').trim()}`;

    setMizanStockItems((prevStock) => {
      const otherStock = prevStock.filter((st) => {
        const c = st.companyName || DEFAULT_COMPANIES[0];
        const y = st.year || 2026;
        return !(c === activeCompany && y === activeYear);
      });

      const activeStock = prevStock.filter((st) => {
        const c = st.companyName || DEFAULT_COMPANIES[0];
        const y = st.year || 2026;
        return c === activeCompany && y === activeYear;
      });

      const stockMap = new Map<string, MizanStockItem>();
      activeStock.forEach((st) => stockMap.set(getStockKey(st.urunAdi, st.birim), { ...st }));

      rowsToDeduct.forEach((row) => {
        const uAdi = row.urunAdi || '';
        const brm = row.birim || 'Adet';
        let key = getStockKey(uAdi, brm);
        const miktar = Number(row.miktar) || 0;
        const fiyat = Number(row.fiyat) || 0;
        const kdv = row.kdvOrani !== undefined && row.kdvOrani !== null ? Number(row.kdvOrani) : 20;
        const tutar = miktar * fiyat;
        const kdvTutari = (tutar * kdv) / 100;

        let rowCat = row.kategori;
        const mizanMatch = findMizanStockMatch(uAdi, Array.from(stockMap.values()));
        if (mizanMatch) {
          if (mizanMatch.kategori) {
            rowCat = mizanMatch.kategori;
          }
          const matchKey = getStockKey(mizanMatch.urunAdi, mizanMatch.birim);
          if (stockMap.has(matchKey)) {
            key = matchKey;
          }
        } else if (!rowCat || rowCat.trim() === '' || rowCat === 'Genel Gider' || rowCat === 'Diğer') {
          rowCat = inferCategoryForProduct(uAdi, mizanCategories, Array.from(stockMap.values()));
        }

        newMovements.push({
          id: `mov-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
          companyName: activeCompany,
          year: activeYear,
          tarih: today,
          islemTipi: 'cikis',
          urunAdi: uAdi,
          kategori: rowCat,
          miktar: miktar,
          birim: brm,
          birimFiyat: fiyat,
          kdvOrani: kdv,
          kdvTutari: kdvTutari,
          toplamTutar: tutar,
          faturaNo: row.sourceInvoiceNo || 'Çıkış / Satış',
        });

        if (stockMap.has(key)) {
          const item = stockMap.get(key)!;
          item.toplamCikis += miktar;
          item.kalanMiktar = item.toplamGiris - item.toplamCikis;
          if (fiyat !== 0 && item.ortalamaBirimFiyat === 0) {
            item.ortalamaBirimFiyat = fiyat;
          }
          item.kdvOrani = kdv;
          const values = calculateMizanItemValues(item.kalanMiktar, item.ortalamaBirimFiyat, kdv);
          item.toplamDeger = values.toplamDeger;
          item.toplamKdvTutari = values.toplamKdvTutari;
          item.toplamKdvDahilDeger = values.toplamKdvDahilDeger;
          item.sonIslemTarihi = today;
          item.hareketSayisi += 1;
        } else {
          // If not in stock yet, record negative stock balance
          const values = calculateMizanItemValues(-miktar, fiyat, kdv);
          stockMap.set(key, {
            id: `stock-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
            companyName: activeCompany,
            year: activeYear,
            urunAdi: uAdi,
            kategori: rowCat,
            birim: brm,
            toplamGiris: 0,
            toplamCikis: miktar,
            kalanMiktar: -miktar,
            ortalamaBirimFiyat: fiyat,
            kdvOrani: kdv,
            toplamDeger: values.toplamDeger,
            toplamKdvTutari: values.toplamKdvTutari,
            toplamKdvDahilDeger: values.toplamKdvDahilDeger,
            sonIslemTarihi: today,
            hareketSayisi: 1,
          });
        }
      });

      return [...otherStock, ...Array.from(stockMap.values())];
    });

    setMizanMovements((prev) => [...newMovements, ...prev]);
    showToast(`🔻 ${rowsToDeduct.length} kalem ürün ${activeCompany} (${activeYear}) Mizanından düşürüldü!`);
  };

  // Manual stock movement from Mizan view
  const handleAddManualMovement = (mov: Omit<MizanMovement, 'id' | 'tarih' | 'toplamTutar'>) => {
    const today = new Date().toISOString().slice(0, 10);
    const tutar = mov.miktar * mov.birimFiyat;
    const kdv = mov.kdvOrani !== undefined && mov.kdvOrani !== null ? Number(mov.kdvOrani) : 20;
    const kdvTutari = (tutar * kdv) / 100;

    const newMov: MizanMovement = {
      ...mov,
      id: `mov-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      companyName: activeCompany,
      year: activeYear,
      tarih: today,
      kdvOrani: kdv,
      kdvTutari: kdvTutari,
      toplamTutar: tutar,
    };

    setMizanMovements((prev) => [newMov, ...prev]);

    const getStockKey = (uAdi: string, brm: string) =>
      `${toTurkishLower(uAdi || '').trim()}_${toTurkishLower(brm || 'Adet').trim()}`;

    setMizanStockItems((prevStock) => {
      const otherStock = prevStock.filter((st) => {
        const c = st.companyName || DEFAULT_COMPANIES[0];
        const y = st.year || 2026;
        return !(c === activeCompany && y === activeYear);
      });

      const activeStock = prevStock.filter((st) => {
        const c = st.companyName || DEFAULT_COMPANIES[0];
        const y = st.year || 2026;
        return c === activeCompany && y === activeYear;
      });

      const stockMap = new Map<string, MizanStockItem>();
      activeStock.forEach((st) => stockMap.set(getStockKey(st.urunAdi, st.birim), { ...st }));

      const key = getStockKey(mov.urunAdi, mov.birim);
      if (stockMap.has(key)) {
        const item = stockMap.get(key)!;
        if (mov.kategori) {
          item.kategori = mov.kategori;
        }
        if (mov.islemTipi === 'giris') {
          const newAvg = calculateWeightedAverageCost(
            item.kalanMiktar,
            item.ortalamaBirimFiyat,
            mov.miktar,
            mov.birimFiyat
          );
          item.toplamGiris += mov.miktar;
          item.ortalamaBirimFiyat = newAvg;
        } else {
          item.toplamCikis += mov.miktar;
          if (mov.birimFiyat > 0 && item.ortalamaBirimFiyat === 0) {
            item.ortalamaBirimFiyat = mov.birimFiyat;
          }
        }
        item.kdvOrani = kdv;
        item.kalanMiktar = item.toplamGiris - item.toplamCikis;
        const values = calculateMizanItemValues(item.kalanMiktar, item.ortalamaBirimFiyat, kdv);
        item.toplamDeger = values.toplamDeger;
        item.toplamKdvTutari = values.toplamKdvTutari;
        item.toplamKdvDahilDeger = values.toplamKdvDahilDeger;
        item.sonIslemTarihi = today;
        item.hareketSayisi += 1;
      } else {
        const isGiris = mov.islemTipi === 'giris';
        const qty = isGiris ? mov.miktar : -mov.miktar;
        const values = calculateMizanItemValues(qty, mov.birimFiyat, kdv);
        stockMap.set(key, {
          id: `stock-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
          companyName: activeCompany,
          year: activeYear,
          urunAdi: mov.urunAdi,
          kategori: mov.kategori,
          birim: mov.birim,
          toplamGiris: isGiris ? mov.miktar : 0,
          toplamCikis: isGiris ? 0 : mov.miktar,
          kalanMiktar: qty,
          ortalamaBirimFiyat: mov.birimFiyat,
          kdvOrani: kdv,
          toplamDeger: values.toplamDeger,
          toplamKdvTutari: values.toplamKdvTutari,
          toplamKdvDahilDeger: values.toplamKdvDahilDeger,
          sonIslemTarihi: today,
          hareketSayisi: 1,
        });
      }

      return [...otherStock, ...Array.from(stockMap.values())];
    });

    showToast(`Manuel stok hareketi ${activeCompany} (${activeYear}) Mizanına kaydedildi.`);
  };

  // GÜN SONLARI kategorisine özel toplu gün sonu satış/Z raporu girişi
  const handleBulkAddGunSonuEntries = (
    categoryName: string,
    entries: {
      tarih: string;
      kdvDahil: number;
      kdvOrani: number;
      belgeNo?: string;
    }[],
    groupingMode: 'consolidated' | 'per_date' = 'consolidated'
  ) => {
    if (!entries || entries.length === 0) return;

    const validEntries = entries.filter((e) => Number(e.kdvDahil) > 0 && e.tarih);

    if (validEntries.length === 0) {
      showToast('Lütfen en az bir geçerli tarih ve KDV dahil tutar giriniz.');
      return;
    }

    let totalGrossEntered = 0;
    let totalNetDeducted = 0;
    const newMovements: MizanMovement[] = [];

    validEntries.forEach((entry, idx) => {
      const gross = Number(entry.kdvDahil);
      const rate = Number(entry.kdvOrani) ?? 20;
      // KDV Hariç Matrah = KDV Dahil / (1 + KDV/100)
      const net = Number((gross / (1 + rate / 100)).toFixed(2));
      const kdvTutari = Number((gross - net).toFixed(2));

      totalGrossEntered += gross;
      totalNetDeducted += net;

      const urunAdi =
        groupingMode === 'per_date'
          ? `Gün Sonu Satışı (${entry.tarih})`
          : `Gün Sonu Satışları (%${rate} KDV)`;

      newMovements.push({
        id: `mov-gs-${Date.now()}-${idx}-${Math.random().toString(36).substr(2, 4)}`,
        companyName: activeCompany,
        year: activeYear,
        tarih: entry.tarih,
        islemTipi: 'cikis', // Çıkış: Toplam Mizanı düşürür, eksiye çeker
        urunAdi,
        kategori: categoryName,
        miktar: net,
        birim: 'TL',
        birimFiyat: 1,
        kdvOrani: rate,
        kdvTutari,
        toplamTutar: net,
        faturaNo: entry.belgeNo?.trim() || `Z Raporu (${entry.tarih})`,
      });
    });

    // 1. Hareketleri ekle
    setMizanMovements((prev) => [...newMovements, ...prev]);

    // 2. Mizan stoklarını çıkış olarak güncelle
    const getStockKey = (uAdi: string, brm: string) =>
      `${toTurkishLower(uAdi || '').trim()}_${toTurkishLower(brm || 'TL').trim()}`;

    setMizanStockItems((prevStock) => {
      const otherStock = prevStock.filter((st) => {
        const c = st.companyName || DEFAULT_COMPANIES[0];
        const y = st.year || 2026;
        return !(c === activeCompany && y === activeYear);
      });

      const activeStock = prevStock.filter((st) => {
        const c = st.companyName || DEFAULT_COMPANIES[0];
        const y = st.year || 2026;
        return c === activeCompany && y === activeYear;
      });

      const stockMap = new Map<string, MizanStockItem>();
      activeStock.forEach((st) => stockMap.set(getStockKey(st.urunAdi, st.birim), { ...st }));

      newMovements.forEach((mov) => {
        const key = getStockKey(mov.urunAdi, mov.birim);
        if (stockMap.has(key)) {
          const item = stockMap.get(key)!;
          item.toplamCikis += mov.miktar;
          item.kalanMiktar = item.toplamGiris - item.toplamCikis;
          item.ortalamaBirimFiyat = 1;
          item.kdvOrani = mov.kdvOrani;
          const values = calculateMizanItemValues(item.kalanMiktar, 1, mov.kdvOrani ?? 20);
          item.toplamDeger = values.toplamDeger;
          item.toplamKdvTutari = values.toplamKdvTutari;
          item.toplamKdvDahilDeger = values.toplamKdvDahilDeger;
          item.sonIslemTarihi = mov.tarih;
          item.hareketSayisi += 1;
        } else {
          // Henüz stok kaydı yoksa eksi bakiye ile oluşturulur
          const qty = -mov.miktar;
          const values = calculateMizanItemValues(qty, 1, mov.kdvOrani ?? 20);
          stockMap.set(key, {
            id: `stock-gs-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
            companyName: activeCompany,
            year: activeYear,
            urunAdi: mov.urunAdi,
            kategori: categoryName,
            birim: 'TL',
            toplamGiris: 0,
            toplamCikis: mov.miktar,
            kalanMiktar: qty,
            ortalamaBirimFiyat: 1,
            kdvOrani: mov.kdvOrani,
            toplamDeger: values.toplamDeger,
            toplamKdvTutari: values.toplamKdvTutari,
            toplamKdvDahilDeger: values.toplamKdvDahilDeger,
            sonIslemTarihi: mov.tarih,
            hareketSayisi: 1,
          });
        }
      });

      return [...otherStock, ...Array.from(stockMap.values())];
    });

    showToast(
      `✅ ${validEntries.length} adet Gün Sonu kaydı işlendi: KDV Dahil: ${formatCurrency(totalGrossEntered)} ➔ Mizandan Düşülen Net Matrah: -${formatCurrency(totalNetDeducted)}`
    );
  };

  const handleClearMizan = () => {
    // Only clear for activeCompany and activeYear
    setMizanStockItems((prev) =>
      prev.filter((st) => {
        const c = st.companyName || DEFAULT_COMPANIES[0];
        const y = st.year || 2026;
        return !(c === activeCompany && y === activeYear);
      })
    );
    setMizanMovements((prev) =>
      prev.filter((mov) => {
        const c = mov.companyName || DEFAULT_COMPANIES[0];
        const y = mov.year || 2026;
        return !(c === activeCompany && y === activeYear);
      })
    );
    showToast(`${activeCompany} şirketi ${activeYear} yılı mizanı sıfırlandı.`);
  };

  // Mizan stoklarını ve hareketlerini sıfırdan denetleyip kuruş hassasiyetinde yeniden hesaplama
  const handleAuditAndRecalculateMizan = () => {
    const result = auditAndRecalculateStockFromMovements(
      mizanStockItems,
      mizanMovements,
      activeCompany,
      activeYear
    );
    setMizanStockItems(result.recalculatedStock);
    showToast(
      `⚖️ ${activeCompany} (${activeYear}) Mizanı denetlendi: ${result.itemCount} stok kalemi doğrulandı (Net: ₺${result.totalMatrah.toLocaleString('tr-TR', { minimumFractionDigits: 2 })}, KDV: ₺${result.totalKdv.toLocaleString('tr-TR', { minimumFractionDigits: 2 })}, Brüt: ₺${result.totalBrut.toLocaleString('tr-TR', { minimumFractionDigits: 2 })})`
    );
  };

  const handleIssueInvoiceFromMizan = (newInvoice: ProcessedInvoice, deductedRows: MasterExcelRow[]) => {
    setInvoices((prev) => [newInvoice, ...prev]);
    if (deductedRows.length > 0) {
      handleDeductFromMizan(deductedRows);
    }
    showToast(`✅ Satış faturası kesildi (${newInvoice.metadata.faturaNo}) ve stoktan düşüldü!`);
  };

  const handleDeleteMizanStockItem = (id: string) => {
    setMizanStockItems((prev) => prev.filter((i) => i.id !== id));
    showToast('Stok kaydı kaldırıldı.');
  };

  const handleUpdateMizanStockItem = (id: string, updatedFields: Partial<MizanStockItem>) => {
    const today = new Date().toISOString().slice(0, 10);
    setMizanStockItems((prev) =>
      prev.map((item) => {
        if (item.id === id) {
          const updated = { ...item, ...updatedFields };
          const prevKalan = Number.isFinite(Number(item.kalanMiktar))
            ? Number(item.kalanMiktar)
            : 0;
          const kMiktar =
            updatedFields.kalanMiktar !== undefined &&
            Number.isFinite(Number(updatedFields.kalanMiktar))
              ? Number(updatedFields.kalanMiktar)
              : prevKalan;
          const oFiyat =
            updatedFields.ortalamaBirimFiyat !== undefined &&
            Number.isFinite(Number(updatedFields.ortalamaBirimFiyat))
              ? Number(updatedFields.ortalamaBirimFiyat)
              : Number(item.ortalamaBirimFiyat) || 0;
          const kdv =
            updatedFields.kdvOrani !== undefined &&
            Number.isFinite(Number(updatedFields.kdvOrani))
              ? Number(updatedFields.kdvOrani)
              : item.kdvOrani ?? 20;

          // Keep toplamGiris - toplamCikis strictly synchronized with the edited kalanMiktar
          let nextGiris = Number.isFinite(Number(item.toplamGiris))
            ? Number(item.toplamGiris)
            : 0;
          let nextCikis = Number.isFinite(Number(item.toplamCikis))
            ? Number(item.toplamCikis)
            : 0;
          const delta = kMiktar - prevKalan;
          if (Math.abs(delta) > 1e-6) {
            if (delta > 0) {
              nextGiris = Number((nextGiris + delta).toFixed(4));
            } else {
              nextCikis = Number((nextCikis + Math.abs(delta)).toFixed(4));
            }
          } else {
            const imbalance = kMiktar - (nextGiris - nextCikis);
            if (Math.abs(imbalance) > 1e-6) {
              if (imbalance > 0) {
                nextGiris = Number((nextGiris + imbalance).toFixed(4));
              } else {
                nextCikis = Number((nextCikis + Math.abs(imbalance)).toFixed(4));
              }
            }
          }

          updated.toplamGiris = nextGiris;
          updated.toplamCikis = nextCikis;
          updated.kalanMiktar = kMiktar;
          updated.ortalamaBirimFiyat = oFiyat;
          updated.kdvOrani = kdv;
          updated.sonIslemTarihi = today;
          const values = calculateMizanItemValues(kMiktar, oFiyat, kdv);
          updated.toplamDeger = values.toplamDeger;
          updated.toplamKdvTutari = values.toplamKdvTutari;
          updated.toplamKdvDahilDeger = values.toplamKdvDahilDeger;
          return updated;
        }
        return item;
      })
    );
    showToast('Mizan stok kalemi güncellendi.');
  };

  const handleReconcileNegativeStock = (
    negativeItemId: string,
    targetStockItemId: string,
    quantityToDeduct: number,
    note?: string
  ) => {
    const today = new Date().toISOString().slice(0, 10);
    const negativeItem = mizanStockItems.find((s) => s.id === negativeItemId);
    const targetItem = mizanStockItems.find((s) => s.id === targetStockItemId);

    if (!negativeItem || !targetItem) return;

    // 1. Update stock items: reduce target quantity, remove negative item
    setMizanStockItems((prev) => {
      return prev
        .filter((s) => s.id !== negativeItemId)
        .map((s) => {
          if (s.id === targetStockItemId) {
            const newCikis = s.toplamCikis + quantityToDeduct;
            const newKalan = s.toplamGiris - newCikis;
            const kdv = s.kdvOrani ?? 20;
            const values = calculateMizanItemValues(newKalan, s.ortalamaBirimFiyat, kdv);
            return {
              ...s,
              toplamCikis: newCikis,
              kalanMiktar: newKalan,
              toplamDeger: values.toplamDeger,
              toplamKdvTutari: values.toplamKdvTutari,
              toplamKdvDahilDeger: values.toplamKdvDahilDeger,
              sonIslemTarihi: today,
              hareketSayisi: s.hareketSayisi + 1,
            };
          }
          return s;
        });
    });

    // 2. Add an audit movement for transparency
    const targetKdv = targetItem.kdvOrani ?? 20;
    const tutar = quantityToDeduct * targetItem.ortalamaBirimFiyat;
    const kdvTutari = (tutar * targetKdv) / 100;
    const newMov: MizanMovement = {
      id: `mov-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      companyName: activeCompany,
      year: activeYear,
      tarih: today,
      islemTipi: 'cikis',
      urunAdi: targetItem.urunAdi,
      kategori: targetItem.kategori,
      miktar: quantityToDeduct,
      birim: targetItem.birim,
      birimFiyat: targetItem.ortalamaBirimFiyat,
      kdvOrani: targetKdv,
      kdvTutari: kdvTutari,
      toplamTutar: tutar,
      faturaNo: note || `Stok Düzeltme (${negativeItem.urunAdi} Mahsubu)`,
    };
    setMizanMovements((prev) => [newMov, ...prev]);

    showToast(`⚖️ Stok düzeltildi: "${negativeItem.urunAdi}" silindi, ${quantityToDeduct} ${targetItem.birim} "${targetItem.urunAdi}" stokundan düşüldü.`);
  };



  // 🌟 VERİLERİ YEDEKLE (JSON EXPORT - Şirketler & Yıllar Dahil - UTF-8 Güvenli)
  const handleBackupData = () => {
    const backupData = {
      version: 2,
      backupDate: new Date().toISOString(),
      invoices,
      masterExcelRows,
      mizanStockItems,
      mizanMovements,
      mizanCategories,
      companies,
      activeCompany,
      years,
      activeYear,
    };

    const jsonStr = JSON.stringify(backupData, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const downloadAnchor = document.createElement('a');
    downloadAnchor.href = url;
    const safeCompName = toTurkishLower(activeCompany).replace(/[^a-z0-9ğüşıöç]/gi, '_');
    downloadAnchor.download = `mizan_yedek_${safeCompName}_${activeYear}_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
    URL.revokeObjectURL(url);
    showToast(`💾 Tüm şirketler, mali yıllar (${activeYear}) ve mizan stokları UTF-8 olarak yedeklendi!`);
  };

  // 🌟 YEDEKTEN GERİ YÜKLE (PAYLOAD)
  const handleRestoreBackupPayload = (parsed: any) => {
    if (!parsed || typeof parsed !== 'object') {
      showToast('❌ Geçersiz veya boş yedek dosyası.');
      return;
    }

    try {
      const newInvoices = Array.isArray(parsed.invoices)
        ? parsed.invoices.map((inv: any) => ({
            ...inv,
            items: Array.isArray(inv.items)
              ? inv.items.map((item: any) => ({
                  ...item,
                  kdvOrani: item.kdvOrani !== undefined && item.kdvOrani !== null ? Number(item.kdvOrani) : 20,
                }))
              : [],
          }))
        : Array.isArray(parsed.faturaListesi)
        ? parsed.faturaListesi
        : null;

      const newExcelRows = Array.isArray(parsed.masterExcelRows)
        ? parsed.masterExcelRows.map((row: any) => ({
            ...row,
            kdvOrani: row.kdvOrani !== undefined && row.kdvOrani !== null ? Number(row.kdvOrani) : 20,
          }))
        : Array.isArray(parsed.excelRows)
        ? parsed.excelRows.map((row: any) => ({
            ...row,
            kdvOrani: row.kdvOrani !== undefined && row.kdvOrani !== null ? Number(row.kdvOrani) : 20,
          }))
        : null;

      const newMizanStock = Array.isArray(parsed.mizanStockItems)
        ? parsed.mizanStockItems.map((item: any) => ({
            ...item,
            kdvOrani: item.kdvOrani !== undefined && item.kdvOrani !== null ? Number(item.kdvOrani) : 20,
            toplamDeger: Number(item.toplamDeger) || (Number(item.kalanMiktar) || 0) * (Number(item.ortalamaBirimFiyat) || 0),
          }))
        : Array.isArray(parsed.mizanItems)
        ? parsed.mizanItems.map((item: any) => ({
            ...item,
            kdvOrani: item.kdvOrani !== undefined && item.kdvOrani !== null ? Number(item.kdvOrani) : 20,
            toplamDeger: Number(item.toplamDeger) || (Number(item.kalanMiktar) || 0) * (Number(item.ortalamaBirimFiyat) || 0),
          }))
        : Array.isArray(parsed.stoklar)
        ? parsed.stoklar.map((item: any) => ({
            ...item,
            kdvOrani: item.kdvOrani !== undefined && item.kdvOrani !== null ? Number(item.kdvOrani) : 20,
            toplamDeger: Number(item.toplamDeger) || (Number(item.kalanMiktar) || 0) * (Number(item.ortalamaBirimFiyat) || 0),
          }))
        : null;

      const newMovements = Array.isArray(parsed.mizanMovements)
        ? parsed.mizanMovements.map((mov: any) => ({
            ...mov,
            kdvOrani: mov.kdvOrani !== undefined && mov.kdvOrani !== null ? Number(mov.kdvOrani) : 20,
          }))
        : Array.isArray(parsed.movements)
        ? parsed.movements.map((mov: any) => ({
            ...mov,
            kdvOrani: mov.kdvOrani !== undefined && mov.kdvOrani !== null ? Number(mov.kdvOrani) : 20,
          }))
        : Array.isArray(parsed.hareketler)
        ? parsed.hareketler.map((mov: any) => ({
            ...mov,
            kdvOrani: mov.kdvOrani !== undefined && mov.kdvOrani !== null ? Number(mov.kdvOrani) : 20,
          }))
        : null;

      const newCategories =
        Array.isArray(parsed.mizanCategories) && parsed.mizanCategories.length > 0
          ? parsed.mizanCategories
          : Array.isArray(parsed.categories) && parsed.categories.length > 0
          ? parsed.categories
          : null;

      const newCompanies =
        Array.isArray(parsed.companies) && parsed.companies.length > 0
          ? parsed.companies
          : Array.isArray(parsed.sirketler) && parsed.sirketler.length > 0
          ? parsed.sirketler
          : null;

      const newActiveCompany = parsed.activeCompany || parsed.aktifSirket || null;

      const newYears =
        Array.isArray(parsed.years) && parsed.years.length > 0
          ? parsed.years
          : Array.isArray(parsed.yillar) && parsed.yillar.length > 0
          ? parsed.yillar
          : null;

      const newActiveYear = Number(parsed.activeYear || parsed.aktifYil) || null;

      if (newInvoices) {
        setInvoices(newInvoices);
        localStorage.setItem(STORAGE_INVOICES_KEY, JSON.stringify(newInvoices));
      }
      if (newExcelRows) {
        setMasterExcelRows(newExcelRows);
        localStorage.setItem(STORAGE_EXCEL_KEY, JSON.stringify(newExcelRows));
      }
      if (newMizanStock) {
        setMizanStockItems(newMizanStock);
        localStorage.setItem(STORAGE_MIZAN_STOCK_KEY, JSON.stringify(newMizanStock));
      }
      if (newMovements) {
        setMizanMovements(newMovements);
        localStorage.setItem(STORAGE_MIZAN_MOVEMENTS_KEY, JSON.stringify(newMovements));
      }
      if (newCategories) {
        setMizanCategories(newCategories);
        localStorage.setItem(STORAGE_MIZAN_CATEGORIES_KEY, JSON.stringify(newCategories));
      }
      if (newCompanies) {
        setCompanies(newCompanies);
        localStorage.setItem(STORAGE_COMPANIES_KEY, JSON.stringify(newCompanies));
      }
      if (newActiveCompany && typeof newActiveCompany === 'string') {
        setActiveCompany(newActiveCompany);
        localStorage.setItem(STORAGE_ACTIVE_COMPANY_KEY, newActiveCompany);
      }
      if (newYears) {
        setYears(newYears);
        localStorage.setItem(STORAGE_YEARS_KEY, JSON.stringify(newYears));
      }
      if (newActiveYear) {
        setActiveYear(newActiveYear);
        localStorage.setItem(STORAGE_ACTIVE_YEAR_KEY, String(newActiveYear));
      }

      showToast('✅ Yedek başarıyla geri yüklendi ve çalışma alanınız güncellendi!');
    } catch (err: any) {
      console.error('handleRestoreBackupPayload error:', err);
      showToast(`❌ Yedek geri yüklenirken hata oluştu: ${err.message || 'Bilinmeyen hata'}`);
    }
  };

  // 🌟 YEDEKTEN GERİ YÜKLE (JSON IMPORT - Türkçe Karakter Koruma & Onarma)
  const handleRestoreData = (event: React.ChangeEvent<HTMLInputElement>) => {
    const fileReader = new FileReader();
    if (event.target.files && event.target.files[0]) {
      fileReader.readAsText(event.target.files[0], 'UTF-8');
      fileReader.onload = (e) => {
        try {
          const rawText = e.target?.result as string;
          if (!rawText) return;
          // Otomatik mojibake onarımı ve Türkçe karakter temizliği
          const sanitizedText = fixTurkishMojibake(rawText);
          const rawParsed = JSON.parse(sanitizedText);
          const parsed = deepSanitizeTurkish(rawParsed);

          handleRestoreBackupPayload(parsed as BackupPayload);
        } catch (err) {
          console.error(err);
          showToast('Yedek dosyası okunurken hata oluştu.');
        }
      };
    }
    event.target.value = '';
  };

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 flex flex-col font-sans selection:bg-indigo-500 selection:text-white">
      {/* Top Main Navigation Header */}
      <Header
        totalMizanItems={activeCompanyStockItems.length}
        onBackupData={handleBackupData}
        onRestoreData={handleRestoreData}
        user={user}
        authReady={authReady}
        syncStatus={syncStatus}
        syncErrorMessage={syncErrorMessage}
        onGoogleSignIn={handleGoogleSignIn}
        onGoogleSignOut={handleGoogleSignOut}
        onManualSyncNow={handleManualSyncNow}
      />

      {/* Main Section Content: MİZAN */}
      <main className="flex-1 w-full">
        <MizanView
          stockItems={activeCompanyStockItems}
          movements={activeCompanyMovements}
          allMizanStockItems={mizanStockItems}
          companies={companies}
          activeCompany={activeCompany}
          onSelectCompany={setActiveCompany}
          onAddCompany={handleAddCompany}
          onDeleteCompany={handleDeleteCompany}
          onRenameCompany={handleRenameCompany}
          years={years}
          activeYear={activeYear}
          onSelectYear={setActiveYear}
          onAddYear={handleAddYear}
          onTransferPreviousYearBalances={handleTransferPreviousYearBalances}
          onAddManualMovement={handleAddManualMovement}
          onClearMizan={handleClearMizan}
          onDeleteStockItem={handleDeleteMizanStockItem}
          onUpdateStockItem={handleUpdateMizanStockItem}
          mizanCategories={mizanCategories}
          onAddCategory={handleAddMizanCategory}
          onEditCategory={handleEditMizanCategory}
          onDeleteCategory={handleDeleteMizanCategory}
          onAddToMizan={handleAddToMizan}
          onDeductFromMizan={handleDeductFromMizan}
          onIssueInvoice={handleIssueInvoiceFromMizan}
          onReconcileNegativeStock={handleReconcileNegativeStock}
          onAddGunSonuEntries={handleBulkAddGunSonuEntries}
        />
      </main>

      {/* Google Cloud Sync Conflict Resolution Modal */}
      {cloudConflictModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                <Cloud className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Bulutta ve Bu Cihazda Veri Bulundu
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  <strong>{cloudConflictModal.user.email}</strong> hesabınızda kayıtlı veriler ile bu cihazdaki yerel veriler farklı. Hangisini kullanmak istersiniz?
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200">
                <div className="font-bold text-indigo-900">Google Hesabı (Bulut)</div>
                <div className="text-indigo-700 mt-1">
                  {cloudConflictModal.cloudData.mizanStockItems.length} stok,{' '}
                  {cloudConflictModal.cloudData.mizanMovements.length} hareket
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="font-bold text-slate-800">Bu Cihaz (Yerel)</div>
                <div className="text-slate-600 mt-1">
                  {mizanStockItems.length} stok, {mizanMovements.length} hareket
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Seçiminizden sonra telefon ve bilgisayarda verileriniz otomatik eşitlenecektir.</span>
            </div>

            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={handleResolveConflictUseCloud}
                className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <DownloadCloud className="w-4 h-4" />
                <span>Buluttaki Verileri İndir ve Kullan (Önerilen)</span>
              </button>
              <button
                type="button"
                onClick={handleResolveConflictKeepLocal}
                className="w-full py-2.5 px-4 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <UploadCloud className="w-4 h-4" />
                <span>Bu Cihazdaki Verileri Buluta Kaydet</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Offline Connectivity Indicator */}
      <OfflineIndicator />

      {/* Floating Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-6 right-6 z-50 bg-slate-900 text-white text-xs font-medium px-4 py-3 rounded-xl border border-slate-700 shadow-2xl flex items-center gap-2 animate-in fade-in slide-in-from-bottom-3 duration-200">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}
    </div>
  );
}
