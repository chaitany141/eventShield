import React, { useState } from 'react';
import {
  Globe,
  RefreshCw,
  Clock,
  AlertTriangle,
  XCircle,
  Zap,
  Server,
  RotateCcw,
  Bot,
  CheckCircle2,
  ChevronRight,
  Shield,
} from 'lucide-react';
import { api } from '../services/api';
import { SimulatorControls } from './SimulatorControls';
import {
  NovaTixState,
  NovaTixApiResult,
  SimulationConfig,
  SimulatorState,
  ScenarioType,
  MetricsSnapshot,
  BackendInstanceStats,
  StepStatus,
} from '../types';

interface LiveSitePanelProps {
  novatix: NovaTixState;
  onNovaTixUpdate: (updated: NovaTixState) => void;
  config: SimulationConfig;
  state: SimulatorState;
  snapshot: MetricsSnapshot | null;
  backends: BackendInstanceStats[];
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onReset: () => void;
  onConfigChange: (newConfig: SimulationConfig) => void;
  onScenarioChange: (scenario: ScenarioType) => void;
}

interface HttpHistoryEntry {
  id: string;
  time: string;
  result: NovaTixApiResult;
}

export const LiveSitePanel: React.FC<LiveSitePanelProps> = ({
  novatix,
  onNovaTixUpdate,
  config,
  state,
  snapshot,
  backends,
  onStart,
  onPause,
  onResume,
  onReset,
  onConfigChange,
  onScenarioChange,
}) => {
  const [pendingAction, setPendingAction] = useState<'availability' | 'general' | 'vip' | 'reset' | null>(null);
  const [simulateSuspicious, setSimulateSuspicious] = useState<boolean>(false);
  const [httpHistory, setHttpHistory] = useState<HttpHistoryEntry[]>([]);
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);

  const selectedEntry =
    httpHistory.find((item) => item.id === selectedEntryId) ?? httpHistory[0] ?? null;

  const applyNovaTixPayload = (res: NovaTixApiResult) => {
    const d = res.data;
    if (
      typeof d.vip_seats_available === 'number' &&
      typeof d.general_seats_available === 'number' &&
      typeof d.reservations_count === 'number'
    ) {
      onNovaTixUpdate({
        event_name: d.event_name ?? novatix.event_name,
        tour_subtitle: d.tour_subtitle ?? novatix.tour_subtitle,
        vip_seats_total: d.vip_seats_total ?? novatix.vip_seats_total,
        vip_seats_available: d.vip_seats_available,
        general_seats_total: d.general_seats_total ?? novatix.general_seats_total,
        general_seats_available: d.general_seats_available,
        reservations_count: d.reservations_count,
        vip_reservations: d.vip_reservations ?? novatix.vip_reservations,
        general_reservations: d.general_reservations ?? novatix.general_reservations,
        sold_out_rejections: d.sold_out_rejections ?? novatix.sold_out_rejections,
        last_reservation: d.last_reservation ?? d.confirmation ?? novatix.last_reservation,
      });
    }
  };

  const recordResponse = (res: NovaTixApiResult) => {
    const entryId = res.data.eventshield?.request_id || `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const entry: HttpHistoryEntry = {
      id: entryId,
      time: new Date().toLocaleTimeString(),
      result: res,
    };
    applyNovaTixPayload(res);
    setHttpHistory((prev) => [entry, ...prev.slice(0, 14)]);
    setSelectedEntryId(entryId);
  };

  const handleCheckAvailability = async () => {
    setPendingAction('availability');
    try {
      const res = await api.checkNovaTixAvailability({ simulateSuspicious });
      recordResponse(res);
    } catch (err) {
      console.error('Availability request failed:', err);
    } finally {
      setPendingAction(null);
    }
  };

  const handleReserveGeneral = async () => {
    setPendingAction('general');
    try {
      const res = await api.reserveNovaTixGeneral({ simulateSuspicious });
      recordResponse(res);
    } catch (err) {
      console.error('General reservation failed:', err);
    } finally {
      setPendingAction(null);
    }
  };

  const handleReserveVip = async () => {
    setPendingAction('vip');
    try {
      const res = await api.reserveNovaTixVip({ simulateSuspicious });
      recordResponse(res);
    } catch (err) {
      console.error('VIP reservation failed:', err);
    } finally {
      setPendingAction(null);
    }
  };

  const handleResetInventory = async () => {
    setPendingAction('reset');
    try {
      const data = await api.resetNovaTixInventory();
      onNovaTixUpdate({
        event_name: data.event_name,
        tour_subtitle: data.tour_subtitle,
        vip_seats_total: data.vip_seats_total,
        vip_seats_available: data.vip_seats_available,
        general_seats_total: data.general_seats_total,
        general_seats_available: data.general_seats_available,
        reservations_count: data.reservations_count,
        vip_reservations: data.vip_reservations,
        general_reservations: data.general_reservations,
        sold_out_rejections: data.sold_out_rejections,
        last_reservation: data.last_reservation,
      });
    } catch (err) {
      console.error('Inventory reset failed:', err);
    } finally {
      setPendingAction(null);
    }
  };

  const onlineBackends = backends.filter((b) => b.is_healthy).length;
  const totalBlocked =
    (snapshot?.total_rate_limited ?? 0) +
    (snapshot?.total_queue_overflow ?? 0) +
    (snapshot?.total_suspicious_blocked ?? 0);

  const getOutcomeLabel = (res: NovaTixApiResult) => {
    const esStatus = res.data.eventshield?.status;
    if (esStatus === 'PROCESSED_CACHE_HIT') return 'Cached';
    if (esStatus === 'QUEUED') return 'Queued';
    if (esStatus === 'SUSPICIOUS_DROPPED') return 'Blocked';
    if (esStatus === 'RATE_LIMITED' || esStatus === 'QUEUE_OVERFLOW') return 'Throttled';
    if (res.statusCode === 409) return 'Sold Out';
    if (res.statusCode >= 200 && res.statusCode < 300) return 'Served';
    return 'Rejected';
  };

  const getStepBadgeStyle = (stepStatus: StepStatus) => {
    switch (stepStatus) {
      case 'PASS':
        return 'bg-emerald-950 text-emerald-400 border-emerald-800';
      case 'DELAYED':
        return 'bg-amber-950 text-amber-400 border-amber-800';
      case 'REJECTED':
        return 'bg-rose-950 text-rose-400 border-rose-800';
      default:
        return 'bg-slate-800 text-slate-400 border-slate-700';
    }
  };

  const selectedNotice =
    selectedEntry?.result.data.detail ||
    selectedEntry?.result.data.reason ||
    selectedEntry?.result.data.eventshield?.failure_reason;

  return (
    <div className="space-y-5">
      {/* Top Compact Live Metrics Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="p-3.5 rounded-xl bg-white border border-slate-200 shadow-xs">
          <div className="text-[11px] font-medium text-slate-500">Total Requests</div>
          <div className="text-xl font-mono font-bold text-slate-900 mt-0.5">
            {snapshot?.total_generated ?? 0}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">{snapshot?.incoming_rps ?? 0} req/sec now</div>
        </div>

        <div className="p-3.5 rounded-xl bg-white border border-slate-200 shadow-xs">
          <div className="text-[11px] font-medium text-slate-500">Served Successfully</div>
          <div className="text-xl font-mono font-bold text-emerald-600 mt-0.5">
            {snapshot?.total_processed_success ?? 0}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">Reached your site</div>
        </div>

        <div className="p-3.5 rounded-xl bg-white border border-slate-200 shadow-xs">
          <div className="text-[11px] font-medium text-slate-500">Cached (Instant)</div>
          <div className="text-xl font-mono font-bold text-cyan-600 mt-0.5">
            {snapshot?.total_cache_hits ?? 0}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">{snapshot?.cache_hit_ratio_pct ?? 0}% cache rate</div>
        </div>

        <div className="p-3.5 rounded-xl bg-white border border-slate-200 shadow-xs">
          <div className="text-[11px] font-medium text-slate-500">Waiting in Queue</div>
          <div className="text-xl font-mono font-bold text-amber-600 mt-0.5">
            {snapshot?.queued_count ?? 0}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">Held safely</div>
        </div>

        <div className="p-3.5 rounded-xl bg-white border border-slate-200 shadow-xs">
          <div className="text-[11px] font-medium text-slate-500">Stopped / Blocked</div>
          <div className="text-xl font-mono font-bold text-rose-600 mt-0.5">
            {totalBlocked}
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">Bots &amp; flood stopped</div>
        </div>

        <div className="p-3.5 rounded-xl bg-white border border-slate-200 shadow-xs">
          <div className="text-[11px] font-medium text-slate-500">Average Speed</div>
          <div className="text-xl font-mono font-bold text-blue-600 mt-0.5">
            {snapshot?.avg_latency_ms ?? 0} ms
          </div>
          <div className="text-[10px] text-slate-400 mt-0.5">
            {onlineBackends}/{backends.length || config.backend_instances} nodes online
          </div>
        </div>
      </div>

      {/* Main Split: Embedded Preview Panel (Left) + Existing Traffic Simulator (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left 6 Columns: Embedded Target Origin Website Preview Panel */}
        <div className="xl:col-span-6 rounded-xl bg-white border border-slate-200 shadow-sm overflow-hidden">
          {/* Browser Frame Top Bar */}
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center space-x-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
              <span className="text-xs font-mono text-slate-700 truncate">
                http://127.0.0.1:8000/api/novatix
              </span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">
                Protected
              </span>
            </div>

            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={() => setSimulateSuspicious((v) => !v)}
                className={`flex items-center space-x-1 px-2.5 py-1 rounded-md text-[11px] font-medium border transition-all cursor-pointer ${
                  simulateSuspicious
                    ? 'bg-amber-50 border-amber-300 text-amber-800'
                    : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
                title="Toggle suspicious bot headers on manual clicks"
              >
                <Bot className="w-3 h-3" />
                <span>{simulateSuspicious ? 'Bot Mode: ON' : 'Normal User'}</span>
              </button>

              <button
                type="button"
                onClick={handleCheckAvailability}
                disabled={pendingAction !== null}
                className="p-1.5 rounded-md bg-white hover:bg-slate-100 border border-slate-200 text-slate-600 cursor-pointer disabled:opacity-50"
                title="Refresh availability (GET /api/novatix/availability)"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${pendingAction === 'availability' ? 'animate-spin' : ''}`} />
              </button>

              <button
                type="button"
                onClick={handleResetInventory}
                disabled={pendingAction !== null}
                className="flex items-center space-x-1 px-2.5 py-1 rounded-md bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-medium cursor-pointer disabled:opacity-50"
                title="Reset VIP & General seats to full capacity"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Restock</span>
              </button>
            </div>
          </div>

          {/* Embedded Dark Target Website Canvas (NovaTix – World Tour Flash Sale) */}
          <div className="novatix-origin-canvas p-5 space-y-4">
            <div className="space-y-1.5">
              <span
                className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full text-[10px] font-mono font-bold uppercase tracking-wider"
                style={{
                  backgroundColor: 'rgba(14, 116, 144, 0.25)',
                  border: '1px solid rgba(56, 189, 248, 0.35)',
                  color: '#38bdf8',
                }}
              >
                <Shield className="w-3 h-3" />
                <span>TARGET ORIGIN WEBSITE</span>
              </span>

              <h2 className="text-xl font-bold tracking-tight" style={{ color: '#f8fafc' }}>
                {novatix.event_name}
              </h2>
              <p className="text-xs leading-relaxed" style={{ color: '#94a3b8' }}>
                Interactive target website protected by EventShield. Every action below sends a real HTTP request through the EventShield middleware.
              </p>
            </div>

            {/* 3 Stat Cards: VIP Seats, General Seats, Reservations */}
            <div className="grid grid-cols-3 gap-3">
              <div className="novatix-origin-card rounded-lg p-3.5">
                <div className="text-[10px] font-mono uppercase tracking-wider" style={{ color: '#94a3b8' }}>
                  VIP SEATS
                </div>
                <div className="text-2xl font-mono font-bold mt-1" style={{ color: '#38bdf8' }} data-testid="vip-seats-count">
                  {novatix.vip_seats_available}
                </div>
                <div className="text-[10px] font-mono mt-1" style={{ color: '#64748b' }}>
                  of {novatix.vip_seats_total}
                </div>
              </div>

              <div className="novatix-origin-card rounded-lg p-3.5">
                <div className="text-[10px] font-mono uppercase tracking-wider" style={{ color: '#94a3b8' }}>
                  GENERAL SEATS
                </div>
                <div className="text-2xl font-mono font-bold mt-1" style={{ color: '#38bdf8' }} data-testid="general-seats-count">
                  {novatix.general_seats_available}
                </div>
                <div className="text-[10px] font-mono mt-1" style={{ color: '#64748b' }}>
                  of {novatix.general_seats_total}
                </div>
              </div>

              <div className="novatix-origin-card rounded-lg p-3.5">
                <div className="text-[10px] font-mono uppercase tracking-wider" style={{ color: '#94a3b8' }}>
                  RESERVATIONS
                </div>
                <div className="text-2xl font-mono font-bold mt-1" style={{ color: '#34d399' }} data-testid="reservations-count">
                  {novatix.reservations_count}
                </div>
                <div className="text-[10px] font-mono mt-1" style={{ color: '#64748b' }}>
                  VIP {novatix.vip_reservations} • Gen {novatix.general_reservations}
                </div>
              </div>
            </div>

            {/* 3 Functional Action Buttons */}
            <div className="flex flex-wrap gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleCheckAvailability}
                disabled={pendingAction !== null}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer active:scale-95 disabled:opacity-50"
                style={{
                  backgroundColor: '#1e293b',
                  border: '1px solid #334155',
                  color: '#f1f5f9',
                }}
              >
                {pendingAction === 'availability' ? 'Checking...' : 'Check Availability (GET / Cacheable)'}
              </button>

              <button
                type="button"
                onClick={handleReserveGeneral}
                disabled={pendingAction !== null}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer active:scale-95 disabled:opacity-50"
                style={{
                  backgroundColor: '#0284c7',
                  border: '1px solid #38bdf8',
                  color: '#ffffff',
                }}
              >
                {pendingAction === 'general' ? 'Reserving...' : 'Reserve General Seat (POST)'}
              </button>

              <button
                type="button"
                onClick={handleReserveVip}
                disabled={pendingAction !== null}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold transition-all cursor-pointer active:scale-95 disabled:opacity-50"
                style={{
                  backgroundColor: '#d97706',
                  border: '1px solid #fbbf24',
                  color: '#ffffff',
                }}
              >
                {pendingAction === 'vip' ? 'Reserving...' : 'Reserve VIP Seat (POST)'}
              </button>
            </div>

            {/* Latest Confirmation Chip */}
            {novatix.last_reservation && (
              <div
                className="px-3 py-2 rounded-lg text-xs flex flex-wrap items-center justify-between gap-2"
                style={{
                  backgroundColor: 'rgba(6, 78, 59, 0.35)',
                  border: '1px solid rgba(16, 185, 129, 0.35)',
                  color: '#a7f3d0',
                }}
              >
                <span className="flex items-center space-x-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: '#34d399' }} />
                  <span>
                    Latest Confirmation:{' '}
                    <strong className="font-mono" style={{ color: '#ffffff' }}>
                      {novatix.last_reservation.confirmation_id}
                    </strong>{' '}
                    ({novatix.last_reservation.tier})
                  </span>
                </span>
                <span className="font-mono text-[11px]" style={{ color: '#6ee7b7' }}>
                  {novatix.last_reservation.backend_id} • {novatix.last_reservation.source}
                </span>
              </div>
            )}

            {/* Embedded Live Terminal Log Box */}
            <div className="novatix-origin-terminal rounded-lg p-3 font-mono text-[11px] space-y-1 max-h-36 overflow-y-auto">
              {httpHistory.length === 0 ? (
                <>
                  <div style={{ color: '#34d399' }}>
                    [EventShield Edge] Middleware attached to /api/novatix/*
                  </div>
                  <div style={{ color: '#94a3b8' }}>
                    Ready. Click a button above to send real HTTP requests...
                  </div>
                </>
              ) : (
                httpHistory.slice(0, 4).map((entry) => {
                  const es = entry.result.data.eventshield;
                  const ok = entry.result.statusCode >= 200 && entry.result.statusCode < 300;
                  return (
                    <div
                      key={entry.id}
                      style={{
                        color:
                          entry.result.statusCode === 202
                            ? '#fbbf24'
                            : ok
                            ? '#34d399'
                            : '#fb7185',
                      }}
                    >
                      [{entry.time}] {entry.result.method} {entry.result.endpoint} -&gt; HTTP{' '}
                      {entry.result.statusCode} ({es?.status ?? getOutcomeLabel(entry.result)},{' '}
                      {es?.latency_ms ?? 0}ms)
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Right 6 Columns: Existing Traffic Simulator Controls */}
        <div className="xl:col-span-6 space-y-4">
          <SimulatorControls
            config={config}
            state={state}
            onStart={onStart}
            onPause={onPause}
            onResume={onResume}
            onReset={onReset}
            onConfigChange={onConfigChange}
            onScenarioChange={onScenarioChange}
          />

          <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-xs space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2 text-xs font-bold text-slate-800">
                <Globe className="w-4 h-4 text-blue-600" />
                <span>Simulator ↔ NovaTix Live Site Integration</span>
              </div>
              <span
                className={`text-[10px] font-mono px-2 py-0.5 rounded border ${
                  config.target_live_site
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : 'bg-slate-100 border-slate-200 text-slate-600'
                }`}
              >
                {config.target_live_site ? 'TARGETING NOVATIX' : 'ALL ENDPOINTS'}
              </span>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              {config.target_live_site
                ? 'Simulator traffic is targeting NovaTix (/api/novatix/availability & /api/novatix/reserve/*). Start a Flash Crowd surge and test seat reservations on the left to observe real-time queueing, caching, and VIP priority.'
                : 'Simulator traffic is targeting generic platform endpoints. Click "Target: NovaTix Live Site" above to direct simulated traffic straight to NovaTix.'}
            </p>
            <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] font-mono text-slate-500">
              <span className="flex items-center space-x-1">
                <Server className="w-3.5 h-3.5" />
                <span>Cluster Capacity: {config.backend_capacity * config.backend_instances} req/s</span>
              </span>
              <span className={state.flash_crowd_detected ? 'text-rose-600 font-semibold' : 'text-emerald-600 font-semibold'}>
                {state.flash_crowd_detected ? 'FLASH CROWD ACTIVE' : 'TRAFFIC NOMINAL'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Row: Recent Website Activity + How This Request Was Handled */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Recent Website Activity */}
        <div className="rounded-xl bg-white border border-slate-200 shadow-xs p-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100 mb-3">
            <div className="flex items-center space-x-2">
              <Zap className="w-4 h-4 text-blue-600" />
              <h3 className="text-sm font-bold text-slate-900">Recent Website Activity</h3>
            </div>
            <span className="text-[11px] text-slate-500">Click any row to inspect middleware trace</span>
          </div>

          {httpHistory.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              No live HTTP requests sent yet. Use the NovaTix buttons above to generate real traffic.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto">
              {httpHistory.map((item) => {
                const isSelected = selectedEntry?.id === item.id;
                const outcome = getOutcomeLabel(item.result);
                const es = item.result.data.eventshield;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedEntryId(item.id)}
                    className={`w-full px-3 py-2.5 flex items-center justify-between text-left text-xs transition-colors cursor-pointer rounded-lg ${
                      isSelected ? 'bg-blue-50/80' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="font-mono text-slate-800 truncate pr-2">
                      <span className="font-semibold">{item.result.method}</span>{' '}
                      <span>{item.result.endpoint}</span>
                    </div>
                    <div className="flex items-center space-x-3 shrink-0 font-mono text-[11px]">
                      <span
                        className={`px-2 py-0.5 rounded border ${
                          outcome === 'Served' || outcome === 'Cached'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : outcome === 'Queued'
                            ? 'bg-amber-50 text-amber-700 border-amber-200'
                            : 'bg-rose-50 text-rose-700 border-rose-200'
                        }`}
                      >
                        {outcome}
                      </span>
                      <span className="text-slate-600 w-8 text-right">{item.result.statusCode}</span>
                      <span className="text-slate-500 w-14 text-right">{es?.latency_ms ?? 0}ms</span>
                      <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* How This Request Was Handled */}
        <div className="rounded-xl bg-white border border-slate-200 shadow-xs p-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100 mb-3">
            <div className="flex items-center space-x-2">
              <Clock className="w-4 h-4 text-blue-600" />
              <h3 className="text-sm font-bold text-slate-900">How This Request Was Handled</h3>
            </div>
            {selectedEntry?.result.data.eventshield && (
              <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                {selectedEntry.result.data.eventshield.status}
              </span>
            )}
          </div>

          {!selectedEntry ? (
            <div className="py-8 text-center text-xs text-slate-500">
              Select any request on the left to see how EventShield checked, cached, queued, or forwarded it.
            </div>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
              {selectedNotice && (
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start space-x-2">
                  {selectedEntry.result.statusCode >= 400 ? (
                    <XCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                  )}
                  <span>{selectedNotice}</span>
                </div>
              )}

              {selectedEntry.result.data.eventshield?.trace.map((step, idx) => (
                <div
                  key={idx}
                  className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex items-start justify-between gap-2 text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="font-semibold text-slate-800">{step.step_name}</div>
                    <div className="text-[11px] text-slate-600">{step.reason}</div>
                  </div>
                  <div className="flex items-center space-x-2 shrink-0 font-mono text-[10px]">
                    <span className="text-slate-500">{step.latency_ms}ms</span>
                    <span className={`px-1.5 py-0.5 rounded border font-bold ${getStepBadgeStyle(step.status)}`}>
                      {step.status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
