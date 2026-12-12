import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, LineChart as LineChartIcon, Scale } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceDot,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Asset, Dividend, Transaction, UserProfile } from '../types';
import { auth } from '../firebase';
import { marketService } from '../services/marketService';
import { snapshotDateFor } from '../lib/marketHours';
import { portfolioService } from '../services/portfolioService';
import {
  classValues,
  contributionMarkers,
  hasSnapshot,
  openingPatrimonyPoint,
  patrimonyTotal,
  portfolioPerformance,
  sanitizeSnapshots,
  todayInSaoPaulo,
  upsertSnapshot,
  type BenchmarkLeg,
  type BenchmarkResponse,
  type DailySnapshot,
} from '../lib/ledger';

/**
 * Rentabilidade × CDI × IPCA + evolução do patrimônio (Onda A, rodada 4).
 *
 * - Carteira: XIRR (ponderada pelo dinheiro) das transações + proventos
 *   pagos + posição atual como valor terminal. Período < 30 dias não
 *   anualiza (número enganoso) — mostra resultado e aviso.
 * - CDI/IPCA: Banco Central (SGS), mesmo período, com origem e data de
 *   atualização na tela. Fonte fora do ar = aviso, nunca número inventado.
 * - Snapshot diário: 1 registro/dia no doc do perfil; o do dia atual é
 *   upsert (recalcula quando carteira/preços mudam), dias passados
 *   nunca são sobrescritos.
 * Trava CVM: descreve o passado da própria carteira; sem recomendação.
 */

const money = (n: number) =>
  n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pct = (n: number) =>
  `${n > 0 ? '+' : ''}${n.toLocaleString('pt-BR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })}%`;
const dateLabel = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('pt-BR', { timeZone: 'UTC' });
const monthLabel = (iso: string) =>
  new Date(`${iso.slice(0, 7)}-15T12:00:00Z`).toLocaleDateString('pt-BR', {
    timeZone: 'UTC',
    month: 'short',
    year: 'numeric',
  });

interface PerformanceProps {
  assets: Asset[];
  transactions: Transaction[];
  dividends: Dividend[];
  profile: UserProfile | null;
}

export const Performance: React.FC<PerformanceProps> = ({
  assets,
  transactions,
  dividends,
  profile,
}) => {
  const today = todayInSaoPaulo();

  const values = useMemo(() => {
    const stocks = assets
      .filter((a) => a.type === 'STOCK')
      .reduce((acc, a) => acc + a.quantity * a.currentPrice, 0);
    const fiis = assets
      .filter((a) => a.type === 'FII')
      .reduce((acc, a) => acc + a.quantity * a.currentPrice, 0);
    return classValues({ stocksValue: stocks, fiisValue: fiis, manualAssets: profile?.outrosAtivos });
  }, [assets, profile?.outrosAtivos]);
  const total = patrimonyTotal(values);
  const marketValue = values.ACOES + values.FIIS;
  const assetsWithoutPrice = assets.filter((a) => a.quantity > 0 && !(a.currentPrice > 0)).length;

  // --- Snapshot diário (idempotente por data de pregão) ---
  // Só dia de pregão: fim de semana/feriado grava (se faltar) o snapshot
  // do ÚLTIMO pregão com o preço salvo, que é o fechamento dele — nunca
  // um registro de sábado repetindo sexta com data errada. Antes da
  // abertura idem (preço ainda é o fechamento anterior).
  const snapshotDate = snapshotDateFor();
  const snapshots = useMemo(
    () => sanitizeSnapshots(profile?.snapshotsDiarios),
    [profile?.snapshotsDiarios],
  );
  // Assinatura do último snapshot tentado nesta sessão: evita regravar o
  // mesmo valor enquanto o perfil atualizado ainda não voltou do Firestore.
  const snapshotAttemptedRef = useRef<string | null>(null);
  useEffect(() => {
    const user = auth.currentUser;
    if (!user || !profile) return;
    // Carteira zerada hoje (sem ativos nem manual) com snapshot do dia
    // gravado: regravar corrige removendo o registro errado do dia.
    // Dia passado nunca é tocado.
    if (total <= 0) {
      const existingToday =
        snapshotDate === today
          ? snapshots.find((s) => s.date === snapshotDate)
          : undefined;
      if (existingToday && assets.length === 0) {
        const signature = `${snapshotDate}|zero`;
        if (snapshotAttemptedRef.current === signature) return;
        snapshotAttemptedRef.current = signature;
        portfolioService
          .updateProfileSettings(user.uid, {
            snapshotsDiarios: upsertSnapshot(snapshots, {
              date: snapshotDate,
              total: 0,
              acoes: 0,
              fiis: 0,
              outros: 0,
            }),
          })
          .catch((e) => {
            if (snapshotAttemptedRef.current === signature) {
              snapshotAttemptedRef.current = null;
            }
            console.warn('Snapshot diário não corrigido (tenta no próximo acesso):', e);
          });
      }
      return;
    }
    // Ativo sem cotação salva (todos ou só alguns): snapshot
    // subestimaria o patrimônio — espera preço existir p/ gravar o dia.
    if (assetsWithoutPrice > 0) return;
    if (assets.length > 0 && marketValue <= 0) return;
    const snapshot: DailySnapshot = {
      date: snapshotDate,
      total,
      acoes: values.ACOES,
      fiis: values.FIIS,
      outros: values.OUTROS,
    };
    const existing = snapshots.find((s) => s.date === snapshotDate);
    if (existing) {
      // Dia PASSADO nunca é sobrescrito (snapshotDate < hoje em fim de
      // semana/antes da abertura: o registro é o fechamento daquele dia).
      if (snapshotDate !== today) return;
      // Mesmo dia: recalcula quando carteira/preços mudam — o snapshot
      // do dia é um upsert com os valores atuais, não o primeiro valor
      // gravado travado (ex.: gravado antes da importação/cotação chegar).
      const same =
        Math.abs(existing.total - snapshot.total) < 0.005 &&
        Math.abs(existing.acoes - snapshot.acoes) < 0.005 &&
        Math.abs(existing.fiis - snapshot.fiis) < 0.005 &&
        Math.abs(existing.outros - snapshot.outros) < 0.005;
      if (same) return;
    }
    const signature = [snapshotDate, total, values.ACOES, values.FIIS, values.OUTROS]
      .map((v) => (typeof v === 'number' ? v.toFixed(2) : v))
      .join('|');
    if (snapshotAttemptedRef.current === signature) return;
    snapshotAttemptedRef.current = signature;
    portfolioService
      .updateProfileSettings(user.uid, {
        snapshotsDiarios: upsertSnapshot(snapshots, snapshot),
      })
      .catch((e) => {
        // Libera p/ tentar de novo na próxima mudança de carteira/preço.
        if (snapshotAttemptedRef.current === signature) snapshotAttemptedRef.current = null;
        console.warn('Snapshot diário não gravado (tenta no próximo acesso):', e);
      });
  }, [profile, snapshots, snapshotDate, today, total, marketValue, assets.length, assetsWithoutPrice, values]);

  // --- Rentabilidade da carteira (XIRR) ---
  const perf = useMemo(
    () =>
      portfolioPerformance({
        transactions,
        dividends,
        terminalValue: marketValue,
        asOf: today,
      }),
    [transactions, dividends, marketValue, today],
  );

  const perAsset = useMemo(() => {
    const symbols = [...new Set(assets.map((a) => a.symbol.toUpperCase()))];
    return symbols
      .map((symbol) => {
        const terminal = assets
          .filter((a) => a.symbol.toUpperCase() === symbol)
          .reduce((acc, a) => acc + a.quantity * a.currentPrice, 0);
        return {
          symbol,
          terminal,
          perf: portfolioPerformance({
            transactions,
            dividends,
            terminalValue: terminal,
            asOf: today,
            symbol,
          }),
        };
      })
      .filter((r) => r.perf.totalIn > 0)
      .sort((a, b) => b.terminal - a.terminal);
  }, [assets, transactions, dividends, today]);

  // --- Benchmark CDI/IPCA no mesmo período ---
  const [benchmark, setBenchmark] = useState<BenchmarkResponse | null>(null);
  const [benchmarkFailed, setBenchmarkFailed] = useState(false);
  const benchFrom = perf.startDate;
  const benchTo = perf.endDate;
  useEffect(() => {
    if (!benchFrom) return;
    let cancelled = false;
    marketService.fetchBenchmarks(benchFrom, benchTo).then((result) => {
      if (cancelled) return;
      setBenchmark(result);
      setBenchmarkFailed(result == null);
    });
    return () => {
      cancelled = true;
    };
  }, [benchFrom, benchTo]);

  // --- Gráfico de evolução (+ ponto de hoje provisório) ---
  const chartData = useMemo(() => {
    // Ponto de HOJE sempre com os valores atuais (o gravado pode estar
    // defasado até o upsert do dia concluir); dias passados como gravados.
    const points = snapshots.map((s) =>
      s.date === today && total > 0
        ? { date: today, total, acoes: values.ACOES, fiis: values.FIIS, outros: values.OUTROS, label: dateLabel(today) }
        : { ...s, label: dateLabel(s.date) },
    );
    // Ponto da abertura do consolidado: gráfico começa nela, não hoje.
    const opening = openingPatrimonyPoint(transactions);
    if (opening && !points.some((pt) => pt.date <= opening.date)) {
      points.unshift({
        date: opening.date,
        total: opening.total,
        acoes: 0,
        fiis: 0,
        outros: 0,
        label: dateLabel(opening.date),
      });
    }
    if (total > 0 && !hasSnapshot(snapshots, today)) {
      points.push({
        date: today,
        total,
        acoes: values.ACOES,
        fiis: values.FIIS,
        outros: values.OUTROS,
        label: dateLabel(today),
      });
    }
    return points;
  }, [snapshots, today, total, values, transactions]);

  const markers = useMemo(() => {
    return contributionMarkers(transactions)
      .map((m) => {
        const point = chartData.find((p) => p.date.slice(0, 7) >= m.month);
        return point ? { ...m, date: point.date, total: point.total } : null;
      })
      .filter((m): m is NonNullable<typeof m> => m != null);
  }, [transactions, chartData]);

  if (perf.status === 'insufficient' && chartData.length === 0) return null;

  const legCard = (label: string, leg: BenchmarkLeg | null | undefined, monthly: boolean) => (
    <div className="bg-white/5 border border-white/10 rounded-2xl p-4 space-y-1">
      <p className="text-zinc-500 text-[10px] font-black uppercase tracking-widest">{label}</p>
      {leg ? (
        <>
          <p className="text-white text-2xl font-black">{pct(leg.accumulatedPct)}</p>
          <p className="text-zinc-500 text-xs">
            no período
            {leg.annualizedPct != null && <> · {pct(leg.annualizedPct)} a.a.</>}
          </p>
          <p className="text-zinc-600 text-[11px]">
            {leg.source} ·{' '}
            {monthly
              ? `meses de ${monthLabel(leg.firstDate)} a ${monthLabel(leg.lastDate)}`
              : `até ${dateLabel(leg.lastDate)}`}{' '}
            · atualizado em {new Date(leg.updatedAt).toLocaleDateString('pt-BR')}
            {leg.stale && ' · dado em cache (fonte indisponível agora)'}
          </p>
        </>
      ) : (
        <p className="text-zinc-500 text-sm">
          {benchmarkFailed || benchmark
            ? 'Indisponível agora — a fonte do Banco Central não respondeu. Sem número inventado.'
            : 'Consultando o Banco Central…'}
        </p>
      )}
    </div>
  );

  return (
    <section className="bg-zinc-900/40 border border-white/10 rounded-[2rem] p-6 md:p-8 space-y-6">
      <h2 className="text-white font-black uppercase tracking-widest text-sm flex items-center gap-2">
        <Scale size={18} className="text-emerald-500" /> Rentabilidade × CDI × IPCA
      </h2>

      {perf.status === 'insufficient' ? (
        <p className="text-zinc-500 text-sm">
          Importe ou lance suas operações para ver a rentabilidade ponderada pelo dinheiro
          (XIRR) comparada ao CDI e ao IPCA no mesmo período.
        </p>
      ) : (
        <>
          <p className="text-zinc-500 text-sm">
            Período: {perf.startDate && dateLabel(perf.startDate)} a {dateLabel(perf.endDate)} (
            {perf.days} dias) · aportado {money(perf.totalIn)} · resgates e proventos{' '}
            {money(perf.totalOut)} · posição atual {money(perf.terminalValue)} (ações e FIIs;
            outros ativos manuais ficam fora por não terem fluxo registrado).
          </p>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-2xl p-4 space-y-1">
              <p className="text-emerald-400 text-[10px] font-black uppercase tracking-widest">
                Sua carteira
              </p>
              {perf.xirrAnnualPct != null ? (
                <>
                  <p className="text-white text-2xl font-black">{pct(perf.xirrAnnualPct)} a.a.</p>
                  <p className="text-zinc-500 text-xs">
                    XIRR (ponderada pelo dinheiro) · resultado {money(perf.resultBrl)}
                    {perf.resultPctOnIn != null && (
                      <> ({pct(perf.resultPctOnIn)} sobre o aportado)</>
                    )}
                  </p>
                </>
              ) : (
                <>
                  <p className="text-white text-2xl font-black">
                    {perf.status === 'incomplete' ? 'Base incompleta' : money(perf.resultBrl)}
                  </p>
                  <p className="text-zinc-500 text-xs">
                    {perf.status === 'incomplete'
                      ? 'rentabilidade não calculada — importe a posição completa para não mostrar número enganoso'
                      : 'resultado no período'}
                    {perf.resultPctOnIn != null && (
                      <> · {pct(perf.resultPctOnIn)} sobre o aportado</>
                    )}
                  </p>
                  {perf.status === 'short' && (
                    <p className="text-amber-400 text-[11px]">
                      Histórico curto ({perf.days} dias): não anualizamos — taxa anual de poucos
                      dias seria enganosa. A comparação anual aparece a partir de 30 dias.
                    </p>
                  )}
                </>
              )}
              <p className="text-zinc-600 text-[11px]">
                Base: suas transações + proventos pagos + posição atual a preço de mercado.
              </p>
            </div>
            {legCard('CDI', benchmark?.cdi, false)}
            {legCard('IPCA', benchmark?.ipca, true)}
          </div>

          {benchmark?.clampedFrom && (
            <p className="text-amber-400 text-xs flex items-center gap-2">
              <AlertTriangle size={14} /> Benchmark limitado a {dateLabel(benchmark.clampedFrom)}{' '}
              (janela máxima de 10 anos da fonte do Banco Central).
            </p>
          )}
          {assetsWithoutPrice > 0 && (
            <p className="text-amber-400 text-xs flex items-center gap-2">
              <AlertTriangle size={14} /> {assetsWithoutPrice} ativo(s) sem cotação atual salva —
              a posição atual (e a rentabilidade) pode estar subestimada.
            </p>
          )}
          {perf.warnings.map((w) => (
            <p key={w} className="text-amber-400 text-xs flex items-center gap-2">
              <AlertTriangle size={14} /> {w}
            </p>
          ))}

          {perAsset.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-zinc-500 text-[10px] font-black uppercase tracking-widest text-left">
                    <th className="py-2 pr-4">Ativo</th>
                    <th className="py-2 pr-4">Aportado</th>
                    <th className="py-2 pr-4">Resultado</th>
                    <th className="py-2">Rentabilidade</th>
                  </tr>
                </thead>
                <tbody>
                  {perAsset.slice(0, 10).map(({ symbol, perf: p }) => (
                    <tr key={symbol} className="border-t border-white/5 text-zinc-300">
                      <td className="py-2 pr-4 font-bold text-white">{symbol}</td>
                      <td className="py-2 pr-4">{money(p.totalIn)}</td>
                      <td className="py-2 pr-4">{money(p.resultBrl)}</td>
                      <td className="py-2">
                        {p.xirrAnnualPct != null
                          ? `${pct(p.xirrAnnualPct)} a.a.`
                          : p.status === 'short'
                            ? `período curto (${p.days} dias)`
                            : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {perAsset.length > 10 && (
                <p className="text-zinc-600 text-xs mt-2">
                  Mostrando os 10 maiores por posição atual, de {perAsset.length} ativos com
                  aportes registrados.
                </p>
              )}
            </div>
          )}
        </>
      )}

      <div className="space-y-3">
        <h3 className="text-white font-black uppercase tracking-widest text-xs flex items-center gap-2">
          <LineChartIcon size={16} className="text-emerald-500" /> Evolução do patrimônio
        </h3>
        {chartData.length < 2 ? (
          <p className="text-zinc-500 text-sm">
            O gráfico começa na abertura do consolidado (quando importada) e ganha um ponto
            por dia de acesso: gravamos o patrimônio do dia (ações, FIIs e outros ativos) —
            sem depender de cotação histórica de terceiros.
          </p>
        ) : (
          <>
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" />
                  <XAxis dataKey="label" tick={{ fill: '#71717a', fontSize: 11 }} />
                  <YAxis
                    tick={{ fill: '#71717a', fontSize: 11 }}
                    tickFormatter={(v: number) =>
                      v.toLocaleString('pt-BR', { notation: 'compact' })
                    }
                    width={64}
                  />
                  <Tooltip
                    formatter={(value: number, name: string) => [money(value), name]}
                    contentStyle={{
                      background: '#18181b',
                      border: '1px solid rgba(255,255,255,0.1)',
                      borderRadius: 12,
                      color: '#fff',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="total"
                    name="Patrimônio"
                    stroke="#10b981"
                    fill="rgba(16,185,129,0.18)"
                    strokeWidth={2}
                  />
                  {markers.map((m) => (
                    <ReferenceDot
                      key={m.month}
                      x={dateLabel(m.date)}
                      y={m.total}
                      r={4}
                      fill="#f59e0b"
                      stroke="#18181b"
                    />
                  ))}
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <p className="text-zinc-600 text-[11px]">
              Desde a abertura do consolidado + um ponto por dia de acesso ({chartData.length} ponto(s); o de hoje
              acompanha a carteira e os preços atuais).
              {markers.length > 0 && (
                <>
                  {' '}
                  Pontos âmbar = meses com aporte líquido (
                  {markers
                    .slice(-6)
                    .map((m) => `${monthLabel(m.month)}: ${money(m.netBrl)}`)
                    .join(' · ')}
                  ).
                </>
              )}
            </p>
          </>
        )}
      </div>
    </section>
  );
};
