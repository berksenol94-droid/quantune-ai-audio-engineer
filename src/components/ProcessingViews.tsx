import React from 'react';
import { RefreshCw } from 'lucide-react';
import { MASTERING_PROFILES } from '../dsp/masteringEngine';
import type {
  EngineSettings,
  GenreId,
  ModuleExecutionLog,
  ModuleMetricSnapshot,
  ProjectSession,
  StemTrack,
} from '../dsp/types';

function formatMetricDeltaLine(
  before?: ModuleMetricSnapshot,
  after?: ModuleMetricSnapshot
): string | null {
  if (!before || !after) return null;
  return `Faz ${before.phaseCorrelation.toFixed(3)}→${after.phaseCorrelation.toFixed(3)} · LUFS ${before.integratedLufs.toFixed(1)}→${after.integratedLufs.toFixed(1)} · TP ${before.truePeakDbtp.toFixed(2)}→${after.truePeakDbtp.toFixed(2)} · DR ${before.dynamicRangeDr.toFixed(1)}→${after.dynamicRangeDr.toFixed(1)}`;
}

interface RepairViewProps {
  session: ProjectSession | null;
  disabledRepairModules: Set<string>;
  isProcessing: boolean;
  onToggleRepairModule: (id: string) => void;
  onRerunPipeline: () => void;
}

export const RepairView: React.FC<RepairViewProps> = ({
  session,
  disabledRepairModules,
  isProcessing,
  onToggleRepairModule,
  onRerunPipeline,
}) => {
  const modules: ModuleExecutionLog[] = session?.repairModules ?? [];
  const activeCount = modules.filter((m) => m.active && !m.rolledBack).length;
  const rolledBackCount = modules.filter((m) => m.rolledBack).length;

  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#202736]">
          <div>
            <h1 className="text-xl font-semibold text-[#F8FAFC]">Intelligent Audio Repair Engine</h1>
            <p className="text-xs text-[#8B97AD] mt-1">
              14 akustik onarım modülü yalnızca analiz eşikleri aşıldığında otomatik devreye girer. Bir modül kaliteyi düşürürse yalnızca o modül seçici olarak geri alınır, başarılı modüller korunur.
            </p>
          </div>
          <button
            type="button"
            disabled={!session || isProcessing}
            onClick={onRerunPipeline}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#F59E0B] hover:bg-[#D97706] disabled:bg-[#262D3D] disabled:text-[#64748B] text-[#0B0D11] text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Zinciri Yeniden Çalıştır
          </button>
        </div>

        {!session ? (
          <p className="text-sm text-[#8B97AD] pt-6">
            Onarım modüllerinin gerçek ölçüm ve kararlarını görmek için önce Dashboard üzerinden ANALYZE &amp; IMPROVE işlemini başlatın.
          </p>
        ) : (
          <div className="mt-4">
            <div className="text-xs text-[#94A3B8] mb-3 font-mono-tabular">
              Aktif Modül: {activeCount} / {modules.length} · Bypass: {modules.length - activeCount - rolledBackCount} · Seçici Geri Alınan: {rolledBackCount}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#202736] bg-[#0E1118] text-[#8B97AD]">
                    <th className="py-2.5 px-4 font-medium">Modül</th>
                    <th className="py-2.5 px-4 font-medium">Durum</th>
                    <th className="py-2.5 px-4 font-medium">Tetikleme Nedeni &amp; Karar</th>
                    <th className="py-2.5 px-4 font-medium">DSP Parametresi &amp; Önce→Sonra Ölçüm</th>
                    <th className="py-2.5 px-4 font-medium text-right">İzin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1B2230]">
                  {modules.map((mod) => {
                    const isDisabled = disabledRepairModules.has(mod.id);
                    const deltaLine = formatMetricDeltaLine(mod.beforeMetrics, mod.afterMetrics);
                    return (
                      <tr key={mod.id} className="hover:bg-[#171C28]">
                        <td className="py-3 px-4 font-medium text-[#F8FAFC] whitespace-nowrap align-top">{mod.name}</td>
                        <td className="py-3 px-4 whitespace-nowrap align-top">
                          <span
                            className={
                              isDisabled
                                ? 'text-[#64748B]'
                                : mod.rolledBack
                                  ? 'text-[#D97706] font-medium'
                                  : mod.active
                                    ? 'text-[#16A34A] font-medium'
                                    : 'text-[#8B97AD]'
                            }
                          >
                            {isDisabled
                              ? 'Manuel Kapalı'
                              : mod.rolledBack
                                ? 'Geri Alındı'
                                : mod.active
                                  ? 'Aktif'
                                  : 'Bypass'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-[#CBD5E1] align-top">
                          <div>{mod.reason}</div>
                          {mod.rolledBack && mod.rollbackReason && (
                            <div className="text-[11px] text-[#F59E0B] mt-1">
                              Seçici Rollback: {mod.rollbackReason}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono-tabular text-[#94A3B8] align-top">
                          <div>{mod.parameters}</div>
                          {deltaLine && (
                            <div className="text-[11px] text-[#64748B] mt-1">{deltaLine}</div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right align-top">
                          <button
                            type="button"
                            onClick={() => onToggleRepairModule(mod.id)}
                            className={`px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer whitespace-nowrap ${
                              isDisabled
                                ? 'bg-[#0E1118] border-[#2C3549] text-[#8B97AD]'
                                : 'bg-[#1D2434] border-[#3B4861] text-[#E6EAF2]'
                            }`}
                          >
                            {isDisabled ? 'Aç' : 'Devre Dışı Bırak'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};

interface MixingViewProps {
  session: ProjectSession | null;
  stems: StemTrack[];
  onOpenImport: () => void;
}

export const MixingView: React.FC<MixingViewProps> = ({ session, stems, onOpenImport }) => {
  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#202736]">
          <div>
            <h1 className="text-xl font-semibold text-[#F8FAFC]">Professional Mixing Engine</h1>
            <p className="text-xs text-[#8B97AD] mt-1">
              Kick &amp; Bass ayrıştırması, frekans maskeleme temizliği, koşullu multiband sıkıştırma, analog doygunluk ve faz-güvenli stereo görüntüleme. Her modül işlem öncesi ve sonrası ayrı ölçülür.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenImport}
            className="px-3.5 py-2 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#2D364A] text-xs font-medium text-[#E6EAF2] cursor-pointer whitespace-nowrap shrink-0"
          >
            {stems.length > 0 ? `Multitrack Kanallar (${stems.length})` : 'Multitrack Stem Ekle'}
          </button>
        </div>

        {!session ? (
          <p className="text-sm text-[#8B97AD] pt-6">
            Mixing zinciri sonuçlarını görmek için önce ANALYZE &amp; IMPROVE işlemini çalıştırın.
          </p>
        ) : (
          <div className="divide-y divide-[#1B2230] mt-2">
            {session.mixingModules.map((mod) => {
              const deltaLine = formatMetricDeltaLine(mod.beforeMetrics, mod.afterMetrics);
              return (
                <div key={mod.id} className="py-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-baseline text-xs">
                  <div className="md:col-span-3">
                    <div className="font-semibold text-[#F8FAFC] text-sm">{mod.name}</div>
                    <div
                      className={
                        mod.rolledBack
                          ? 'text-[#D97706] mt-0.5 font-medium'
                          : mod.active
                            ? 'text-[#16A34A] mt-0.5 font-medium'
                            : 'text-[#64748B] mt-0.5'
                      }
                    >
                      {mod.rolledBack ? 'Seçici Geri Alındı' : mod.active ? 'Aktif İşlendi' : 'Bypass'}
                    </div>
                  </div>
                  <div className="md:col-span-4 text-[#CBD5E1]">
                    <div>{mod.reason}</div>
                    {mod.rolledBack && mod.rollbackReason && (
                      <div className="text-[11px] text-[#F59E0B] mt-1">Rollback: {mod.rollbackReason}</div>
                    )}
                  </div>
                  <div className="md:col-span-3 font-mono-tabular text-[#94A3B8]">
                    <div>{mod.parameters}</div>
                    {deltaLine && <div className="text-[11px] text-[#64748B] mt-1">{deltaLine}</div>}
                  </div>
                  <div className="md:col-span-2 text-right text-[#8B97AD]">{mod.impactSummary}</div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};

interface MasteringViewProps {
  session: ProjectSession | null;
  settings: EngineSettings;
  isProcessing: boolean;
  onUpdateSettings: (patch: Partial<EngineSettings>) => void;
  onRerunPipeline: () => void;
}

export const MasteringView: React.FC<MasteringViewProps> = ({
  session,
  settings,
  isProcessing,
  onUpdateSettings,
  onRerunPipeline,
}) => {
  const allProfiles = Object.values(MASTERING_PROFILES);

  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#202736]">
          <div>
            <h1 className="text-xl font-semibold text-[#F8FAFC]">Genre-Aware Adaptive Mastering Engine</h1>
            <p className="text-xs text-[#8B97AD] mt-1">
              Tüm tür profilleri tek ortak mastering kaynağından beslenir (-14.0 LUFS adaptif politika · -1.2 dBTP tavan). Sabit/kör EQ uygulanmaz; yalnızca parçada tespit edilen sorunlar düzeltilir.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onUpdateSettings({ genreOverride: 'auto' })}
              className={`px-3 py-2 rounded-md text-xs font-medium border cursor-pointer whitespace-nowrap shrink-0 ${
                settings.genreOverride === 'auto'
                  ? 'bg-[#1D2434] border-[#F59E0B] text-[#F8FAFC]'
                  : 'bg-[#0E1118] border-[#262D3D] text-[#8B97AD]'
              }`}
            >
              Otomatik Tür Algılama
            </button>
            <button
              type="button"
              disabled={!session || isProcessing}
              onClick={onRerunPipeline}
              className="px-4 py-2 rounded-md bg-[#F59E0B] hover:bg-[#D97706] disabled:bg-[#262D3D] disabled:text-[#64748B] text-[#0B0D11] text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              Profili Uygula &amp; Masterla
            </button>
          </div>
        </div>

        {/* Genre Profile Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {allProfiles.map((prof) => {
            const isActiveProfile =
              settings.genreOverride === prof.id ||
              (settings.genreOverride === 'auto' && session?.masteringProfile.id === prof.id);
            return (
              <button
                key={prof.id}
                type="button"
                onClick={() => onUpdateSettings({ genreOverride: prof.id as GenreId })}
                className={`text-left p-4 rounded-md border transition-colors cursor-pointer ${
                  isActiveProfile
                    ? 'bg-[#1A2130] border-[#F59E0B]'
                    : 'bg-[#0E1118] border-[#222938] hover:border-[#37435B]'
                }`}
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-[#F8FAFC]">{prof.name}</span>
                  <span className="font-mono-tabular text-xs text-[#F59E0B]">{prof.targetLufs} LUFS</span>
                </div>
                <p className="text-xs text-[#8B97AD] mt-1.5 leading-relaxed">{prof.characterNote}</p>
                <div className="mt-3 pt-2.5 border-t border-[#1F2636] flex items-center justify-between text-[11px] font-mono-tabular text-[#94A3B8]">
                  <span>Tavan {prof.ceilingDbtp.toFixed(1)} dBTP</span>
                  <span>Referans Genişlik %{prof.stereoWidthTarget}</span>
                </div>
              </button>
            );
          })}
        </div>

        {/* Character Preservation Slider */}
        <div className="pt-4 border-t border-[#202736] flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-sm font-medium text-[#F8FAFC]">Parça Karakterini Koruma Ağırlığı</div>
            <div className="text-xs text-[#8B97AD]">
              Yüksek değerler orijinal miks kimliğine daha sadık, şeffaf ve hafif müdahaleli mastering uygular.
            </div>
          </div>
          <div className="flex items-center gap-3">
            <input
              type="range"
              aria-label="Parça karakterini koruma ağırlığı"
              min={0.35}
              max={0.9}
              step={0.05}
              value={settings.preserveCharacterWeight}
              onChange={(e) => onUpdateSettings({ preserveCharacterWeight: Number(e.target.value) })}
              className="studio-slider w-40"
            />
            <span className="font-mono-tabular text-xs text-[#F8FAFC] w-12 text-right">
              %{Math.round(settings.preserveCharacterWeight * 100)}
            </span>
          </div>
        </div>
      </section>

      {session && (
        <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
          <div className="flex items-center justify-between pb-3 border-b border-[#202736]">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Uygulanan Mastering Zinciri (Modül Bazlı Ölçüm Kaydı)</h2>
            <span className="font-mono-tabular text-xs text-[#16A34A]">
              Karakter Koruma: %{session.characterPreservationPct}
            </span>
          </div>
          <div className="divide-y divide-[#1B2230] mt-2">
            {session.masteringModules.map((mod) => {
              const deltaLine = formatMetricDeltaLine(mod.beforeMetrics, mod.afterMetrics);
              return (
                <div key={mod.id} className="py-3 grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
                  <div className="md:col-span-3">
                    <div className="font-semibold text-[#F8FAFC]">{mod.name}</div>
                    <div
                      className={
                        mod.rolledBack
                          ? 'text-[#D97706] mt-0.5 font-medium'
                          : mod.active
                            ? 'text-[#16A34A] mt-0.5 font-medium'
                            : 'text-[#64748B] mt-0.5'
                      }
                    >
                      {mod.rolledBack ? 'Seçici Geri Alındı' : mod.active ? 'Aktif' : 'Bypass'}
                    </div>
                  </div>
                  <div className="md:col-span-4 text-[#CBD5E1]">
                    <div>{mod.reason}</div>
                    {mod.rolledBack && mod.rollbackReason && (
                      <div className="text-[11px] text-[#F59E0B] mt-1">Rollback: {mod.rollbackReason}</div>
                    )}
                  </div>
                  <div className="md:col-span-5 font-mono-tabular text-[#94A3B8] md:text-right">
                    <div>{mod.parameters}</div>
                    {deltaLine && <div className="text-[11px] text-[#64748B] mt-1">{deltaLine}</div>}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
};
