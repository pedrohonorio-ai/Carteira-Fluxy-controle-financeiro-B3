import React, { useMemo, useState } from 'react';
import { AlertTriangle, Calculator, Copy, Check, Gauge, Info } from 'lucide-react';
import { Asset, Dividend, Transaction } from '../types';
import {
  EXEMPTION_LIMIT,
  annualReport,
  annualReportText,
  classifySymbol,
  monthTaxSummary,
  monthlyTaxHistory,
  simulateSale,
  todayInSaoPaulo,
  type AssetTypeMap,
} from '../lib/ledger';

/**
 * IR camada 1 (Onda A, rodada 5): isentômetro + "e se eu vender?" +
 * relatório anual de apoio + metodologia.
 *
 * Ferramenta de cálculo rotulada como ESTIMATIVA — não apura, não gera
 * DARF e não substitui contador. Trava CVM: mostra a conta da venda
 * hipotética; nunca recomenda vender ou não vender. Origem de todos os
 * números: transações e proventos do livro-razão do próprio usuário.
 */

const money = (n: number) =>
  n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const monthLabel = (month: string) =>
  new Date(`${month}-15T12:00:00Z`).toLocaleDateString('pt-BR', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  });

interface TaxPanelProps {
  assets: Asset[];
  transactions: Transaction[];
  dividends: Dividend[];
}

const card =
  'bg-zinc-900/50 border border-white/10 rounded-[2rem] p-6 md:p-8 backdrop-blur-2xl';
const label = 'text-[10px] font-black uppercase tracking-widest text-zinc-500';
const input =
  'w-full bg-black/50 border border-white/10 rounded-xl px-4 py-3 text-sm text-white focus:outline-none focus:border-emerald-500/50 transition-all';

export const TaxPanel: React.FC<TaxPanelProps> = ({ assets, transactions, dividends }) => {
  const today = todayInSaoPaulo();
  const currentMonth = today.slice(0, 7);

  const assetTypes = useMemo<AssetTypeMap>(() => {
    const map: AssetTypeMap = {};
    for (const a of assets) map[a.symbol.toUpperCase()] = a.type;
    return map;
  }, [assets]);

  const current = useMemo(
    () => monthTaxSummary(transactions, currentMonth, assetTypes),
    [transactions, currentMonth, assetTypes],
  );
  const history = useMemo(
    () => monthlyTaxHistory(transactions, assetTypes).filter((m) => m.month !== currentMonth),
    [transactions, assetTypes, currentMonth],
  );

  // Simulador
  const heldAssets = useMemo(
    () => assets.filter((a) => a.quantity > 0).sort((a, b) => a.symbol.localeCompare(b.symbol)),
    [assets],
  );
  const [simSymbol, setSimSymbol] = useState('');
  const [simMode, setSimMode] = useState<'quantidade' | 'valor'>('quantidade');
  const [simAmount, setSimAmount] = useState('');
  const [simPrice, setSimPrice] = useState('');
  const [simFees, setSimFees] = useState('0');
  const selectedAsset = heldAssets.find((a) => a.symbol === simSymbol);
  const effectivePrice =
    parseFloat(simPrice.replace(',', '.')) || selectedAsset?.currentPrice || 0;
  const amount = parseFloat(simAmount.replace(',', '.')) || 0;
  const simQuantity =
    simMode === 'quantidade' ? amount : effectivePrice > 0 ? amount / effectivePrice : 0;
  const simulation =
    simSymbol && simQuantity > 0 && effectivePrice > 0
      ? simulateSale(
          transactions,
          {
            symbol: simSymbol,
            quantity: simQuantity,
            price: effectivePrice,
            fees: parseFloat(simFees.replace(',', '.')) || 0,
            today,
          },
          assetTypes,
        )
      : null;

  // Relatório anual
  const currentYear = Number(today.slice(0, 4));
  const [reportYear, setReportYear] = useState(currentYear - 1);
  const report = useMemo(
    () => annualReport(transactions, dividends, reportYear),
    [transactions, dividends, reportYear],
  );
  const [copied, setCopied] = useState(false);
  const copyReport = async () => {
    await navigator.clipboard.writeText(annualReportText(report));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const pctUsed = Math.min(100, (current.stocks.salesTotal / EXEMPTION_LIMIT) * 100);

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3 bg-amber-500/10 border border-amber-500/30 rounded-3xl p-5">
        <Info className="text-amber-400 shrink-0 mt-0.5" size={18} />
        <p className="text-xs text-amber-100/90 leading-relaxed">
          <strong>Estimativa, não apuração.</strong> Os números abaixo são calculados das
          transações e proventos do seu livro-razão no Fluxy. Não geram DARF, não substituem
          contador e a responsabilidade de declarar e pagar é sua. Se o histórico estiver
          incompleto, a estimativa também estará — confira com a posição oficial da B3.
        </p>
      </div>

      {/* Isentômetro */}
      <section className={card}>
        <div className="flex items-center gap-3 mb-2">
          <Gauge className="text-emerald-500" size={22} />
          <h2 className="text-lg font-black text-white tracking-tight">
            Isentômetro — {monthLabel(currentMonth)}
          </h2>
        </div>
        <p className="text-xs text-zinc-500 mb-6">
          Vendas de <strong>ações</strong> no mês até {money(EXEMPTION_LIMIT)} (total vendido,
          não o lucro) são isentas. Passou disso, o lucro do mês inteiro é tributado a 15%.
        </p>
        <div className="flex flex-wrap items-end justify-between gap-2 mb-2">
          <span className="text-3xl font-black text-white">{money(current.stocks.salesTotal)}</span>
          <span className={label}>de {money(EXEMPTION_LIMIT)} vendidos em ações</span>
        </div>
        <div className="h-3 rounded-full bg-white/5 overflow-hidden mb-3">
          <div
            className={`h-full rounded-full transition-all ${
              current.stocks.exempt ? 'bg-emerald-500' : 'bg-red-500'
            }`}
            style={{ width: `${pctUsed}%` }}
          />
        </div>
        {current.stocks.exempt ? (
          <p className="text-sm text-emerald-400 font-bold">
            Dentro da isenção — ainda cabem {money(current.stocks.exemptionRemaining)} em vendas
            de ações neste mês.
          </p>
        ) : (
          <p className="text-sm text-red-400 font-bold">
            Isenção estourada neste mês — imposto estimado sobre o lucro do mês:{' '}
            {money(current.stocks.estimatedTax)} (15% de {money(Math.max(0, current.stocks.result))}).
          </p>
        )}

        <div className="grid md:grid-cols-3 gap-4 mt-6">
          <div className="bg-black/30 border border-white/5 rounded-2xl p-4">
            <p className={label}>Ações (swing)</p>
            <p className="text-white font-black mt-1">{money(current.stocks.salesTotal)} vendidos</p>
            <p className="text-xs text-zinc-500">
              Resultado do mês: {money(current.stocks.result)} · {current.stocks.salesCount} venda(s)
            </p>
          </div>
          <div className="bg-black/30 border border-white/5 rounded-2xl p-4">
            <p className={label}>FIIs (sem isenção, 20%)</p>
            <p className="text-white font-black mt-1">{money(current.fiis.salesTotal)} vendidos</p>
            <p className="text-xs text-zinc-500">
              Resultado: {money(current.fiis.result)} · imposto estimado{' '}
              {money(current.fiis.estimatedTax)}
            </p>
          </div>
          <div className="bg-black/30 border border-white/5 rounded-2xl p-4">
            <p className={label}>Day trade detectado</p>
            <p className="text-white font-black mt-1">{money(current.dayTrade.salesTotal)} vendidos</p>
            <p className="text-xs text-zinc-500">
              {current.dayTrade.detected
                ? 'Fora do cálculo simplificado (20%, sem isenção, cesta separada).'
                : 'Nenhum neste mês.'}
            </p>
          </div>
        </div>
        {current.unsupported.salesCount > 0 && (
          <p className="text-xs text-amber-400 mt-4 flex items-center gap-2">
            <AlertTriangle size={14} />
            Não suportado neste cálculo: {current.unsupported.symbols.join(', ')} (
            {money(current.unsupported.salesTotal)} vendidos) — opções, BDRs e ETFs ficam fora.
          </p>
        )}
        {current.incomplete && (
          <p className="text-xs text-amber-400 mt-2 flex items-center gap-2">
            <AlertTriangle size={14} />
            Há venda sem custo conhecido no histórico — o resultado do mês está incompleto.
            Importe o extrato completo ou lance a compra faltante.
          </p>
        )}
      </section>

      {/* Histórico mensal */}
      {history.length > 0 && (
        <section className={card}>
          <h2 className="text-lg font-black text-white tracking-tight mb-4">Meses anteriores</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left border-b border-white/10">
                  <th className={`${label} py-2 pr-4`}>Mês</th>
                  <th className={`${label} py-2 pr-4`}>Ações vendidas</th>
                  <th className={`${label} py-2 pr-4`}>Situação</th>
                  <th className={`${label} py-2 pr-4`}>FIIs vendidos</th>
                  <th className={`${label} py-2`}>Imposto estimado</th>
                </tr>
              </thead>
              <tbody>
                {history.map((m) => (
                  <tr key={m.month} className="border-b border-white/5 text-zinc-300">
                    <td className="py-2 pr-4 capitalize">{monthLabel(m.month)}</td>
                    <td className="py-2 pr-4">{money(m.stocks.salesTotal)}</td>
                    <td className="py-2 pr-4">
                      {m.stocks.salesTotal === 0 ? (
                        <span className="text-zinc-500">sem venda de ações</span>
                      ) : m.stocks.exempt ? (
                        <span className="text-emerald-400 font-bold">isento</span>
                      ) : (
                        <span className="text-red-400 font-bold">tributável</span>
                      )}
                      {m.dayTrade.detected && (
                        <span className="text-amber-400"> · day trade</span>
                      )}
                    </td>
                    <td className="py-2 pr-4">{money(m.fiis.salesTotal)}</td>
                    <td className="py-2">
                      {money(m.stocks.estimatedTax + m.fiis.estimatedTax)}
                      {m.incomplete && <span className="text-amber-400"> (incompleto)</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Simulador */}
      <section className={card}>
        <div className="flex items-center gap-3 mb-2">
          <Calculator className="text-emerald-500" size={22} />
          <h2 className="text-lg font-black text-white tracking-tight">E se eu vender?</h2>
        </div>
        <p className="text-xs text-zinc-500 mb-6">
          Mostra a conta de uma venda hipotética com o seu custo médio atual. Não é recomendação
          de vender ou de não vender — a decisão é sua.
        </p>
        <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className={label}>Ativo</label>
            <select
              className={input}
              value={simSymbol}
              onChange={(e) => {
                setSimSymbol(e.target.value);
                setSimPrice('');
              }}
            >
              <option value="">Escolha…</option>
              {heldAssets.map((a) => (
                <option key={a.symbol} value={a.symbol}>
                  {a.symbol} ({a.quantity} un.)
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={label}>Vender por</label>
            <div className="flex gap-2 mt-1">
              {(['quantidade', 'valor'] as const).map((mode) => (
                <button
                  key={mode}
                  onClick={() => setSimMode(mode)}
                  className={`flex-1 py-3 rounded-xl text-[10px] font-black uppercase tracking-widest border transition-all ${
                    simMode === mode
                      ? 'bg-emerald-500 text-black border-emerald-500'
                      : 'bg-black/50 text-zinc-400 border-white/10'
                  }`}
                >
                  {mode === 'quantidade' ? 'Quantidade' : 'Valor R$'}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className={label}>
              {simMode === 'quantidade' ? 'Quantidade' : 'Valor bruto (R$)'}
            </label>
            <input
              className={input}
              inputMode="decimal"
              placeholder="0"
              value={simAmount}
              onChange={(e) => setSimAmount(e.target.value)}
            />
          </div>
          <div>
            <label className={label}>
              Preço unitário (R$){selectedAsset ? ` — atual ${money(selectedAsset.currentPrice)}` : ''}
            </label>
            <input
              className={input}
              inputMode="decimal"
              placeholder={selectedAsset ? String(selectedAsset.currentPrice) : '0'}
              value={simPrice}
              onChange={(e) => setSimPrice(e.target.value)}
            />
          </div>
          <div>
            <label className={label}>Taxas da venda (R$)</label>
            <input
              className={input}
              inputMode="decimal"
              value={simFees}
              onChange={(e) => setSimFees(e.target.value)}
            />
          </div>
        </div>

        {simulation && (
          <div className="mt-6 bg-black/30 border border-white/5 rounded-2xl p-5 space-y-2 text-sm text-zinc-300">
            <p>
              Vender <strong className="text-white">{simulation.quantity.toLocaleString('pt-BR', { maximumFractionDigits: 4 })}</strong>{' '}
              de <strong className="text-white">{simulation.symbol}</strong> a{' '}
              {money(simulation.price)} = <strong className="text-white">{money(simulation.gross)}</strong>
              {simulation.averageCost != null && (
                <> · custo médio {money(simulation.averageCost)}</>
              )}
            </p>
            {simulation.estimatedResult != null && (
              <p>
                Resultado estimado da venda:{' '}
                <strong className={simulation.estimatedResult >= 0 ? 'text-emerald-400' : 'text-red-400'}>
                  {money(simulation.estimatedResult)}
                </strong>
              </p>
            )}
            <p>
              Vendas do mês nesta cesta: {money(simulation.monthSalesBefore)} →{' '}
              <strong className="text-white">{money(simulation.monthSalesAfter)}</strong>
              {simulation.exemptAfter != null &&
                (simulation.exemptAfter ? (
                  <span className="text-emerald-400 font-bold"> · continua isento</span>
                ) : (
                  <span className="text-red-400 font-bold">
                    {' '}· estoura a isenção de {money(EXEMPTION_LIMIT)}
                  </span>
                ))}
            </p>
            {simulation.estimatedTax != null && (
              <p>
                Imposto estimado adicional desta venda:{' '}
                <strong className="text-white">{money(simulation.estimatedTax)}</strong>
                {simulation.assetClass === 'ACAO' ? ' (15% swing)' : ' (20% FII)'} · líquido
                estimado: <strong className="text-white">{money(simulation.estimatedNet ?? 0)}</strong>
              </p>
            )}
            {simulation.warnings.map((w) => (
              <p key={w} className="text-amber-400 text-xs flex items-center gap-2">
                <AlertTriangle size={14} className="shrink-0" /> {w}
              </p>
            ))}
            <p className="text-xs text-zinc-500 pt-2">
              Estimativa: não considera prejuízo acumulado de meses anteriores, IRRF de
              corretagem nem outras corretoras/contas. Taxas são as que você informou acima.
            </p>
          </div>
        )}
      </section>

      {/* Relatório anual */}
      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <h2 className="text-lg font-black text-white tracking-tight">
            Relatório anual (apoio à declaração)
          </h2>
          <div className="flex items-center gap-2">
            <select
              className="bg-black/50 border border-white/10 rounded-xl px-3 py-2 text-sm text-white"
              value={reportYear}
              onChange={(e) => setReportYear(Number(e.target.value))}
            >
              {[currentYear, currentYear - 1, currentYear - 2, currentYear - 3].map((y) => (
                <option key={y} value={y}>
                  Ano-base {y}
                </option>
              ))}
            </select>
            <button
              onClick={copyReport}
              className="flex items-center gap-2 bg-emerald-500 text-black font-black px-4 py-2 rounded-xl text-[10px] uppercase tracking-widest hover:bg-emerald-400 transition-all"
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? 'Copiado' : 'Copiar'}
            </button>
          </div>
        </div>
        <pre className="whitespace-pre-wrap text-xs text-zinc-300 bg-black/30 border border-white/5 rounded-2xl p-5 leading-relaxed">
          {annualReportText(report)}
        </pre>
      </section>

      {/* Metodologia */}
      <section className={card}>
        <h2 className="text-lg font-black text-white tracking-tight mb-4">
          Metodologia — como a conta é feita
        </h2>
        <ul className="space-y-3 text-sm text-zinc-400 leading-relaxed list-disc pl-5">
          <li>
            <strong className="text-zinc-200">Isenção de ações:</strong> soma das vendas de
            ações (swing) no mês até {money(EXEMPTION_LIMIT)} = isento. Acima disso, 15% sobre
            o lucro líquido do mês inteiro (lucros menos prejuízos do próprio mês).
          </li>
          <li>
            <strong className="text-zinc-200">FIIs:</strong> sem isenção; 20% sobre o lucro do
            mês, em cesta separada — prejuízo de FII nunca abate lucro de ação, e vice-versa.
          </li>
          <li>
            <strong className="text-zinc-200">Day trade</strong> (compra e venda do mesmo ativo
            no mesmo dia) é apenas detectado e separado: 20%, sem isenção e cesta própria —
            fora deste cálculo simplificado.
          </li>
          <li>
            <strong className="text-zinc-200">Não suportado:</strong> opções, BDRs, ETFs,
            aluguel de ações e eventos complexos aparecem com aviso e ficam fora das cestas.
            Ticker terminado em 11 é tratado como FII salvo cadastro diferente na carteira
            (atenção a units).
          </li>
          <li>
            <strong className="text-zinc-200">Custo médio:</strong> compras com taxas e custo
            atribuído de bonificação entram no custo; bonificação/desdobramento/grupamento e
            transferência de custódia não contam como venda.
          </li>
          <li>
            <strong className="text-zinc-200">Limites desta estimativa:</strong> não considera
            prejuízo acumulado de meses anteriores, IRRF retido na nota, operações em outras
            corretoras, nem regras novas de 2026 sobre dividendos altos (retenção de 10% acima
            de R$ 50 mil/mês da mesma empresa) e tributação mínima anual — fora do escopo.
            Venda sem custo conhecido no histórico é sinalizada, nunca inventada.
          </li>
          <li>
            <strong className="text-zinc-200">Origem dos números:</strong> transações e
            proventos do seu livro-razão no Fluxy. Histórico incompleto = estimativa
            incompleta; a conferência com a posição oficial da B3 é a outra metade da
            confiança.
          </li>
        </ul>
        <p className="text-xs text-zinc-500 mt-4">
          Classificação atual dos seus ativos:{' '}
          {heldAssets
            .map((a) => `${a.symbol} = ${classifySymbol(a.symbol, assetTypes[a.symbol]).assetClass === 'FII' ? 'FII' : classifySymbol(a.symbol, assetTypes[a.symbol]).assetClass === 'ACAO' ? 'ação' : 'não suportado'}`)
            .join(' · ') || 'nenhum ativo em carteira.'}
        </p>
      </section>
    </div>
  );
};
