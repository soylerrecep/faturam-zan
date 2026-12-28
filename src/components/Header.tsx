import React from 'react';
import {
  UploadCloud,
  Download,
  FileSpreadsheet,
  Boxes,
  Cloud,
  CloudOff,
  RefreshCw,
  LogOut,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { User } from 'firebase/auth';
import { PWAInstallButton } from './PWAInstallButton';

export type CloudSyncStatus = 'idle' | 'syncing' | 'synced' | 'error' | 'offline';

interface HeaderProps {
  totalMizanItems: number;
  onBackupData: () => void;
  onRestoreData: (e: React.ChangeEvent<HTMLInputElement>) => void;
  user: User | null;
  authReady: boolean;
  syncStatus: CloudSyncStatus;
  syncErrorMessage?: string | null;
  onGoogleSignIn: () => void;
  onGoogleSignOut: () => void;
  onManualSyncNow: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  totalMizanItems,
  onBackupData,
  onRestoreData,
  user,
  authReady,
  syncStatus,
  syncErrorMessage,
  onGoogleSignIn,
  onGoogleSignOut,
  onManualSyncNow,
}) => {
  return (
    <header className="bg-white border-b border-slate-200 shrink-0 sticky top-0 z-30 shadow-xs">
      <div className="max-w-[1720px] mx-auto px-3 sm:px-6 lg:px-8 min-h-16 py-2 flex flex-wrap items-center justify-between gap-2.5 sm:gap-4">
        {/* Brand Logo & Active Mizan Pill */}
        <div className="flex items-center gap-3 sm:gap-5">
          <div className="flex items-center gap-2.5 sm:gap-3">
            <img
              src="/pwa-192x192.png"
              alt="Stok & Mizan Yönetimi"
              className="w-9 h-9 rounded-xl shadow-xs shrink-0 border border-slate-200"
            />
            <div>
              <h1 className="font-bold text-sm sm:text-base tracking-tight text-slate-900 leading-tight">
                Stok & Mizan Yönetimi
              </h1>
              <p className="text-[11px] text-slate-500 font-medium hidden sm:block">
                Stok • Excel • Mizan
              </p>
            </div>
          </div>

          <div className="hidden md:flex items-center gap-2 bg-indigo-50/90 border border-indigo-200/80 px-3 py-1.5 rounded-xl">
            <Boxes className="w-4 h-4 text-indigo-600" />
            <span className="text-xs font-bold text-indigo-900">MİZAN</span>
            <span className="text-[11px] px-1.5 py-0.2 rounded-full font-mono font-bold bg-indigo-600 text-white">
              {totalMizanItems}
            </span>
          </div>
        </div>

        {/* Right Action Bar: Uygulamayı Yükle + Google Bağlantısı + Yedekle / Geri Yükle */}
        <div className="flex items-center gap-2 sm:gap-2.5 flex-wrap">
          <PWAInstallButton />

          {/* Google Account & Cloud Sync Controls */}
          {!authReady ? (
            <div className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-500 text-xs font-medium flex items-center gap-1.5">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              <span className="hidden sm:inline">Bağlantı kontrol ediliyor...</span>
            </div>
          ) : user ? (
            <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-2 py-1">
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || 'Google Profil'}
                  className="w-6 h-6 rounded-full border border-slate-200 shrink-0"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="w-6 h-6 rounded-full bg-indigo-600 text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                  {(user.displayName || user.email || 'G')[0].toUpperCase()}
                </div>
              )}

              <div className="flex flex-col leading-tight max-w-[140px] sm:max-w-[190px]">
                <span className="text-[11px] font-bold text-slate-800 truncate">
                  {user.displayName || user.email}
                </span>
                <span className="text-[10px] flex items-center gap-1 font-medium">
                  {syncStatus === 'syncing' && (
                    <span className="text-indigo-600 flex items-center gap-0.5">
                      <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                      Kaydediliyor...
                    </span>
                  )}
                  {syncStatus === 'synced' && (
                    <span className="text-emerald-700 flex items-center gap-0.5">
                      <CheckCircle2 className="w-2.5 h-2.5" />
                      Google ile Eşitlendi
                    </span>
                  )}
                  {syncStatus === 'idle' && (
                    <span className="text-slate-500 flex items-center gap-0.5">
                      <Cloud className="w-2.5 h-2.5" />
                      Bağlı
                    </span>
                  )}
                  {syncStatus === 'error' && (
                    <span
                      className="text-red-600 flex items-center gap-0.5"
                      title={syncErrorMessage || 'Google eşitleme hatası oluştu'}
                    >
                      <AlertCircle className="w-2.5 h-2.5" />
                      Eşitleme Hatası
                    </span>
                  )}
                  {syncStatus === 'offline' && (
                    <span className="text-amber-600 flex items-center gap-0.5">
                      <CloudOff className="w-2.5 h-2.5" />
                      Çevrimdışı
                    </span>
                  )}
                </span>
              </div>

              <button
                type="button"
                onClick={onManualSyncNow}
                disabled={syncStatus === 'syncing'}
                className="p-1.5 text-slate-600 hover:text-indigo-700 hover:bg-indigo-50 rounded-lg transition-colors disabled:opacity-40 cursor-pointer"
                title="Google hesabıyla verileri şimdi eşitle"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${syncStatus === 'syncing' ? 'animate-spin' : ''}`}
                />
              </button>

              <button
                type="button"
                onClick={onGoogleSignOut}
                className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                title="Google hesabından çıkış yap"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              id="google-connect-btn"
              type="button"
              onClick={onGoogleSignIn}
              className="px-3 py-1.5 sm:px-3.5 sm:py-2 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 rounded-xl text-xs font-bold transition-all shadow-2xs flex items-center gap-2 cursor-pointer"
              title="Google hesabınıza bağlanarak verilerinizi telefon ve bilgisayardan ortak kullanın"
            >
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                />
              </svg>
              <span>Google ile Bağlan</span>
            </button>
          )}

          {/* Yedekle & Geri Yükle (Her zaman görünür) */}
          <div className="flex items-center gap-1.5 border-l border-slate-200 pl-2 sm:pl-3">
            <button
              type="button"
              onClick={onBackupData}
              className="px-2.5 py-1.5 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
              title="Tüm şirketleri, Excel ve Mizan verilerini .json dosyası olarak yedekle"
            >
              <Download className="w-3.5 h-3.5 text-indigo-600" />
              <span className="hidden sm:inline">Yedekle</span>
            </button>

            <label
              className="px-2.5 py-1.5 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
              title="Yedek dosyasından (.json) tüm verileri ve mizanı geri yükle"
            >
              <UploadCloud className="w-3.5 h-3.5 text-emerald-600" />
              <span className="hidden sm:inline">Geri Yükle</span>
              <input
                type="file"
                accept=".json"
                onChange={onRestoreData}
                className="hidden"
              />
            </label>
          </div>
        </div>
      </div>
    </header>
  );
};
