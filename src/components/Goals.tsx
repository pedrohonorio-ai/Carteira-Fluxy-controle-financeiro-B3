import React, { useEffect, useMemo, useState } from 'react';
import { Calculator, Landmark, Pencil, Plus, Target, Trash2, Wallet } from 'lucide-react';
import { Asset, UserProfile } from '../types';
import { auth } from '../firebase';
import { portfolioService } from '../services/portfolioService';
import {
  ALLOCATION_CLASSES,
  ALLOCATION_CLASS_LABEL,
  MANUAL_ASSET_CLASS_LABEL,
  SIMULATION_DEFAULT_ANNUAL_RATE_PCT,
  SIMULATION_DEFAULT_YIELD_PCT,
  allocationDeviation,
  classComposition,
  classValues,
  distributeContribution,
  incomeGoalPatrimony,
  manualAssetsTotal,
  monthsToReachGoal,
  patrimonyTotal,
  sanitizeManualAssets,
  sanitizeTargets,
  simulateContributions,
  validateTargets,
  type AllocationClass,
  type AllocationTargets,
  type ManualAsset,
  type ManualAssetClass,
} from '../lib/ledger';

/**
 * Metas por faixas + aporte guiado + outros ativos manuais
 * (Onda A, rodada 3). Trava CVM: toda comparação é contra a meta que o
 * próprio usuário definiu; o aporte guiado só distribui por classe (sem
 * sugerir venda nem ativo específico) e a simulação usa premissa
 * editável e rotulada — sem promessa de retorno.
 */

const money = (n: number) =>
  n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const pct = (n: number) => `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
const signedPp = (n: number) =>
  `${n > 0 ? '+' : ''}${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} p.p.`;
const dateLabel = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('pt-BR', { timeZone: 'UTC' });

/** "1.234,56" ou "1234.56" → número; vazio/inválido → null. */
function parseBR(raw: string): number | null {
  const s = raw.trim().replace(/\./g, '').replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const inputCls =
  'bg-black/40 border border-white/15 rounded-xl px-3 py-2 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500/60 w-full';
const sectionCls = 'bg-zinc-900/40 border border-white/10 rounded-[2rem] p-6 md:p-8 space-y-5';
const titleCls =
  'text-white font-black uppercase tracking-widest text-sm flex items-center gap-2';

interface GoalsProps {
  assets: Asset[];
}

export const Goals: React.FC<GoalsProps> = ({ assets }) => {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Formulário de outro ativo manual
  const [nome, setNome] = useState('');
  const [classe, setClasse] = useState<ManualAssetClass>('TESOURO_RENDA_FIXA');
  const [saldo, setSaldo] = useState('');
  const [editId, setEditId] = useState<string | null>(null);
  const [editSaldo, setEditSaldo] = useState('');

  // Faixas (rascunho local até salvar)
  const [draftTargets, setDraftTargets] = useState<Record<AllocationClass, string>>({
    ACOES: '',
    FIIS: '',
    OUTROS: '',
  });
  const [targetsTouched, setTargetsTouched] = useState(false);

  // Aporte guiado + simulador
  const [aporte, setAporte] = useState('');
  const [simMensal, setSimMensal] = useState('');
  const [simTaxa, setSimTaxa] = useState(String(SIMULATION_DEFAULT_ANNUAL_RATE_PCT));
  const [simMetaPatrimonio, setSimMetaPatrimonio] = useState('');
  const [simRendimento, setSimRendimento] = useState(String(SIMULATION_DEFAULT_YIELD_PCT));

  useEffect(() => {
    const user = auth.currentUser;
    if (!user) return;
    return portfolioService.subscribeToProfile(user.uid, setProfile);
  }, []);

  const outrosAtivos = useMemo(() => profile?.outrosAtivos ?? [], [profile]);
  const metas = useMemo(() => profile?.metasFaixas ?? {}, [profile]);

  useEffect(() => {
    if (targetsTouched) return;
    setDraftTargets({
      ACOES: metas.ACOES != null ? String(metas.ACOES).replace('.', ',') : '',
      FIIS: metas.FIIS != null ? String(metas.FIIS).replace('.', ',') : '',
      OUTROS: metas.OUTROS != null ? String(metas.OUTROS).replace('.', ',') : '',
    });
  }, [metas, targetsTouched]);

  const values = useMemo(
    () =>
      classValues({
        stocksValue: assets
          .filter((a) => a.type === 'STOCK')
          .reduce((acc, a) => acc + a.quantity * a.currentPrice, 0),
        fiisValue: assets
          .filter((a) => a.type === 'FII')
          .reduce((acc, a) => acc + a.quantity * a.currentPrice, 0),
        manualAssets: outrosAtivos,
      }),
    [assets, outrosAtivos],
  );
  const total = patrimonyTotal(values);
  const deviations = useMemo(() => allocationDeviation(values, metas), [values, metas]);
  const validation = validateTargets(metas);

  const draftParsed: AllocationTargets = useMemo(() => {
    const out: AllocationTargets = {};
    for (const c of ALLOCATION_CLASSES) {
      const n = parseBR(draftTargets[c]);
      if (n != null) out[c] = n;
    }
    return out;
  }, [draftTargets]);
  const draftValidation = validateTargets(draftParsed);

  const aporteValor = parseBR(aporte);
  const plan = useMemo(
    () => (aporteValor != null ? distributeContribution(values, metas, aporteValor) : null),
    [values, metas, aporteValor],
  );

  const composition = useMemo(() => {
    const byClass = (type: 'STOCK' | 'FII') =>
      classComposition(
        assets
          .filter((a) => a.type === type && a.quantity > 0)
          .map((a) => ({ symbol: a.symbol, valor: a.quantity * a.currentPrice })),
        total,
      );
    return { ACOES: byClass('STOCK'), FIIS: byClass('FII') };
  }, [assets, total]);

  // Simulador
  const sim = useMemo(() => {
    const mensal = parseBR(simMensal) ?? 0;
    const taxa = parseBR(simTaxa) ?? SIMULATION_DEFAULT_ANNUAL_RATE_PCT;
    const metaRenda = profile?.metaRendaMensal;
    const rendimento = parseBR(simRendimento) ?? SIMULATION_DEFAULT_YIELD_PCT;
    const metaPorRenda =
      metaRenda != null ? incomeGoalPatrimony(metaRenda, rendimento) : null;
    const meta = parseBR(simMetaPatrimonio) ?? metaPorRenda;
    const meses =
      meta != null
        ? monthsToReachGoal({ initial: total, monthly: mensal, annualRatePct: taxa, goal: meta })
        : null;
    const horizonte = meses != null && meses > 0 ? Math.min(meses, 600) : 120;
    const serie = simulateContributions({
      initial: total,
      monthly: mensal,
      annualRatePct: taxa,
      months: horizonte,
    }).filter((p) => p.month % 12 === 0 || p.month === horizonte);
    return { mensal, taxa, meta, metaPorRenda, meses, serie };
  }, [simMensal, simTaxa, simMetaPatrimonio, simRendimento, profile, total]);

  async function save(settings: Parameters<typeof portfolioService.updateProfileSettings>[1], ok: string) {
    const user = auth.currentUser;
    if (!user) return;
    setBusy(true);
    setMessage(null);
    try {
      await portfolioService.updateProfileSettings(user.uid, settings);
      setMessage(ok);
    } catch {
      setMessage('Não consegui salvar agora. Tente de novo em instantes.');
    } finally {
      setBusy(false);
    }
  }

  async function addManual() {
    const valor = parseBR(saldo);
    if (!nome.trim() || valor == null || valor < 0) {
      setMessage('Informe nome e saldo (maior ou igual a zero) do outro ativo.');
      return;
    }
    const novo: ManualAsset = {
      id: `manual-${Date.now()}`,
      nome: nome.trim(),
      classe,
      saldo: valor,
      atualizadoEm: new Date().toISOString().slice(0, 10),
    };
    await save(
      { outrosAtivos: sanitizeManualAssets([...outrosAtivos, novo]) },
      'Outro ativo cadastrado. Ele já entra no patrimônio e nas faixas.',
    );
    setNome('');
    setSaldo('');
  }

  async function updateManualSaldo(id: string) {
    const valor = parseBR(editSaldo);
    if (valor == null || valor < 0) {
      setMessage('Informe o novo saldo (maior ou igual a zero).');
      return;
    }
    const updated = outrosAtivos.map((a) =>
      a.id === id
        ? { ...a, saldo: valor, atualizadoEm: new Date().toISOString().slice(0, 10) }
        : a,
    );
    await save({ outrosAtivos: sanitizeManualAssets(updated) }, 'Saldo atualizado.');
    setEditId(null);
  }

  async function removeManual(id: string) {
    await save(
      { outrosAtivos: sanitizeManualAssets(outrosAtivos.filter((a) => a.id !== id)) },
      'Outro ativo removido.',
    );
  }

  async function saveTargets() {
    await save(
      { metasFaixas: sanitizeTargets(draftParsed) },
      'Faixas salvas. A comparação é sempre contra a meta que você definiu.',
    );
    setTargetsTouched(false);
  }

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <h1 className="text-2xl font-black text-white tracking-tight flex items-center gap-2">
          <Target className="text-emerald-500" /> Metas e aporte
        </h1>
        <p className="text-zinc-500 text-sm max-w-3xl">
          Patrimônio total de <strong className="text-zinc-200">{money(total)}</strong> somando
          ações, FIIs e outros ativos manuais. As faixas são suas: o Fluxy só compara a carteira
          com a meta que você definiu — sem recomendação de compra ou venda.
        </p>
        {message && <p className="text-emerald-400 text-sm">{message}</p>}
      </header>

      {/* Atual × alvo */}
      <section className={sectionCls}>
        <h2 className={titleCls}>
          <Target size={18} className="text-emerald-500" /> Atual × sua meta por classe
        </h2>
        {validation.definidas.length === 0 ? (
          <p className="text-zinc-500 text-sm">
            Você ainda não definiu faixas. Defina abaixo o % alvo de cada classe para ver o desvio
            e usar o aporte guiado.
          </p>
        ) : (
          !validation.fecha100 && (
            <p className="text-amber-400 text-sm">
              Suas faixas somam {pct(validation.soma)} (não 100%). O desvio abaixo usa os % como
              você definiu; no aporte guiado a distribuição é proporcional às faixas.
            </p>
          )
        )}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-zinc-500 text-xs uppercase tracking-widest">
                <th className="py-2 pr-4">Classe</th>
                <th className="py-2 pr-4">Valor atual</th>
                <th className="py-2 pr-4">% atual</th>
                <th className="py-2 pr-4">% alvo (seu)</th>
                <th className="py-2 pr-4">Desvio</th>
                <th className="py-2">Desvio em R$</th>
              </tr>
            </thead>
            <tbody>
              {deviations.map((d) => (
                <tr key={d.classe} className="border-t border-white/5 text-zinc-200">
                  <td className="py-3 pr-4 font-bold">{ALLOCATION_CLASS_LABEL[d.classe]}</td>
                  <td className="py-3 pr-4">{money(d.valor)}</td>
                  <td className="py-3 pr-4">{pct(d.pctAtual)}</td>
                  <td className="py-3 pr-4">{d.pctAlvo != null ? pct(d.pctAlvo) : '—'}</td>
                  <td className="py-3 pr-4">
                    {d.desvioPp != null ? signedPp(d.desvioPp) : 'sem meta'}
                  </td>
                  <td className="py-3">
                    {d.desvioReais != null
                      ? `${d.desvioReais > 0 ? '+' : ''}${money(d.desvioReais)}`
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-zinc-600 text-xs">
          Desvio positivo = classe acima da faixa que você definiu; negativo = abaixo. É uma foto
          da sua carteira contra a sua meta, não uma recomendação.
        </p>

        <div className="grid md:grid-cols-4 gap-3 items-end">
          {ALLOCATION_CLASSES.map((c) => (
            <label key={c} className="space-y-1 text-xs text-zinc-400">
              {ALLOCATION_CLASS_LABEL[c]} — % alvo
              <input
                className={inputCls}
                inputMode="decimal"
                placeholder="ex.: 50"
                value={draftTargets[c]}
                onChange={(e) => {
                  setTargetsTouched(true);
                  setDraftTargets((prev) => ({ ...prev, [c]: e.target.value }));
                }}
              />
            </label>
          ))}
          <button
            type="button"
            disabled={busy}
            onClick={() => void saveTargets()}
            className="bg-emerald-500 text-black font-black px-5 py-2.5 rounded-xl uppercase tracking-widest text-xs disabled:opacity-40 hover:bg-emerald-400 transition-colors"
          >
            Salvar faixas (soma {pct(draftValidation.soma)})
          </button>
        </div>
      </section>

      {/* Outros ativos manuais */}
      <section className={sectionCls}>
        <h2 className={titleCls}>
          <Landmark size={18} className="text-emerald-500" /> Outros ativos (manual)
        </h2>
        <p className="text-zinc-500 text-sm">
          O que o Fluxy ainda não cobre com cotação automática — Tesouro/renda fixa, CDB, fundos,
          cripto, exterior, caixa. Você digita o saldo e atualiza quando quiser; sem cotação
          automática e sem promessa de rentabilidade. Total manual:{' '}
          <strong className="text-zinc-200">{money(manualAssetsTotal(outrosAtivos))}</strong>.
        </p>
        {outrosAtivos.length > 0 && (
          <ul className="space-y-2">
            {outrosAtivos.map((a) => (
              <li
                key={a.id}
                className="flex flex-wrap items-center gap-3 bg-black/30 border border-white/5 rounded-2xl px-4 py-3 text-sm"
              >
                <div className="flex-1 min-w-[180px]">
                  <span className="text-zinc-100 font-bold">{a.nome}</span>{' '}
                  <span className="text-zinc-500">· {MANUAL_ASSET_CLASS_LABEL[a.classe]}</span>
                  <div className="text-zinc-600 text-xs">
                    atualizado em {dateLabel(a.atualizadoEm)}
                  </div>
                </div>
                {editId === a.id ? (
                  <>
                    <input
                      className={`${inputCls} max-w-[160px]`}
                      inputMode="decimal"
                      placeholder="Novo saldo"
                      value={editSaldo}
                      onChange={(e) => setEditSaldo(e.target.value)}
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void updateManualSaldo(a.id)}
                      className="bg-emerald-500 text-black font-black px-4 py-2 rounded-xl text-xs uppercase tracking-widest disabled:opacity-40"
                    >
                      Salvar saldo
                    </button>
                  </>
                ) : (
                  <>
                    <span className="text-zinc-100 font-bold">{money(a.saldo)}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setEditId(a.id);
                        setEditSaldo(String(a.saldo).replace('.', ','));
                      }}
                      className="text-zinc-400 hover:text-emerald-400"
                      aria-label={`Atualizar saldo de ${a.nome}`}
                    >
                      <Pencil size={16} />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void removeManual(a.id)}
                      className="text-zinc-400 hover:text-red-400 disabled:opacity-40"
                      aria-label={`Remover ${a.nome}`}
                    >
                      <Trash2 size={16} />
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="grid md:grid-cols-4 gap-3 items-end">
          <label className="space-y-1 text-xs text-zinc-400">
            Nome
            <input
              className={inputCls}
              placeholder="ex.: Tesouro Selic 2029"
              value={nome}
              onChange={(e) => setNome(e.target.value)}
            />
          </label>
          <label className="space-y-1 text-xs text-zinc-400">
            Classe
            <select
              className={inputCls}
              value={classe}
              onChange={(e) => setClasse(e.target.value as ManualAssetClass)}
            >
              {(Object.keys(MANUAL_ASSET_CLASS_LABEL) as ManualAssetClass[]).map((c) => (
                <option key={c} value={c} className="bg-zinc-900">
                  {MANUAL_ASSET_CLASS_LABEL[c]}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs text-zinc-400">
            Saldo atual (R$)
            <input
              className={inputCls}
              inputMode="decimal"
              placeholder="ex.: 10.000,00"
              value={saldo}
              onChange={(e) => setSaldo(e.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => void addManual()}
            className="bg-emerald-500 text-black font-black px-5 py-2.5 rounded-xl uppercase tracking-widest text-xs disabled:opacity-40 hover:bg-emerald-400 transition-colors flex items-center justify-center gap-2"
          >
            <Plus size={14} /> Cadastrar
          </button>
        </div>
      </section>

      {/* Aporte guiado */}
      <section className={sectionCls}>
        <h2 className={titleCls}>
          <Wallet size={18} className="text-emerald-500" /> Aporte guiado do mês
        </h2>
        <p className="text-zinc-500 text-sm">
          Informe quanto você vai aportar e o Fluxy calcula a distribuição entre as classes que
          mais aproxima a carteira das suas faixas — só aportes, sem sugerir venda nem ativo
          específico. A escolha do que comprar dentro de cada classe é sua.
        </p>
        <label className="space-y-1 text-xs text-zinc-400 block max-w-xs">
          Valor do aporte (R$)
          <input
            className={inputCls}
            inputMode="decimal"
            placeholder="ex.: 1.000,00"
            value={aporte}
            onChange={(e) => setAporte(e.target.value)}
          />
        </label>
        {aporteValor != null && aporteValor > 0 && !plan && (
          <p className="text-amber-400 text-sm">
            Defina suas faixas acima para o aporte guiado funcionar.
          </p>
        )}
        {plan && (
          <div className="space-y-4">
            {plan.normalizado && (
              <p className="text-amber-400 text-sm">
                Suas faixas somam {pct(plan.somaFaixas)}; a distribuição abaixo é proporcional a
                elas.
              </p>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-zinc-500 text-xs uppercase tracking-widest">
                    <th className="py-2 pr-4">Classe</th>
                    <th className="py-2 pr-4">Aporte nesta classe</th>
                    <th className="py-2 pr-4">Valor depois</th>
                    <th className="py-2 pr-4">% depois</th>
                    <th className="py-2">Desvio da sua meta</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.fatias.map((f) => (
                    <tr key={f.classe} className="border-t border-white/5 text-zinc-200">
                      <td className="py-3 pr-4 font-bold">{ALLOCATION_CLASS_LABEL[f.classe]}</td>
                      <td className="py-3 pr-4 text-emerald-400 font-bold">{money(f.aporte)}</td>
                      <td className="py-3 pr-4">{money(f.valorFinal)}</td>
                      <td className="py-3 pr-4">{pct(f.pctFinal)}</td>
                      <td className="py-3">{signedPp(f.desvioFinalPp)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-zinc-600 text-xs">
              Patrimônio de {money(plan.patrimonioAntes)} para {money(plan.patrimonioDepois)}{' '}
              depois do aporte. Classes sem faixa definida não recebem aporte.
            </p>
            {(['ACOES', 'FIIS'] as const).map(
              (c) =>
                composition[c].length > 0 && (
                  <div key={c} className="space-y-2">
                    <h3 className="text-zinc-300 font-bold text-sm">
                      Seus ativos em {ALLOCATION_CLASS_LABEL[c]} hoje (participação atual)
                    </h3>
                    <ul className="text-sm text-zinc-400 space-y-1">
                      {composition[c].map((i) => (
                        <li key={i.symbol} className="flex flex-wrap gap-x-3">
                          <span className="text-zinc-200 font-bold">{i.symbol}</span>
                          <span>{money(i.valor)}</span>
                          <span>{pct(i.pctClasse)} da classe</span>
                          <span>{pct(i.pctCarteira)} da carteira</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ),
            )}
            <p className="text-zinc-600 text-xs">
              A participação acima é só a foto atual dos ativos que você já tem — o Fluxy não
              indica qual comprar.
            </p>
          </div>
        )}
      </section>

      {/* Simulador */}
      <section className={sectionCls}>
        <h2 className={titleCls}>
          <Calculator size={18} className="text-emerald-500" /> Simulador de aportes
        </h2>
        <p className="text-zinc-500 text-sm">
          Simulação com premissas suas e editáveis: aporte no fim de cada mês, taxa anual assumida
          por você (padrão conservador de {pct(SIMULATION_DEFAULT_ANNUAL_RATE_PCT)} a.a.), sem
          impostos, taxas ou inflação. <strong className="text-zinc-300">Não é promessa de
          retorno</strong> — rentabilidade real varia e pode ser negativa.
        </p>
        <div className="grid md:grid-cols-4 gap-3">
          <label className="space-y-1 text-xs text-zinc-400">
            Aporte mensal (R$)
            <input
              className={inputCls}
              inputMode="decimal"
              placeholder="ex.: 1.000,00"
              value={simMensal}
              onChange={(e) => setSimMensal(e.target.value)}
            />
          </label>
          <label className="space-y-1 text-xs text-zinc-400">
            Taxa assumida (% a.a.)
            <input
              className={inputCls}
              inputMode="decimal"
              value={simTaxa}
              onChange={(e) => setSimTaxa(e.target.value)}
            />
          </label>
          <label className="space-y-1 text-xs text-zinc-400">
            Meta de patrimônio (R$, opcional)
            <input
              className={inputCls}
              inputMode="decimal"
              placeholder={
                sim.metaPorRenda != null
                  ? `pela meta de renda: ${money(sim.metaPorRenda)}`
                  : 'ex.: 500.000,00'
              }
              value={simMetaPatrimonio}
              onChange={(e) => setSimMetaPatrimonio(e.target.value)}
            />
          </label>
          <label className="space-y-1 text-xs text-zinc-400">
            Rendimento assumido p/ meta de renda (% a.a.)
            <input
              className={inputCls}
              inputMode="decimal"
              value={simRendimento}
              onChange={(e) => setSimRendimento(e.target.value)}
            />
          </label>
        </div>
        {profile?.metaRendaMensal != null && sim.metaPorRenda != null && (
          <p className="text-zinc-500 text-sm">
            Sua meta de renda de {money(profile.metaRendaMensal)}/mês corresponderia a um
            patrimônio de {money(sim.metaPorRenda)} ao rendimento assumido de{' '}
            {pct(parseBR(simRendimento) ?? SIMULATION_DEFAULT_YIELD_PCT)} a.a. (premissa sua;
            rendimento real não é garantido).
          </p>
        )}
        {sim.meta != null && (
          <p className="text-zinc-200 text-sm">
            {sim.meses == null
              ? `Com aporte de ${money(sim.mensal)}/mês e taxa assumida de ${pct(sim.taxa)} a.a., a simulação não atinge ${money(sim.meta)} em 50 anos.`
              : sim.meses === 0
                ? `Seu patrimônio atual já está na meta de ${money(sim.meta)}.`
                : `Na simulação (aporte de ${money(sim.mensal)}/mês, taxa assumida de ${pct(sim.taxa)} a.a.), você atingiria ${money(sim.meta)} em ${sim.meses} meses (${(sim.meses / 12).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} anos).`}
          </p>
        )}
        {sim.serie.length > 1 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-zinc-500 text-xs uppercase tracking-widest">
                  <th className="py-2 pr-4">Ano</th>
                  <th className="py-2 pr-4">Total aportado</th>
                  <th className="py-2">Saldo simulado</th>
                </tr>
              </thead>
              <tbody>
                {sim.serie.map((p) => (
                  <tr key={p.month} className="border-t border-white/5 text-zinc-200">
                    <td className="py-2 pr-4">{Math.round(p.month / 12)}</td>
                    <td className="py-2 pr-4">{money(p.aportado)}</td>
                    <td className="py-2">{money(p.saldo)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
