import React, { useEffect, useMemo, useState } from 'react';
import { CalendarClock, PiggyBank, Target, TrendingUp } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Dividend, Transaction, UserProfile } from '../types';
import { auth } from '../firebase';
import { portfolioService } from '../services/portfolioService';
import {
  buildIncomeEvents,
  goalProgress,
  incomeSummary,
  monthlyIncome,
  projectNext12Months,
  todayInSaoPaulo,
} from '../lib/ledger';

/**
 * Salário de dividendos (Onda A, rodada 2): quanto a carteira paga por
 * mês, por data de pagamento e posição na data-com. Recebido e anunciado
 * são fatos; a projeção de 12 meses é estimativa rotulada com a base.
 * Sem recomendação de compra/venda (trava CVM).
 */

const money = (n: number) =>
  n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const monthLabel = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleDateString('pt-BR', {
    month: 'short',
    year: '2-digit',
    timeZone: 'UTC',
  });
};
const dateLabel = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('pt-BR', { timeZone: 'UTC' });

const TYPE_LABEL: Record<string, string> = {
  DIVIDEND: 'Dividendo',
  JCP: 'JCP',
  RENDIMENTO: 'Rendimento',
};
const ORIGIN_LABEL: Record<string, string> = {
  b3: 'extrato B3',
  brapi: 'brapi',
  manual: 'manual',
};

interface DividendSalaryProps {
  dividends: Dividend[];
  transactions: Transaction[];
}

export const DividendSalary: React.FC<DividendSalaryProps> = ({ dividends, transactions }) => {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [goalInput, setGoalInput] = useState('');
  const [savingGoal, setSavingGoal] = useState(false);
  const [goalMessage, setGoalMessage] = useState<string | null>(null);

  useEffect(() => {
    const user = auth.currentUser;
    if (!user) return;
    return portfolioService.subscribeToProfile(user.uid, setProfile);
  }, []);

  const today = todayInSaoPaulo();
  const events = useMemo(
    () => buildIncomeEvents(dividends, transactions, today),
    [dividends, transactions, today],
  );
  const summary = useMemo(() => incomeSummary(events, today), [events, today]);
  const projection = useMemo(
    () => projectNext12Months(dividends, transactions, today),
    [dividends, transactions, today],
  );
  const goal = profile?.metaRendaMensal ?? null;
  const progress = goalProgress(summary.monthlyAverage12, goal);

  const chartData = useMemo(() => {
    const [y, m] = summary.currentMonth.split('-').map(Number);
    const fromDate = new Date(Date.UTC(y!, m! - 12, 1));
    const from = `${fromDate.getUTCFullYear()}-${String(fromDate.getUTCMonth() + 1).padStart(2, '0')}`;
    const past = monthlyIncome(events, from, summary.currentMonth).map((row) => ({
      label: monthLabel(row.month),
      total: row.recebido,
      kind: 'recebido' as const,
    }));
    const future = projection.months.map((row) => ({
      label: monthLabel(row.month),
      total: row.estimated,
      kind: 'estimativa' as const,
    }));
    return [...past, ...future];
  }, [events, projection, summary.currentMonth]);

  async function saveGoal() {
    const user = auth.currentUser;
    if (!user) return;
    const value = Number(goalInput.replace(/\./g, '').replace(',', '.'));
    if (!(value > 0)) {
      setGoalMessage('Informe uma meta mensal maior que zero (ex.: 1.000).');
      return;
    }
    setSavingGoal(true);
    setGoalMessage(null);
    try {
      await portfolioService.updateProfileSettings(user.uid, { metaRendaMensal: value });
      setGoalInput('');
      setGoalMessage(`Meta de ${money(value)}/mês salva.`);
    } catch {
      setGoalMessage('Não consegui salvar a meta. Tente de novo.');
    } finally {
      setSavingGoal(false);
    }
  }

  return (
    <section className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="p-2.5 bg-emerald-500/10 rounded-xl border border-emerald-500/20">
          <PiggyBank className="text-emerald-400" size={20} />
        </div>
        <div>
          <h2 className="text-2xl font-black text-white tracking-tight">Salário de dividendos</h2>
          <p className="text-[9px] font-black text-zinc-500 uppercase tracking-[0.2em] mt-0.5">
            Por data de pagamento · posição na data-com · fato separado de estimativa
          </p>
        </div>
      </div>

      {events.length === 0 && (
        <p className="text-zinc-500 text-sm leading-relaxed bg-zinc-900/40 border border-white/10 rounded-3xl p-6">
          Nenhum provento calculado ainda. Atualize os proventos (brapi) ou importe o extrato de
          movimentação/proventos da B3 em Importar/Exportar — o salário é calculado sobre a sua
          posição na data-com de cada pagamento, a partir das suas transações.
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-zinc-900/40 border border-zinc-800/50 p-5 rounded-2xl">
          <p className="text-[8px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-2">
            Recebido neste mês (fato)
          </p>
          <p className="text-xl font-black text-emerald-400">{money(summary.currentMonthRecebido)}</p>
          {summary.currentMonthAnunciado > 0 && (
            <p className="text-zinc-500 text-xs mt-1">
              + {money(summary.currentMonthAnunciado)} anunciado para este mês
            </p>
          )}
        </div>
        <div className="bg-zinc-900/40 border border-zinc-800/50 p-5 rounded-2xl">
          <p className="text-[8px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-2">
            {summary.hasFull12MonthHistory ? 'Média mensal · últimos 12 meses (fato)' : `Média mensal · ${summary.historyMonths} ${summary.historyMonths === 1 ? 'mês' : 'meses'} de histórico (fato)`}
          </p>
          <p className="text-xl font-black text-white">{money(summary.monthlyAverage12)}</p>
          <p className="text-zinc-500 text-xs mt-1">
            {money(summary.last12Recebido)} recebidos no período ÷ {summary.hasFull12MonthHistory ? 12 : summary.historyMonths} {summary.historyMonths === 1 ? 'mês' : 'meses'}
          </p>
        </div>
        <div className="bg-zinc-900/40 border border-zinc-800/50 p-5 rounded-2xl">
          <p className="text-[8px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-2 flex items-center gap-1">
            <TrendingUp size={12} /> Projeção próximos 12 meses (estimativa)
          </p>
          <p className="text-xl font-black text-sky-400">{money(projection.total12)}</p>
          <p className="text-zinc-500 text-xs mt-1">
            ≈ {money(projection.monthlyAverage)}/mês se repetir o ano anterior
          </p>
        </div>
        <div className="bg-zinc-900/40 border border-zinc-800/50 p-5 rounded-2xl">
          <p className="text-[8px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-2 flex items-center gap-1">
            <Target size={12} /> Meta de renda mensal
          </p>
          {goal ? (
            <>
              <p className="text-xl font-black text-white">
                {money(goal)}
                <span className="text-zinc-500 text-sm font-bold">
                  {' '}· {progress.pct != null ? `${Math.round(progress.pct * 100)}%` : ''}
                </span>
              </p>
              <div className="h-2 bg-zinc-800 rounded-full mt-2 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all"
                  style={{ width: `${Math.min(100, (progress.pct ?? 0) * 100)}%` }}
                />
              </div>
              <p className="text-zinc-500 text-xs mt-1">
                {progress.reached
                  ? 'Meta atingida pela média dos últimos 12 meses.'
                  : `Faltam ${money(progress.remaining)}/mês na média dos últimos 12 meses.`}
              </p>
            </>
          ) : (
            <p className="text-zinc-500 text-sm">Defina quanto quer receber por mês.</p>
          )}
          <div className="flex gap-2 mt-3">
            <input
              value={goalInput}
              inputMode="decimal"
              placeholder={goal ? 'Nova meta (R$)' : 'Meta (R$/mês)'}
              onChange={(e) => setGoalInput(e.target.value)}
              className="flex-1 min-w-0 bg-black/60 border border-white/15 rounded-xl px-3 py-2 text-white text-sm"
            />
            <button
              type="button"
              disabled={savingGoal || !goalInput}
              onClick={() => void saveGoal()}
              className="bg-emerald-500 text-black font-black px-4 py-2 rounded-xl text-sm disabled:opacity-40 hover:bg-emerald-400 transition-colors"
            >
              Salvar
            </button>
          </div>
          {goalMessage && <p className="text-zinc-400 text-xs mt-2">{goalMessage}</p>}
        </div>
      </div>

      <div className="bg-zinc-900/40 border border-zinc-800/50 p-6 rounded-3xl">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 mb-4">
          <h3 className="text-white font-black">Fluxo mensal</h3>
          <span className="text-xs text-zinc-400 flex items-center gap-2">
            <span className="w-3 h-3 rounded bg-emerald-500 inline-block" /> Recebido (fato)
          </span>
          <span className="text-xs text-zinc-400 flex items-center gap-2">
            <span className="w-3 h-3 rounded bg-sky-500/50 inline-block" /> Projeção (estimativa)
          </span>
        </div>
        <div className="h-[240px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#27272a" vertical={false} opacity={0.3} />
              <XAxis
                dataKey="label"
                axisLine={false}
                tickLine={false}
                tick={{ fill: '#71717a', fontSize: 10, fontWeight: 700 }}
                interval={1}
              />
              <YAxis
                axisLine={false}
                tickLine={false}
                tick={{ fill: '#71717a', fontSize: 10, fontWeight: 700 }}
                tickFormatter={(v: number) => `R$ ${v}`}
                width={56}
              />
              <Tooltip
                cursor={{ fill: '#ffffff05' }}
                contentStyle={{
                  backgroundColor: 'rgba(24,24,27,0.95)',
                  border: '1px solid rgba(63,63,70,0.5)',
                  borderRadius: '16px',
                  color: '#fff',
                }}
                formatter={(value: number, _name: string, item: { payload?: { kind?: string } }) => [
                  money(value),
                  item.payload?.kind === 'estimativa' ? 'Estimativa' : 'Recebido',
                ]}
              />
              <Bar dataKey="total" radius={[6, 6, 0, 0]}>
                {chartData.map((row, i) => (
                  <Cell
                    key={i}
                    fill={row.kind === 'recebido' ? '#10b981' : '#0ea5e9'}
                    fillOpacity={row.kind === 'recebido' ? 1 : 0.45}
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        {summary.warning && (
          <p className="text-amber-400 text-xs leading-relaxed mt-3">{summary.warning}</p>
        )}
        <p className="text-zinc-500 text-xs leading-relaxed mt-3">{projection.basis}</p>
      </div>

      {summary.nextPayments.length > 0 && (
        <div className="bg-zinc-900/40 border border-zinc-800/50 p-6 rounded-3xl space-y-3">
          <h3 className="text-white font-black flex items-center gap-2">
            <CalendarClock size={18} className="text-emerald-400" /> Próximos pagamentos anunciados
            <span className="text-zinc-500 text-xs font-bold">(anunciado = já declarado pela empresa/fundo, pagamento futuro — ainda não caiu na conta; valor = por cota × sua posição na data-com)</span>
          </h3>
          <ul className="divide-y divide-white/5">
            {summary.nextPayments.slice(0, 12).map((e, i) => (
              <li key={`${e.symbol}-${e.paymentDate}-${e.type}-${i}`} className="py-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
                <span className="font-black text-white">{e.symbol}</span>
                <span className="text-zinc-400">
                  {TYPE_LABEL[e.type] ?? e.type} · paga em {dateLabel(e.paymentDate)}
                  {e.dataCom ? ` · data-com ${dateLabel(e.dataCom)}` : ''}
                </span>
                <span className="text-zinc-500">
                  {money(e.amountPerShare)}/cota × {e.quantityAtRecord.toLocaleString('pt-BR')} cotas
                  {' · '}{ORIGIN_LABEL[e.origin]}
                  {e.certainty === 'estimativa' ? ' · previsto' : ''}
                </span>
                <span className="ml-auto font-black text-emerald-400">{money(e.total)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};
