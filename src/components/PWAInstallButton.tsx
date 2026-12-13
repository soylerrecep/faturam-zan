import React, { useState } from 'react';
import { Download, MonitorSmartphone, Share, PlusSquare, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (!accepted) return;
    } else {
      setShowGuideModal(true);
    }
  };

  return (
    <>
      <button
        id="pwa-install-btn"
        type="button"
        onClick={handleClick}
        className="px-2.5 sm:px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1.5 cursor-pointer"
        title="Uygulamayı masaüstüne veya telefon ana ekranına yükle"
      >
        {isInstallable ? (
          <Download className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <MonitorSmartphone className="w-3.5 h-3.5 shrink-0" />
        )}
        <span className="hidden sm:inline">Uygulamayı Yükle</span>
        <span className="sm:hidden">Yükle</span>
      </button>

      {showGuideModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl max-w-sm w-full p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <img
                  src="/pwa-192x192.png"
                  alt="Stok Mizan Uygulama Simgesi"
                  className="w-12 h-12 rounded-2xl shadow-sm border border-slate-200 shrink-0"
                />
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Stok Mizan Uygulamasını Yükle
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Masaüstü & Telefon Ana Ekranı
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
                aria-label="Kapat"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOS ? (
              <div className="space-y-2.5 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                <p className="font-bold text-slate-900">
                  iPhone / iPad (Safari) ile Yükleme:
                </p>
                <div className="flex items-center gap-2">
                  <Share className="w-4 h-4 text-indigo-600 shrink-0" />
                  <span>
                    1. Alt/üst çubuktaki <strong>Paylaş</strong> simgesine dokunun.
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <PlusSquare className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>
                    2. Aşağı kaydırıp <strong>Ana Ekrana Ekle</strong> seçeneğine dokunun.
                  </span>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl p-3.5">
                <p className="font-bold text-slate-900">
                  Bilgisayar veya Android ile Yükleme:
                </p>
                <p>
                  1. Uygulamayı doğrudan kendi tarayıcı sekmesinde (Chrome / Edge) açın.
                </p>
                <p>
                  2. Adres çubuğunun sağındaki <strong>Yükle</strong> simgesine veya tarayıcı menüsündeki <strong>Ana Ekrana Ekle / Uygulamayı Yükle</strong> seçeneğine tıklayın.
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowGuideModal(false)}
              className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-colors cursor-pointer"
            >
              Tamam
            </button>
          </div>
        </div>
      )}
    </>
  );
};
