import React from 'react';
import { RefreshCw } from 'lucide-react';
import type { ABMode } from '../dsp/audioPlayer';
import { MASTERING_PROFILES } from '../dsp/masteringEngine';
import { PROCESSING_PROFILES, resolveProcessingProfile } from '../dsp/masteringProfiles';
import type {
  MasteringControlsState,
  MixingControlsState,
} from '../dsp/studioControls';
import type {
  EngineSettings,
  GenreId,
  ModuleExecutionLog,
  ModuleMetricSnapshot,
  ProjectSession,
  StemTrack,
} from '../dsp/types';
import { MasteringControlRack } from './MasteringControlRack';
import { MixingControlRack } from './MixingControlRack';
import {
  StudioEmptyState,
  StudioPageHeader,
  StudioTechnicalDetails,
} from './StudioPrimitives';

function formatMetricDeltaLine(
  before?: ModuleMetricSnapshot,
  after?: ModuleMetricSnapshot
): string | null {
  if (!before || !after) return null;
  return `Faz ${before.phaseCorrelation.toFixed(3)}→${after.phaseCorrelation.toFixed(3)} · LUFS ${before.integratedLufs.toFixed(1)}→${after.integratedLufs.toFixed(1)} · TP ${before.truePeakDbtp.toFixed(2)}→${after.truePeakDbtp.toFixed(2)} · DR ${before.dynamicRangeDr.toFixed(1)}→${after.dynamicRangeDr.toFixed(1)}`;
}

interface RepairViewProps {
  session: ProjectSession | null;
  hasSource: boolean;
  disabledRepairModules: Set<string>;
  isProcessing: boolean;
  onToggleRepairModule: (id: string) => void;
  onRerunPipeline: () => void;
  onOpenDashboard: () => void;
}

export const RepairView: React.FC<RepairViewProps> = ({
  session,
  hasSource,
  disabledRepairModules,
  isProcessing,
  onToggleRepairModule,
  onRerunPipeline,
  onOpenDashboard,
}) => {
  const modules: ModuleExecutionLog[] = session?.repairModules ?? [];
  const activeCount = modules.filter((m) => m.active && !m.rolledBack).length;
  const rolledBackCount = modules.filter((m) => m.rolledBack).length;
  const bypassCount = Math.max(0, modules.length - activeCount - rolledBackCount);

  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
        <StudioPageHeader
          title="Intelligent Audio Repair Engine"
          description="14 akustik onarım modülü yalnızca ölçüm eşikleri aşıldığında otomatik devreye girer. Bir modül kaliteyi düşürürse yalnızca o modül seçici olarak geri alınır; başarılı modüller korunur."
          meta={
            session && (
              <>
                <span className="text-[#16A34A] font-medium">Aktif: {activeCount}/{modules.length}</span>
                <span aria-hidden="true">·</span>
                <span>Bypass: {bypassCount}</span>
                <span aria-hidden="true">·</span>
                <span className={rolledBackCount > 0 ? 'text-[#D97706] font-medium' : ''}>
                  Seçici Geri Alınan: {rolledBackCount}
                </span>
              </>
            )
          }
          actions={
            <button
              type="button"
              disabled={!hasSource || isProcessing}
              onClick={onRerunPipeline}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#F59E0B] hover:bg-[#D97706] disabled:bg-[#262D3D] disabled:text-[#64748B] text-[#0B0D11] text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Zinciri Yeniden Çalıştır
            </button>
          }
        />

        {!session ? (
          <StudioEmptyState
            title={hasSource ? 'Onarım analizi henüz çalıştırılmadı' : 'Önce bir ses dosyası yükleyin'}
            description={
              hasSource
                ? 'Parçanız yüklü. Hangi onarım modüllerinin tetiklendiğini ve ölçüm farklarını görmek için ANALYZE & IMPROVE zincirini başlatın.'
                : 'Onarım modüllerinin gerçek ölçüm ve kararlarını görmek için Dashboard üzerinden bir ses dosyası yükleyin.'
            }
            actionLabel={hasSource ? 'ANALYZE & IMPROVE Başlat' : "Dashboard'a Git ve Ses Yükle"}
            onAction={hasSource ? onRerunPipeline : onOpenDashboard}
            actionDisabled={isProcessing}
          />
        ) : (
          <div className="mt-5">
            <p className="text-xs text-[#8B97AD] mb-3">
              Herhangi bir onarım modülünü manuel olarak devre dışı bırakıp sağ üstteki &ldquo;Zinciri Yeniden Çalıştır&rdquo; butonuyla zinciri tekrar doğrulayabilirsiniz.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#202736] bg-[#0E1118] text-[#8B97AD]">
                    <th className="py-2.5 px-4 font-medium">Modül</th>
                    <th className="py-2.5 px-4 font-medium">Durum</th>
                    <th className="py-2.5 px-4 font-medium">Tetikleme Nedeni &amp; Karar</th>
                    <th className="py-2.5 px-4 font-medium">DSP Parametresi</th>
                    <th className="py-2.5 px-4 font-medium text-right">Kontrol</th>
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
                          {mod.id === 'resonance-removal' && (
                            <div className="text-[11px] text-[#94A3B8] mt-1">
                              {isDisabled
                                ? 'Güvenlik politikası gereği varsayılan kapalıdır. Modülü açıp zinciri yeniden çalıştırırsanız kullanıcı onaylı dar bant bastırma uygulanır.'
                                : 'Kullanıcı onayı aktif — dar bant rezonanslar seçici rollback korumasıyla bastırılır.'}
                            </div>
                          )}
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
                                ? 'bg-[#0E1118] border-[#2C3549] text-[#8B97AD] hover:text-[#E6EAF2]'
                                : 'bg-[#1D2434] border-[#3B4861] text-[#E6EAF2] hover:border-[#F59E0B]'
                            }`}
                          >
                            {isDisabled ? 'Modülü Aç' : 'Devre Dışı Bırak'}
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
  hasSource: boolean;
  isProcessing: boolean;
  stems: StemTrack[];
  mixingControls: MixingControlsState;
  hasPendingMixingChanges: boolean;
  abMode: ABMode;
  loudnessMatched: boolean;
  onChangeMixingControls: (next: MixingControlsState) => void;
  onResetMixingControls: () => void;
  onLoadSuggestedMixingControls: () => void;
  onSetAbMode: (mode: ABMode) => void;
  onToggleLoudnessMatched: () => void;
  onOpenImport: () => void;
  onRunPipeline: () => void;
  onOpenDashboard: () => void;
}

export const MixingView: React.FC<MixingViewProps> = ({
  session,
  hasSource,
  isProcessing,
  stems,
  mixingControls,
  hasPendingMixingChanges,
  abMode,
  loudnessMatched,
  onChangeMixingControls,
  onResetMixingControls,
  onLoadSuggestedMixingControls,
  onSetAbMode,
  onToggleLoudnessMatched,
  onOpenImport,
  onRunPipeline,
  onOpenDashboard,
}) => {
  const activeCount = session
    ? session.mixingModules.filter((m) => m.active && !m.rolledBack).length
    : 0;

  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6">
        <StudioPageHeader
          title="Professional Mixing Engine"
          description="Kick & Bass ayrıştırması, frekans maskeleme temizliği, parametrik EQ, HPF/LPF, multiband sıkıştırma, analog doygunluk, Mid/Side ve stereo kontrolü. Her modül işlem öncesi ve sonrası bağımsız ölçülür."
          meta={
            session && (
              <>
                <span className="text-[#16A34A] font-medium">
                  Aktif Modül: {activeCount}/{session.mixingModules.length}
                </span>
                <span aria-hidden="true">·</span>
                <span>{stems.length > 0 ? `Multitrack (${stems.length} kanal)` : 'Stereo Master Yolu'}</span>
              </>
            )
          }
          actions={
            <button
              type="button"
              onClick={onOpenImport}
              className="px-3.5 py-2 rounded-md bg-[#1B2230] hover:bg-[#252E40] border border-[#2D364A] text-xs font-medium text-[#E6EAF2] cursor-pointer whitespace-nowrap shrink-0"
            >
              {stems.length > 0 ? `Multitrack Kanallar (${stems.length})` : 'Multitrack Stem Ekle'}
            </button>
          }
        />

        {!session && !hasSource && (
          <StudioEmptyState
            title="Önce bir ses dosyası yükleyin"
            description="Mixing kontrollerini gerçek ses üzerinde işleyip A/B karşılaştırmak için Dashboard üzerinden bir ses dosyası yükleyin."
            actionLabel="Dashboard'a Git ve Ses Yükle"
            onAction={onOpenDashboard}
            actionDisabled={isProcessing}
          />
        )}
      </section>

      {/* Stage 3: Full Interactive Real-DSP Mixing Console */}
      <MixingControlRack
        controls={mixingControls}
        session={session}
        hasSource={hasSource}
        isProcessing={isProcessing}
        hasPendingChanges={hasPendingMixingChanges}
        abMode={abMode}
        loudnessMatched={loudnessMatched}
        onChange={onChangeMixingControls}
        onApply={onRunPipeline}
        onReset={onResetMixingControls}
        onLoadSuggested={onLoadSuggestedMixingControls}
        onSetAbMode={onSetAbMode}
        onToggleLoudnessMatched={onToggleLoudnessMatched}
      />

      {session && (
        <StudioTechnicalDetails
          title="Gelişmiş Teknik Ayrıntılar — Mixing Modül Ölçüm Kayıtları"
          summaryHint={`${activeCount}/${session.mixingModules.length} aktif · Öncesi/Sonrası DSP metrikleri`}
          defaultOpen
        >
          <div className="divide-y divide-[#1B2230] mt-2">
            {session.mixingModules.map((mod) => {
              const deltaLine = formatMetricDeltaLine(mod.beforeMetrics, mod.afterMetrics);
              return (
                <div key={mod.id} className="py-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-baseline text-xs">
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
        </StudioTechnicalDetails>
      )}
    </div>
  );
};

interface MasteringViewProps {
  session: ProjectSession | null;
  hasSource: boolean;
  settings: EngineSettings;
  isProcessing: boolean;
  masteringControls: MasteringControlsState;
  hasPendingMasteringChanges: boolean;
  abMode: ABMode;
  loudnessMatched: boolean;
  onChangeMasteringControls: (next: MasteringControlsState) => void;
  onResetMasteringControls: () => void;
  onLoadSuggestedMasteringControls: () => void;
  onSetAbMode: (mode: ABMode) => void;
  onToggleLoudnessMatched: () => void;
  onUpdateSettings: (patch: Partial<EngineSettings>) => void;
  onRerunPipeline: () => void;
  onOpenDashboard: () => void;
}

export const MasteringView: React.FC<MasteringViewProps> = ({
  session,
  hasSource,
  settings,
  isProcessing,
  masteringControls,
  hasPendingMasteringChanges,
  abMode,
  loudnessMatched,
  onChangeMasteringControls,
  onResetMasteringControls,
  onLoadSuggestedMasteringControls,
  onSetAbMode,
  onToggleLoudnessMatched,
  onUpdateSettings,
  onRerunPipeline,
  onOpenDashboard,
}) => {
  const allProfiles = Object.values(MASTERING_PROFILES);

  return (
    <div className="space-y-6">
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-5">
        <StudioPageHeader
          title="Genre-Aware Adaptive Mastering Engine"
          description="Tüm tür profilleri tek ortak mastering hedefini (-14.0 LUFS · -1.2 dBTP tavan) kullanır. Sabit EQ uygulanmaz; yalnızca parçada ölçülen ihtiyaçlara göre şeffaf müdahale yapılır."
          meta={
            session ? (
              <>
                <span className="text-[#F59E0B] font-semibold">{session.masteringProfile.name}</span>
                <span aria-hidden="true">·</span>
                <span>{session.afterAnalysis.integratedLufs.toFixed(1)} LUFS</span>
                <span aria-hidden="true">·</span>
                <span>{session.afterAnalysis.truePeakDbtp.toFixed(2)} dBTP</span>
                <span aria-hidden="true">·</span>
                <span className="text-[#16A34A]">Karakter Koruma %{session.characterPreservationPct}</span>
              </>
            ) : (
              <span>
                Hedef Mod: {settings.genreOverride === 'auto' ? 'Otomatik Tür Algılama' : MASTERING_PROFILES[settings.genreOverride]?.name}
              </span>
            )
          }
          actions={
            <>
              <button
                type="button"
                onClick={() => onUpdateSettings({ genreOverride: 'auto' })}
                className={`px-3 py-2 rounded-md text-xs font-medium border cursor-pointer whitespace-nowrap shrink-0 ${
                  settings.genreOverride === 'auto'
                    ? 'bg-[#1D2434] border-[#F59E0B] text-[#F8FAFC]'
                    : 'bg-[#0E1118] border-[#262D3D] text-[#8B97AD] hover:text-[#E6EAF2]'
                }`}
              >
                Otomatik Tür Algılama
              </button>
              <button
                type="button"
                disabled={!hasSource || isProcessing}
                onClick={onRerunPipeline}
                className="px-4 py-2 rounded-md bg-[#F59E0B] hover:bg-[#D97706] disabled:bg-[#262D3D] disabled:text-[#64748B] text-[#0B0D11] text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
              >
                {session ? 'Profili Uygula & Masterla' : 'ANALYZE & IMPROVE'}
              </button>
            </>
          }
        />

        {/* Processing Character Profile Selector (#1 Natural / Transparent, #2 Balanced / Studio) */}
        <div className="pt-4 border-t border-[#202736] space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <div className="text-sm font-medium text-[#F8FAFC]">İşlem Karakter Profili</div>
              <div className="text-xs text-[#8B97AD] mt-0.5">
                Öncelik #1 Natural / Transparent (varsayılan) parçanın doğal tınısını azami korur; Balanced / Studio aynı QC sınırları içinde biraz daha belirgin stüdyo netliği sunar.
              </div>
            </div>
            <span className="font-mono-tabular text-[11px] text-[#F59E0B]">
              Aktif: {resolveProcessingProfile(settings.processingProfile).name}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {(['natural-transparent', 'balanced-studio'] as const).map((profileId) => {
              const spec = PROCESSING_PROFILES[profileId];
              const isSelected = resolveProcessingProfile(settings.processingProfile).id === profileId;
              return (
                <button
                  key={profileId}
                  type="button"
                  onClick={() =>
                    onUpdateSettings({
                      processingProfile: profileId,
                      preserveCharacterWeight: spec.defaultPreserveCharacterWeight,
                    })
                  }
                  className={`text-left p-3.5 rounded-md border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#1A2130] border-[#F59E0B]'
                      : 'bg-[#0E1118] border-[#222938] hover:border-[#37435B]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#F8FAFC]">{spec.name}</span>
                    <span className="font-mono-tabular text-[11px] text-[#F59E0B]">{spec.badge}</span>
                  </div>
                  <p className="text-[11px] text-[#94A3B8] mt-1 leading-relaxed">{spec.description}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Character Preservation Slider */}
        <div className="pt-4 border-t border-[#202736] flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-xl">
            <div className="text-sm font-medium text-[#F8FAFC]">Parça Karakterini Koruma Ağırlığı</div>
            <div className="text-xs text-[#8B97AD] mt-0.5">
              Yüksek değerler (%70–%90) orijinal miks kimliğine daha sadık ve şeffaf mastering uygular; değişiklik sonrası &ldquo;Profili Uygula &amp; Masterla&rdquo; ile yeniden hesaplayabilirsiniz.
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

        {!session && !hasSource && (
          <StudioEmptyState
            title="Mastering karar planı için ses dosyası bekleniyor"
            description="Tercih ettiğiniz profili önceden seçebilir, Dashboard üzerinden ses dosyanızı yükleyerek parçaya özel 8 soruluk mastering planını oluşturabilirsiniz."
            actionLabel="Dashboard'a Git ve Ses Yükle"
            onAction={onOpenDashboard}
          />
        )}
      </section>

      {/* Stage 3: Full Interactive Real-DSP Mastering Console — primary above-the-fold focus */}
      <MasteringControlRack
        controls={masteringControls}
        session={session}
        hasSource={hasSource}
        isProcessing={isProcessing}
        hasPendingChanges={hasPendingMasteringChanges}
        abMode={abMode}
        loudnessMatched={loudnessMatched}
        onChange={onChangeMasteringControls}
        onApply={onRerunPipeline}
        onReset={onResetMasteringControls}
        onLoadSuggested={onLoadSuggestedMasteringControls}
        onSetAbMode={onSetAbMode}
        onToggleLoudnessMatched={onToggleLoudnessMatched}
      />

      {/* Genre Profile Selector */}
      <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-[#202736]">
          <div>
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Tür Odaklı Adaptif Mastering Profilleri</h2>
            <p className="text-xs text-[#8B97AD] mt-0.5">
              Ortak -14.0 LUFS / -1.2 dBTP politikasıyla türe özel referans genişlik ve şeffaf koruma sınırları.
            </p>
          </div>
          <span className="font-mono-tabular text-[11px] text-[#94A3B8]">
            {settings.genreOverride === 'auto' ? 'Mod: Otomatik Algılama' : `Seçili: ${MASTERING_PROFILES[settings.genreOverride]?.name}`}
          </span>
        </div>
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
                  <span className="font-mono-tabular text-xs text-[#F59E0B] shrink-0 whitespace-nowrap">{prof.targetLufs} LUFS</span>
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
      </section>

      {session?.decisionPlan && (
        <section className="bg-[#131720] border border-[#262D3D] rounded-lg p-6 space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3 pb-3 border-b border-[#202736]">
            <div>
              <h2 className="text-sm font-semibold text-[#F8FAFC]">
                Intelligent Mastering Assistant — Parçaya Özel 8 Soruluk Karar Planı
              </h2>
              <p className="text-xs text-[#8B97AD] mt-1">{session.decisionPlan.summary}</p>
            </div>
            <div className="text-right text-xs font-mono-tabular whitespace-nowrap">
              <span className="text-[#94A3B8]">Karakter Riski: </span>
              <span
                className={
                  session.decisionPlan.characterRiskLevel === 'Yüksek'
                    ? 'text-[#F59E0B] font-semibold'
                    : session.decisionPlan.characterRiskLevel === 'Orta'
                      ? 'text-[#E6EAF2] font-semibold'
                      : 'text-[#16A34A] font-semibold'
                }
              >
                {session.decisionPlan.characterRiskLevel}
              </span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#202736] bg-[#0E1118] text-[#8B97AD]">
                  <th className="py-2 px-3 font-medium w-8">#</th>
                  <th className="py-2 px-3 font-medium">Mühendislik Sorusu</th>
                  <th className="py-2 px-3 font-medium">Karar</th>
                  <th className="py-2 px-3 font-medium">Durum</th>
                  <th className="py-2 px-3 font-medium">Ölçülebilir Gerekçe</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1B2230]">
                {session.decisionPlan.questions.map((q) => (
                  <tr key={q.index} className="hover:bg-[#171C28]">
                    <td className="py-2.5 px-3 font-mono-tabular text-[#64748B] align-top">{q.index}</td>
                    <td className="py-2.5 px-3 font-medium text-[#F8FAFC] align-top">{q.question}</td>
                    <td className="py-2.5 px-3 font-mono-tabular text-[#E6EAF2] align-top">{q.verdict}</td>
                    <td className="py-2.5 px-3 whitespace-nowrap font-medium align-top">
                      <span
                        className={
                          q.status === 'Müdahale Gerekli'
                            ? 'text-[#F59E0B]'
                            : q.status === 'Dikkat'
                              ? 'text-[#D97706]'
                              : 'text-[#16A34A]'
                        }
                      >
                        {q.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-[#CBD5E1] align-top">{q.justification}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {session.decisionPlan.characterPreservationRisks.length > 0 && (
            <div className="pt-3 border-t border-[#202736] space-y-1.5 text-xs">
              <div className="font-medium text-[#F8FAFC]">Müzikal Karakter Koruma Sınırları</div>
              <ul className="space-y-1 text-[#94A3B8] list-disc pl-4">
                {session.decisionPlan.characterPreservationRisks.map((risk, idx) => (
                  <li key={idx}>{risk}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {session && (
        <StudioTechnicalDetails
          title="Gelişmiş Teknik Ayrıntılar — Mastering Modül Kayıtları & Plan Parmak İzi"
          summaryHint={`${session.masteringModules.length} modül · Karakter Koruma %${session.characterPreservationPct}`}
          defaultOpen
        >
          {session.decisionPlan && (
            <div className="bg-[#0E1118] border border-[#222938] rounded-md px-3.5 py-2 text-[11px] font-mono-tabular text-[#94A3B8] overflow-x-auto whitespace-nowrap my-3">
              Plan Parmak İzi: <span className="text-[#E6EAF2]">{session.decisionPlan.fingerprint}</span>
            </div>
          )}
          <div className="divide-y divide-[#1B2230]">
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
        </StudioTechnicalDetails>
      )}
    </div>
  );
};

