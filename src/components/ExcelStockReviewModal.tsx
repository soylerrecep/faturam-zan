import React, { useState, useMemo, useEffect } from 'react';
import {
  FileSpreadsheet,
  Download,
  Trash2,
  Plus,
  Check,
  Layers,
  Tag,
  TrendingUp,
  TrendingDown,
  PackagePlus,
  PackageMinus,
  X,
  Search,
  Filter,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Building2,
  Calendar,
  Edit3,
  ArrowRightLeft,
  Sparkles,
  RefreshCw,
  Boxes,
} from 'lucide-react';
import { MasterExcelRow, MizanStockItem } from '../types';
import { formatCurrency, formatNumber, exportMasterExcelFile } from '../lib/excelExport';
import { findMizanStockMatch, inferCategoryForProduct } from '../lib/categoryInferrer';
import { turkishIncludes, toTurkishLower } from '../lib/turkishUtils';

export interface ExcelStockReviewItem {
  id: string;
  islemTipi: 'giris' | 'cikis'; // 'giris' = Stok Ekle (+), 'cikis' = Stok Düşür (-)
  urunAdi: string;
  miktar: number;
  birim: string;
  fiyat: number;
  kdvOrani: number;
  kategori: string;
  belgeNo?: string;
  sourceInvoiceNo?: string;
}

interface ExcelStockReviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  sourceDescription?: string;
  initialItems: ExcelStockReviewItem[];
  mizanCategories: string[];
  stockItems?: MizanStockItem[];
  activeCompany?: string;
  activeYear?: number;
  onAddCategory?: (categoryName: string) => void;
  onConfirm: (
    approvedGirisRows: MasterExcelRow[],
    approvedCikisRows: MasterExcelRow[]
  ) => void;
}

export const ExcelStockReviewModal: React.FC<ExcelStockReviewModalProps> = ({
  isOpen,
  onClose,
  title = 'Excel Stok Giriş / Çıkış Raporu ve Düzenleme Ekranı',
  sourceDescription = 'Excel dosyasından veya tablosundan yüklenen veriler',
  initialItems,
  mizanCategories = [],
  stockItems = [],
  activeCompany = 'Aktif Şirket',
  activeYear = 2026,
  onAddCategory,
  onConfirm,
}) => {
  const [items, setItems] = useState<ExcelStockReviewItem[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'giris' | 'cikis'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'unassigned' | 'new_stock' | 'existing_stock'>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Batch category assignment state
  const [batchCategory, setBatchCategory] = useState<string>('');
  const [newCatModalOpen, setNewCatModalOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  // Sync initial items when modal opens or initialItems change
  useEffect(() => {
    if (isOpen) {
      // Ensure each item has proper values and matched category if needed
      const prepared = initialItems.map((item, idx) => {
        let cat = item.kategori ? item.kategori.trim() : '';
        // Kullanıcı Kuralı:
        // Excel'de yazıldıysa o kategori;
        // Yazılmadıysa Mizan'da o ürün varsa Mizan'daki kategorisi;
        // Mizan'da da yoksa 'Kategori Giriniz'
        if (!cat) {
          const matched = findMizanStockMatch(item.urunAdi, stockItems);
          if (matched && matched.kategori && matched.kategori.trim() !== '') {
            cat = matched.kategori.trim();
          } else {
            cat = 'Kategori Giriniz';
          }
        }
        return {
          ...item,
          id: item.id || `review-${Date.now()}-${idx}-${Math.random().toString(36).substr(2, 4)}`,
          kategori: cat,
          birim: item.birim || 'Adet',
          miktar: Number(item.miktar) || 0,
          fiyat: Number(item.fiyat) || 0,
          kdvOrani: item.kdvOrani !== undefined ? Number(item.kdvOrani) : 20,
          islemTipi: item.islemTipi || 'giris',
        };
      });
      setItems(prepared);
      setSelectedIds(new Set());
      setSearchTerm('');
      setTypeFilter('all');
      setCategoryFilter('all');
      setStatusFilter('all');
      setValidationError(null);
    }
  }, [isOpen, initialItems, stockItems, mizanCategories]);

  // Calculations for executive report
  const reportTotals = useMemo(() => {
    let girisCount = 0;
    let girisMiktar = 0;
    let girisTutar = 0;
    let cikisCount = 0;
    let cikisMiktar = 0;
    let cikisTutar = 0;

    const catMap = new Map<
      string,
      {
        kategori: string;
        girisCount: number;
        girisMiktar: number;
        girisTutar: number;
        cikisCount: number;
        cikisMiktar: number;
        cikisTutar: number;
        totalCount: number;
        totalTutar: number;
      }
    >();

    items.forEach((item) => {
      const tutar = (Number(item.miktar) || 0) * (Number(item.fiyat) || 0);
      const cat = item.kategori || 'Belirsiz';

      if (!catMap.has(cat)) {
        catMap.set(cat, {
          kategori: cat,
          girisCount: 0,
          girisMiktar: 0,
          girisTutar: 0,
          cikisCount: 0,
          cikisMiktar: 0,
          cikisTutar: 0,
          totalCount: 0,
          totalTutar: 0,
        });
      }
      const entry = catMap.get(cat)!;
      entry.totalCount += 1;
      entry.totalTutar += tutar;

      if (item.islemTipi === 'giris') {
        girisCount += 1;
        girisMiktar += Number(item.miktar) || 0;
        girisTutar += tutar;
        entry.girisCount += 1;
        entry.girisMiktar += Number(item.miktar) || 0;
        entry.girisTutar += tutar;
      } else {
        cikisCount += 1;
        cikisMiktar += Number(item.miktar) || 0;
        cikisTutar += tutar;
        entry.cikisCount += 1;
        entry.cikisMiktar += Number(item.miktar) || 0;
        entry.cikisTutar += tutar;
      }
    });

    const categoryList = Array.from(catMap.values()).sort(
      (a, b) => b.totalTutar - a.totalTutar
    );

    const unassignedCount = items.filter(
      (i) =>
        !i.kategori ||
        i.kategori.trim() === '' ||
        i.kategori === 'Kategori Giriniz' ||
        i.kategori === 'Belirsiz'
    ).length;

    return {
      totalCount: items.length,
      girisCount,
      girisMiktar,
      girisTutar,
      cikisCount,
      cikisMiktar,
      cikisTutar,
      netTutar: girisTutar - cikisTutar,
      categoryList,
      unassignedCount,
    };
  }, [items]);

  // Filtered rows for table
  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      // Type filter
      if (typeFilter !== 'all' && item.islemTipi !== typeFilter) {
        return false;
      }

      // Category filter
      if (categoryFilter !== 'all' && item.kategori !== categoryFilter) {
        return false;
      }

      // Status filter
      if (statusFilter === 'unassigned') {
        const isUnassigned =
          !item.kategori ||
          item.kategori.trim() === '' ||
          item.kategori === 'Kategori Giriniz' ||
          item.kategori === 'Belirsiz';
        if (!isUnassigned) return false;
      } else if (statusFilter === 'new_stock') {
        const match = findMizanStockMatch(item.urunAdi, stockItems);
        if (match) return false;
      } else if (statusFilter === 'existing_stock') {
        const match = findMizanStockMatch(item.urunAdi, stockItems);
        if (!match) return false;
      }

      // Search filter
      if (searchTerm.trim()) {
        const term = searchTerm.trim();
        const inUrun = turkishIncludes(item.urunAdi || '', term);
        const inCat = turkishIncludes(item.kategori || '', term);
        const inBelge = item.belgeNo ? turkishIncludes(item.belgeNo, term) : false;
        if (!inUrun && !inCat && !inBelge) return false;
      }

      return true;
    });
  }, [items, typeFilter, categoryFilter, statusFilter, searchTerm, stockItems]);

  // Handle single item field update
  const handleUpdateItem = (id: string, field: keyof ExcelStockReviewItem, value: any) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        return {
          ...item,
          [field]: value,
        };
      })
    );
  };

  // Toggle single item islemTipi (Giriş <-> Çıkış)
  const handleToggleIslemTipi = (id: string) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item;
        return {
          ...item,
          islemTipi: item.islemTipi === 'giris' ? 'cikis' : 'giris',
        };
      })
    );
  };

  // Delete item
  const handleDeleteItem = (id: string) => {
    setItems((prev) => prev.filter((i) => i.id !== id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  // Batch actions
  const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked) {
      setSelectedIds(new Set(filteredItems.map((i) => i.id)));
    } else {
      setSelectedIds(new Set());
    }
  };

  const handleToggleSelectRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBatchSetType = (type: 'giris' | 'cikis') => {
    if (selectedIds.size === 0) {
      // If none selected, apply to all currently filtered items
      setItems((prev) =>
        prev.map((item) => {
          if (filteredItems.some((f) => f.id === item.id)) {
            return { ...item, islemTipi: type };
          }
          return item;
        })
      );
    } else {
      setItems((prev) =>
        prev.map((item) => {
          if (selectedIds.has(item.id)) {
            return { ...item, islemTipi: type };
          }
          return item;
        })
      );
    }
  };

  const handleBatchApplyCategory = () => {
    if (!batchCategory) return;
    if (selectedIds.size === 0) {
      // Apply to filtered items
      setItems((prev) =>
        prev.map((item) => {
          if (filteredItems.some((f) => f.id === item.id)) {
            return { ...item, kategori: batchCategory };
          }
          return item;
        })
      );
    } else {
      setItems((prev) =>
        prev.map((item) => {
          if (selectedIds.has(item.id)) {
            return { ...item, kategori: batchCategory };
          }
          return item;
        })
      );
      setSelectedIds(new Set());
    }
  };

  const handleDeleteSelected = () => {
    if (selectedIds.size === 0) return;
    setItems((prev) => prev.filter((item) => !selectedIds.has(item.id)));
    setSelectedIds(new Set());
  };

  const handleAddNewEmptyRow = () => {
    const newRow: ExcelStockReviewItem = {
      id: `new-row-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      islemTipi: typeFilter === 'cikis' ? 'cikis' : 'giris',
      urunAdi: '',
      kategori: categoryFilter !== 'all' ? categoryFilter : mizanCategories[0] || 'Genel Gider',
      miktar: 1,
      birim: 'Adet',
      fiyat: 0,
      kdvOrani: 20,
    };
    setItems((prev) => [newRow, ...prev]);
  };

  // Add new category
  const handleAddNewCategoryConfirm = () => {
    const trimmed = newCatName.trim();
    if (!trimmed) return;
    if (onAddCategory) {
      onAddCategory(trimmed);
    }
    setBatchCategory(trimmed);
    setNewCatModalOpen(false);
    setNewCatName('');
  };

  // Export current reviewed table to Excel
  const handleExportReviewedExcel = () => {
    const exportRows: MasterExcelRow[] = items.map((it) => ({
      id: it.id,
      urunAdi: `${it.islemTipi === 'cikis' ? '[ÇIKIŞ] ' : '[GİRİŞ] '}${it.urunAdi}`,
      miktar: it.miktar,
      birim: it.birim,
      fiyat: it.fiyat,
      kdvOrani: it.kdvOrani,
      kategori: it.kategori,
      sourceInvoiceNo: it.belgeNo || it.sourceInvoiceNo || (it.islemTipi === 'cikis' ? 'Stok Çıkışı' : 'Stok Girişi'),
    }));
    exportMasterExcelFile(exportRows);
  };

  // Commit and approve
  const handleConfirmAndCommit = () => {
    const validItems = items.filter((i) => i.urunAdi && i.urunAdi.trim() !== '' && Number(i.miktar) > 0);
    if (validItems.length === 0) {
      setValidationError('Aktarmak için en az bir geçerli ürün (adı ve miktarı dolu) bulunmalıdır.');
      return;
    }

    const missingCategoryItems = validItems.filter(
      (i) => !i.kategori || i.kategori.trim() === '' || i.kategori === 'Kategori Giriniz'
    );
    if (missingCategoryItems.length > 0) {
      setValidationError(
        `⚠️ ${missingCategoryItems.length} ürünün kategorisi henüz seçilmedi ("Kategori Giriniz" olarak işaretli). Lütfen bu ürünlerin kategorisini seçiniz veya üstteki "Kategori Ata" aracıyla belirleyiniz.`
      );
      setStatusFilter('unassigned');
      return;
    }

    // Register any custom categories to Mizan if they don't exist
    if (onAddCategory) {
      validItems.forEach((it) => {
        if (
          it.kategori &&
          it.kategori !== 'Kategori Giriniz' &&
          !mizanCategories.some((c) => c.toLowerCase() === it.kategori.toLowerCase())
        ) {
          onAddCategory(it.kategori);
        }
      });
    }

    const girisRows: MasterExcelRow[] = validItems
      .filter((i) => i.islemTipi === 'giris')
      .map((it) => ({
        id: it.id,
        urunAdi: it.urunAdi.trim(),
        miktar: Number(it.miktar),
        birim: it.birim.trim() || 'Adet',
        fiyat: Number(it.fiyat) || 0,
        kdvOrani: it.kdvOrani !== undefined ? Number(it.kdvOrani) : 20,
        kategori: it.kategori.trim(),
        sourceInvoiceNo: it.belgeNo || it.sourceInvoiceNo || 'Excel Stok Girişi',
      }));

    const cikisRows: MasterExcelRow[] = validItems
      .filter((i) => i.islemTipi === 'cikis')
      .map((it) => ({
        id: it.id,
        urunAdi: it.urunAdi.trim(),
        miktar: Number(it.miktar),
        birim: it.birim.trim() || 'Adet',
        fiyat: Number(it.fiyat) || 0,
        kdvOrani: it.kdvOrani !== undefined ? Number(it.kdvOrani) : 20,
        kategori: it.kategori.trim(),
        sourceInvoiceNo: it.belgeNo || it.sourceInvoiceNo || 'Excel Stok Çıkışı',
      }));

    onConfirm(girisRows, cikisRows);
    onClose();
  };

  if (!isOpen) return null;

  const isAllSelected =
    filteredItems.length > 0 && filteredItems.every((i) => selectedIds.has(i.id));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/70 backdrop-blur-xs animate-in fade-in duration-200">
      <div className="bg-white border border-slate-200/90 rounded-2xl w-full max-w-[1580px] h-[94vh] flex flex-col shadow-2xl overflow-hidden">
        {/* 1. MODAL HEADER */}
        <div className="px-5 py-3.5 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white flex items-center justify-between shrink-0 border-b border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-indigo-300">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-white tracking-tight">
                  {title}
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/30 text-indigo-200 border border-indigo-400/30">
                  {items.length} Kalem
                </span>
              </div>
              <p className="text-xs text-slate-300">
                {sourceDescription} • Hangi stoğun hangi kategoriye girildiğini/çıkıldığını inceleyin, düzenleyin ve onaylayın.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {/* Active Company & Year */}
            <div className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white/10 border border-white/10 text-xs">
              <Building2 className="w-3.5 h-3.5 text-indigo-300" />
              <span className="font-semibold text-slate-200">{activeCompany}</span>
              <span className="text-slate-400">•</span>
              <Calendar className="w-3.5 h-3.5 text-emerald-400" />
              <span className="font-mono font-bold text-emerald-300">{activeYear}</span>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-white hover:bg-white/10 rounded-xl transition-colors cursor-pointer"
              title="Kapat"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Validation Error Banner */}
        {validationError && (
          <div className="px-5 py-2.5 bg-rose-50 border-b border-rose-200 text-rose-950 text-xs font-bold flex items-center justify-between gap-3 shrink-0 animate-in fade-in">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{validationError}</span>
            </div>
            <button
              type="button"
              onClick={() => setValidationError(null)}
              className="px-2.5 py-1 bg-white hover:bg-rose-100 border border-rose-200 text-rose-800 rounded-lg text-xs font-bold cursor-pointer transition-colors"
            >
              Tamam
            </button>
          </div>
        )}

        {/* 2. RAPOR & ÖZET DASHBOARD BARI (KPIs & Category Breakdown) */}
        <div className="p-4 bg-slate-50 border-b border-slate-200/80 shrink-0 space-y-3">
          {/* Top KPI Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {/* Giriş Kalemleri */}
            <div
              onClick={() => setTypeFilter((prev) => (prev === 'giris' ? 'all' : 'giris'))}
              className={`p-3 rounded-xl border transition-all cursor-pointer ${
                typeFilter === 'giris'
                  ? 'bg-emerald-50 border-emerald-400 ring-2 ring-emerald-400/20'
                  : 'bg-white border-emerald-200/70 hover:border-emerald-300 shadow-2xs'
              }`}
            >
              <div className="flex items-center justify-between text-xs text-emerald-800 font-bold mb-1">
                <span className="flex items-center gap-1.5">
                  <PackagePlus className="w-4 h-4 text-emerald-600" />
                  Stok Girişi (+)
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] bg-emerald-100 text-emerald-800 font-mono">
                  {reportTotals.girisCount} Kalem
                </span>
              </div>
              <div className="text-lg font-black font-mono text-emerald-900">
                {formatCurrency(reportTotals.girisTutar)}
              </div>
              <div className="text-[11px] text-emerald-700/80 mt-0.5">
                Toplam Miktar: <strong className="font-mono">{formatNumber(reportTotals.girisMiktar)}</strong>
              </div>
            </div>

            {/* Çıkış Kalemleri */}
            <div
              onClick={() => setTypeFilter((prev) => (prev === 'cikis' ? 'all' : 'cikis'))}
              className={`p-3 rounded-xl border transition-all cursor-pointer ${
                typeFilter === 'cikis'
                  ? 'bg-rose-50 border-rose-400 ring-2 ring-rose-400/20'
                  : 'bg-white border-rose-200/70 hover:border-rose-300 shadow-2xs'
              }`}
            >
              <div className="flex items-center justify-between text-xs text-rose-800 font-bold mb-1">
                <span className="flex items-center gap-1.5">
                  <PackageMinus className="w-4 h-4 text-rose-600" />
                  Stok Çıkışı (-)
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] bg-rose-100 text-rose-800 font-mono">
                  {reportTotals.cikisCount} Kalem
                </span>
              </div>
              <div className="text-lg font-black font-mono text-rose-900">
                {formatCurrency(reportTotals.cikisTutar)}
              </div>
              <div className="text-[11px] text-rose-700/80 mt-0.5">
                Toplam Miktar: <strong className="font-mono">{formatNumber(reportTotals.cikisMiktar)}</strong>
              </div>
            </div>

            {/* Net Tutar Farkı */}
            <div className="p-3 rounded-xl border border-indigo-200/70 bg-white shadow-2xs">
              <div className="flex items-center justify-between text-xs text-indigo-900 font-bold mb-1">
                <span className="flex items-center gap-1.5">
                  <ArrowRightLeft className="w-4 h-4 text-indigo-600" />
                  Net Hacim Farkı
                </span>
                <span className="text-[10px] text-slate-500 font-medium">Giriş - Çıkış</span>
              </div>
              <div className={`text-lg font-black font-mono ${reportTotals.netTutar >= 0 ? 'text-indigo-900' : 'text-amber-800'}`}>
                {formatCurrency(reportTotals.netTutar)}
              </div>
              <div className="text-[11px] text-slate-600 mt-0.5">
                Toplam İşlem: <strong className="font-mono font-bold text-slate-800">{reportTotals.totalCount}</strong> satır
              </div>
            </div>

            {/* Kategori Durumu & İnceleme Alarmı */}
            <div
              onClick={() =>
                setStatusFilter((prev) => (prev === 'unassigned' ? 'all' : 'unassigned'))
              }
              className={`p-3 rounded-xl border transition-all cursor-pointer ${
                statusFilter === 'unassigned'
                  ? 'bg-amber-50 border-amber-400 ring-2 ring-amber-400/20'
                  : 'bg-white border-amber-200/70 hover:border-amber-300 shadow-2xs'
              }`}
            >
              <div className="flex items-center justify-between text-xs text-amber-900 font-bold mb-1">
                <span className="flex items-center gap-1.5">
                  <Tag className="w-4 h-4 text-amber-600" />
                  Kategori Dağılımı
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] bg-slate-100 text-slate-700 font-mono font-bold">
                  {reportTotals.categoryList.length} Kategori
                </span>
              </div>
              <div className="flex items-center gap-2">
                {reportTotals.unassignedCount > 0 ? (
                  <div className="text-amber-800 font-bold text-xs flex items-center gap-1">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>{reportTotals.unassignedCount} kalem: Kategori Giriniz</span>
                  </div>
                ) : (
                  <div className="text-emerald-700 font-bold text-xs flex items-center gap-1">
                    <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                    <span>Tüm ürünler kategorilendirildi</span>
                  </div>
                )}
              </div>
              <div className="text-[11px] text-slate-500 mt-1">
                {statusFilter === 'unassigned' ? '⚠️ Sadece "Kategori Giriniz" olanlar filtrelendi' : 'Tıklayarak kategori bekleyenleri listeleyin'}
              </div>
            </div>
          </div>

          {/* Kategoriye Göre Hangi Stok Nereye Girilmiş/Çıkılmış Hızlı Rapor Çubuğu */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1 text-xs">
            <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider shrink-0 flex items-center gap-1">
              <Layers className="w-3.5 h-3.5 text-indigo-600" />
              Kategoriler ({reportTotals.categoryList.length}):
            </span>
            <button
              type="button"
              onClick={() => setCategoryFilter('all')}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all shrink-0 cursor-pointer ${
                categoryFilter === 'all'
                  ? 'bg-slate-900 text-white shadow-2xs'
                  : 'bg-white hover:bg-slate-200 border border-slate-200 text-slate-700'
              }`}
            >
              Tümü ({items.length})
            </button>
            {reportTotals.categoryList.map((cat) => {
              const isSelected = categoryFilter === cat.kategori;
              return (
                <button
                  key={cat.kategori}
                  type="button"
                  onClick={() =>
                    setCategoryFilter((prev) => (prev === cat.kategori ? 'all' : cat.kategori))
                  }
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-all shrink-0 border cursor-pointer ${
                    isSelected
                      ? 'bg-indigo-600 border-indigo-700 text-white shadow-2xs font-bold'
                      : 'bg-white hover:bg-indigo-50 border-slate-200/90 text-slate-700 hover:border-indigo-300'
                  }`}
                  title={`${cat.kategori}: ${cat.girisCount} Giriş (${formatCurrency(cat.girisTutar)}), ${cat.cikisCount} Çıkış (${formatCurrency(cat.cikisTutar)})`}
                >
                  <span className="font-semibold">{cat.kategori}</span>
                  <span
                    className={`px-1.5 py-0.2 rounded text-[10px] font-mono font-bold ${
                      isSelected ? 'bg-indigo-800 text-indigo-100' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {cat.totalCount}
                  </span>
                  {cat.girisCount > 0 && (
                    <span className="text-[10px] text-emerald-500 font-bold" title={`${cat.girisCount} Giriş`}>
                      +{cat.girisCount}
                    </span>
                  )}
                  {cat.cikisCount > 0 && (
                    <span className="text-[10px] text-rose-500 font-bold" title={`${cat.cikisCount} Çıkış`}>
                      -{cat.cikisCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* 3. TOOLBAR (Search, Filters, Batch actions) */}
        <div className="px-4 py-2.5 bg-white border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            {/* Search Input */}
            <div className="relative min-w-[220px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Ürün adı, kategori veya belge ara..."
                className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {/* Type filter toggles */}
            <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-xs">
              <button
                type="button"
                onClick={() => setTypeFilter('all')}
                className={`px-2.5 py-1 rounded-md font-bold transition-all cursor-pointer ${
                  typeFilter === 'all' ? 'bg-white text-slate-800 shadow-2xs' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                Tümü ({items.length})
              </button>
              <button
                type="button"
                onClick={() => setTypeFilter('giris')}
                className={`px-2.5 py-1 rounded-md font-bold transition-all cursor-pointer flex items-center gap-1 ${
                  typeFilter === 'giris'
                    ? 'bg-emerald-600 text-white shadow-2xs'
                    : 'text-emerald-700 hover:text-emerald-800'
                }`}
              >
                <PackagePlus className="w-3 h-3" />
                Girişler (+{reportTotals.girisCount})
              </button>
              <button
                type="button"
                onClick={() => setTypeFilter('cikis')}
                className={`px-2.5 py-1 rounded-md font-bold transition-all cursor-pointer flex items-center gap-1 ${
                  typeFilter === 'cikis'
                    ? 'bg-rose-600 text-white shadow-2xs'
                    : 'text-rose-700 hover:text-rose-800'
                }`}
              >
                <PackageMinus className="w-3 h-3" />
                Çıkışlar (-{reportTotals.cikisCount})
              </button>
            </div>

            {/* Add empty row button */}
            <button
              type="button"
              onClick={handleAddNewEmptyRow}
              className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 border border-slate-200 text-slate-700 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 text-indigo-600" />
              <span>Satır Ekle</span>
            </button>
          </div>

          {/* Batch operations */}
          <div className="flex flex-wrap items-center gap-2">
            {selectedIds.size > 0 && (
              <span className="text-xs font-bold text-indigo-900 bg-indigo-50 border border-indigo-200 px-2 py-1 rounded-lg">
                {selectedIds.size} satır seçili
              </span>
            )}

            {/* Batch Type Assignment */}
            <button
              type="button"
              onClick={() => handleBatchSetType('giris')}
              className="px-2 py-1 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer transition-colors"
              title="Seçili veya listedeki tüm satırları Giriş (+) yap"
            >
              <PackagePlus className="w-3 h-3 text-emerald-600" />
              <span>{selectedIds.size > 0 ? 'Seçilenleri Giriş Yap' : 'Tümünü Giriş Yap'}</span>
            </button>

            <button
              type="button"
              onClick={() => handleBatchSetType('cikis')}
              className="px-2 py-1 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-800 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer transition-colors"
              title="Seçili veya listedeki tüm satırları Çıkış (-) yap"
            >
              <PackageMinus className="w-3 h-3 text-rose-600" />
              <span>{selectedIds.size > 0 ? 'Seçilenleri Çıkış Yap' : 'Tümünü Çıkış Yap'}</span>
            </button>

            {/* Batch Category Dropdown */}
            <div className="flex items-center gap-1">
              <select
                value={batchCategory}
                onChange={(e) => setBatchCategory(e.target.value)}
                className="px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium text-slate-700 focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer max-w-[150px]"
              >
                <option value="">-- Kategori Ata --</option>
                {mizanCategories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!batchCategory}
                onClick={handleBatchApplyCategory}
                className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white rounded-lg text-xs font-bold cursor-pointer transition-colors shadow-2xs"
                title="Seçili satırların kategorisini değiştir"
              >
                Ata
              </button>
            </div>

            {selectedIds.size > 0 && (
              <button
                type="button"
                onClick={handleDeleteSelected}
                className="px-2 py-1 bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer"
                title="Seçilen satırları aktarımdan sil"
              >
                <Trash2 className="w-3 h-3 text-red-600" />
                <span>Sil ({selectedIds.size})</span>
              </button>
            )}
          </div>
        </div>

        {/* 4. MAIN INTERACTIVE TABLE */}
        <div className="flex-1 overflow-auto bg-slate-100/40">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="sticky top-0 bg-slate-200 text-slate-700 font-bold border-b border-slate-300 z-10 select-none shadow-2xs">
              <tr>
                <th className="w-8 px-2 py-2 text-center bg-slate-300/80">
                  <input
                    type="checkbox"
                    checked={isAllSelected}
                    onChange={handleSelectAll}
                    className="rounded text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                    title="Tümünü seç / kaldır"
                  />
                </th>
                <th className="w-10 px-2 py-2 text-center text-slate-500">#</th>
                <th className="w-32 px-2 py-2 text-center">İşlem Yönü</th>
                <th className="px-3 py-2 min-w-[260px]">Ürün Adı & Mizan Stok Eşleşmesi</th>
                <th className="w-48 px-3 py-2">Kategori (Mizan Sınıfı)</th>
                <th className="w-24 px-2 py-2 text-right">Miktar</th>
                <th className="w-20 px-2 py-2 text-center">Birim</th>
                <th className="w-28 px-2 py-2 text-right">Birim Fiyat (₺)</th>
                <th className="w-20 px-2 py-2 text-center">KDV %</th>
                <th className="w-28 px-3 py-2 text-right">KDV Hariç Tutar</th>
                <th className="w-28 px-3 py-2 text-right text-slate-900 font-black">Toplam (₺)</th>
                <th className="w-28 px-2 py-2">Belge / Fiş No</th>
                <th className="w-10 px-2 py-2 text-center">Sil</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={13} className="px-4 py-16 text-center text-slate-400">
                    <div className="max-w-md mx-auto space-y-2">
                      <Boxes className="w-10 h-10 text-slate-300 mx-auto" />
                      <p className="text-sm font-bold text-slate-600">Aramanıza veya filtrenize uygun ürün bulunamadı</p>
                      <p className="text-xs text-slate-400">
                        Filtreleri sıfırlayabilir veya yukarıdaki butonlardan yeni satır ekleyebilirsiniz.
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredItems.map((item, idx) => {
                  const miktarNum = Number(item.miktar) || 0;
                  const fiyatNum = Number(item.fiyat) || 0;
                  const matrah = miktarNum * fiyatNum;
                  const kdvRate = Number(item.kdvOrani) || 0;
                  const kdvTutar = (matrah * kdvRate) / 100;
                  const toplamKdvDahil = matrah + kdvTutar;

                  // Find match in Mizan stock
                  const mizanMatch = findMizanStockMatch(item.urunAdi, stockItems);
                  const isSelected = selectedIds.has(item.id);
                  const isGiris = item.islemTipi === 'giris';

                  const isUnassignedCat =
                    !item.kategori ||
                    item.kategori.trim() === '' ||
                    item.kategori === 'Kategori Giriniz' ||
                    item.kategori === 'Belirsiz';

                  return (
                    <tr
                      key={item.id}
                      className={`transition-colors ${
                        isSelected
                          ? 'bg-indigo-50/70'
                          : isGiris
                          ? 'hover:bg-emerald-50/30'
                          : 'hover:bg-rose-50/30'
                      }`}
                    >
                      {/* Checkbox */}
                      <td className="px-2 py-2 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleToggleSelectRow(item.id)}
                          className="rounded text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                        />
                      </td>

                      {/* Row # */}
                      <td className="px-2 py-2 text-center font-mono text-[11px] text-slate-400">
                        {idx + 1}
                      </td>

                      {/* İşlem Tipi Toggle Button (GİRİŞ [+] vs ÇIKIŞ [-]) */}
                      <td className="px-2 py-2 text-center">
                        <button
                          type="button"
                          onClick={() => handleToggleIslemTipi(item.id)}
                          className={`w-full py-1 px-2 rounded-lg text-xs font-bold font-mono transition-all flex items-center justify-center gap-1.5 cursor-pointer border shadow-2xs ${
                            isGiris
                              ? 'bg-emerald-600 text-white border-emerald-700 hover:bg-emerald-700'
                              : 'bg-rose-600 text-white border-rose-700 hover:bg-rose-700'
                          }`}
                          title={`Tıklayarak ${isGiris ? 'Çıkış (-)' : 'Giriş (+)'} yap`}
                        >
                          {isGiris ? (
                            <>
                              <PackagePlus className="w-3.5 h-3.5 text-emerald-200" />
                              <span>GİRİŞ (+)</span>
                            </>
                          ) : (
                            <>
                              <PackageMinus className="w-3.5 h-3.5 text-rose-200" />
                              <span>ÇIKIŞ (-)</span>
                            </>
                          )}
                        </button>
                      </td>

                      {/* Ürün Adı & Eşleşme Rozeti */}
                      <td className="px-3 py-2">
                        <div className="space-y-1">
                          <input
                            type="text"
                            value={item.urunAdi}
                            onFocus={(e) => e.currentTarget.select()}
                            onChange={(e) => handleUpdateItem(item.id, 'urunAdi', e.target.value)}
                            placeholder="Ürün Adı giriniz..."
                            className="w-full px-2 py-1 text-xs font-bold text-slate-800 bg-transparent hover:bg-slate-50 focus:bg-white border border-transparent hover:border-slate-300 focus:border-indigo-500 rounded focus:outline-none"
                          />
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {mizanMatch ? (
                              <span
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200/80"
                                title={`Mevcut Mizan Stoğu: ${mizanMatch.urunAdi} (Kalan: ${mizanMatch.kalanMiktar} ${mizanMatch.birim})`}
                              >
                                <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                                <span>Mevcut Stokta Var:</span>
                                <strong className="font-mono">{mizanMatch.kalanMiktar} {mizanMatch.birim}</strong>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200/80">
                                <Sparkles className="w-3 h-3 text-indigo-500" />
                                <span>Yeni Stok Kartı Olarak Açılacak</span>
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Kategori Seçici */}
                      <td className="px-3 py-2">
                        <div className="space-y-1">
                          <select
                            value={item.kategori}
                            onChange={(e) => {
                              handleUpdateItem(item.id, 'kategori', e.target.value);
                              if (validationError) setValidationError(null);
                            }}
                            className={`w-full px-2 py-1 rounded text-xs font-bold focus:outline-none cursor-pointer border transition-all ${
                              isUnassignedCat
                                ? 'bg-amber-100/90 text-amber-950 border-amber-400 ring-2 ring-amber-400/50 shadow-xs'
                                : 'bg-slate-50 text-slate-800 border-slate-200 hover:border-indigo-400 focus:border-indigo-500'
                            }`}
                          >
                            {isUnassignedCat && (
                              <option value="Kategori Giriniz" className="text-amber-900 font-black bg-amber-100">
                                ⚠️ Kategori Giriniz
                              </option>
                            )}
                            {mizanCategories.map((cat) => (
                              <option key={cat} value={cat}>
                                {cat}
                              </option>
                            ))}
                            {!mizanCategories.includes(item.kategori) && item.kategori !== 'Kategori Giriniz' && (
                              <option value={item.kategori}>{item.kategori} (Yeni)</option>
                            )}
                          </select>
                          {isUnassignedCat && (
                            <span className="text-[10px] text-amber-800 font-bold flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                              <span>Kategori Giriniz</span>
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Miktar */}
                      <td className="px-2 py-2 text-right">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={item.miktar}
                          onFocus={(e) => e.currentTarget.select()}
                          onClick={(e) => e.currentTarget.select()}
                          onChange={(e) =>
                            handleUpdateItem(item.id, 'miktar', parseFloat(e.target.value) || 0)
                          }
                          className="w-full px-2 py-1 text-xs font-mono font-bold text-right text-slate-800 bg-transparent hover:bg-slate-50 focus:bg-white border border-transparent hover:border-slate-300 focus:border-indigo-500 rounded focus:outline-none select-all"
                        />
                      </td>

                      {/* Birim */}
                      <td className="px-2 py-2 text-center">
                        <input
                          type="text"
                          value={item.birim}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => handleUpdateItem(item.id, 'birim', e.target.value)}
                          className="w-16 px-1.5 py-1 text-xs font-semibold text-center text-slate-700 bg-transparent hover:bg-slate-50 focus:bg-white border border-transparent hover:border-slate-300 focus:border-indigo-500 rounded focus:outline-none"
                        />
                      </td>

                      {/* Birim Fiyat */}
                      <td className="px-2 py-2 text-right">
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={item.fiyat}
                          onFocus={(e) => e.currentTarget.select()}
                          onClick={(e) => e.currentTarget.select()}
                          onChange={(e) =>
                            handleUpdateItem(item.id, 'fiyat', parseFloat(e.target.value) || 0)
                          }
                          className="w-full px-2 py-1 text-xs font-mono text-right text-slate-800 bg-transparent hover:bg-slate-50 focus:bg-white border border-transparent hover:border-slate-300 focus:border-indigo-500 rounded focus:outline-none select-all"
                        />
                      </td>

                      {/* KDV Oranı */}
                      <td className="px-2 py-2 text-center">
                        <select
                          value={item.kdvOrani}
                          onChange={(e) =>
                            handleUpdateItem(item.id, 'kdvOrani', Number(e.target.value))
                          }
                          className="px-1.5 py-1 bg-slate-50 border border-slate-200 rounded text-xs font-mono font-bold text-slate-700 focus:outline-none cursor-pointer"
                        >
                          <option value={20}>%20</option>
                          <option value={10}>%10</option>
                          <option value={1}>%1</option>
                          <option value={0}>%0</option>
                        </select>
                      </td>

                      {/* KDV Hariç Matrah */}
                      <td className="px-3 py-2 text-right font-mono text-xs text-slate-700">
                        {formatCurrency(matrah)}
                      </td>

                      {/* Toplam (KDV Dahil) */}
                      <td className="px-3 py-2 text-right font-mono font-black text-xs text-slate-900">
                        {formatCurrency(toplamKdvDahil)}
                      </td>

                      {/* Belge No */}
                      <td className="px-2 py-2">
                        <input
                          type="text"
                          value={item.belgeNo || ''}
                          onChange={(e) => handleUpdateItem(item.id, 'belgeNo', e.target.value)}
                          placeholder="Fatura/Fiş No"
                          className="w-full px-2 py-1 text-xs text-slate-700 bg-transparent hover:bg-slate-50 focus:bg-white border border-transparent hover:border-slate-300 focus:border-indigo-500 rounded focus:outline-none"
                        />
                      </td>

                      {/* Sil Butonu */}
                      <td className="px-2 py-2 text-center">
                        <button
                          type="button"
                          onClick={() => handleDeleteItem(item.id)}
                          className="p-1 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors cursor-pointer"
                          title="Bu satırı aktarımdan çıkar"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* 5. MODAL FOOTER & ONROLL ACTIONS */}
        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleExportReviewedExcel}
              className="px-3.5 py-2 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
              title="Düzeltilmiş bu listeyi Excel (.xlsx) olarak indir"
            >
              <Download className="w-3.5 h-3.5 text-emerald-600" />
              <span>Excel Olarak İndir (.xlsx)</span>
            </button>
            <span className="text-xs text-slate-500 hidden sm:inline">
              Mizan Aktarım Hedefi: <strong className="text-slate-800">{activeCompany} ({activeYear})</strong>
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 rounded-xl text-xs font-bold transition-colors cursor-pointer"
            >
              Vazgeç
            </button>

            {/* Nihai Onayla ve Mizana İşle Butonu */}
            <button
              type="button"
              onClick={handleConfirmAndCommit}
              disabled={items.length === 0}
              className="px-5 py-2.5 bg-gradient-to-r from-emerald-600 via-teal-600 to-emerald-700 hover:from-emerald-700 hover:to-teal-800 text-white rounded-xl text-xs font-black flex items-center gap-2 shadow-md hover:shadow-lg transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-200" />
              <span>
                Değişiklikleri Onayla ve Mizana Aktar ({reportTotals.girisCount} Giriş, {reportTotals.cikisCount} Çıkış)
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
