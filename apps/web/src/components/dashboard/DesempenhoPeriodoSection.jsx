import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { calcularFaturamentoPeriodo } from '@/utils/dashboardFaturamento';
import { periodoAnterior, formatarDataCurta } from '@/utils/periodoAnterior';

const fmtBRL = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0);
const fmtN = (v) => new Intl.NumberFormat('pt-BR').format(v || 0);

// Selo de variação contra o período anterior.
function Variacao({ atual, anterior, carregando }) {
  if (carregando) return <span className="text-xs text-gray-400">comparando…</span>;
  if (anterior == null) return <span className="text-xs font-semibold text-gray-500 bg-gray-100 px-3 py-1 rounded-full self-start">sem comparação</span>;
  if (!anterior) {
    return <span className="text-xs font-semibold text-gray-500 bg-gray-100 px-3 py-1 rounded-full self-start">sem dados no período anterior</span>;
  }
  const pct = ((atual - anterior) / anterior) * 100;
  if (Math.abs(pct) < 0.5) {
    return <span className="text-xs font-bold text-gray-600 bg-gray-100 px-3 py-1 rounded-full self-start">= igual ao período anterior</span>;
  }
  const subiu = pct > 0;
  return (
    <span className={`text-xs font-bold px-3 py-1 rounded-full self-start ${subiu ? 'text-green-800 bg-green-100' : 'text-red-800 bg-red-100'}`}>
      {subiu ? '▲' : '▼'} {Math.abs(Math.round(pct))}% vs. período anterior
    </span>
  );
}

function CartaoKpi({ titulo, children, rodape, onClick, dica }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      onClick={onClick}
      className={`bg-white border border-gray-200 rounded-2xl p-5 flex flex-col gap-2 text-left ${onClick ? 'hover:shadow-md transition-shadow cursor-pointer' : ''}`}
    >
      <span className="text-sm font-bold text-gray-500">{titulo}</span>
      <div className="text-3xl font-black text-gray-900 leading-tight tracking-tight">{children}</div>
      {rodape}
      {dica && <span className="text-xs text-gray-500 underline">{dica}</span>}
    </Tag>
  );
}

export default function DesempenhoPeriodoSection({
  empresaId, filters, summaryData, rankingData = [], unidadesAnterior, isLoadingUnidades, refreshKey = 0,
}) {
  const [fin, setFin] = useState(null); // { atual, anterior }
  const [carregandoFin, setCarregandoFin] = useState(true);
  const [erroFin, setErroFin] = useState(null);
  const [mostrarProduzido, setMostrarProduzido] = useState(false);

  const ant = periodoAnterior(filters.dataInicio, filters.dataFim);

  useEffect(() => {
    if (!empresaId || !filters?.dataInicio || !filters?.dataFim) return undefined;
    let cancelado = false;
    (async () => {
      setCarregandoFin(true);
      setErroFin(null);
      try {
        const periodo = periodoAnterior(filters.dataInicio, filters.dataFim);
        const [atual, anterior] = await Promise.all([
          calcularFaturamentoPeriodo(empresaId, filters.dataInicio, filters.dataFim),
          calcularFaturamentoPeriodo(empresaId, periodo.dataInicio, periodo.dataFim),
        ]);
        if (!cancelado) setFin({ atual, anterior });
      } catch (err) {
        console.error('Erro ao calcular desempenho do período:', err);
        if (!cancelado) { setErroFin(err.message || 'erro'); setFin(null); }
      } finally {
        if (!cancelado) setCarregandoFin(false);
      }
    })();
    return () => { cancelado = true; };
  }, [empresaId, filters.dataInicio, filters.dataFim, refreshKey]);

  const produzido = Number(summaryData?.total_produzido || 0);
  const vendido = Number(summaryData?.total_vendido || 0);
  const diferenca = produzido - vendido;
  const produzidoDetalhado = [...rankingData]
    .filter((r) => r.quantidade_produzida > 0)
    .sort((a, b) => b.quantidade_produzida - a.quantidade_produzida);

  const spinner = <Loader2 className="h-7 w-7 animate-spin text-gray-300" />;

  return (
    <section className="space-y-3">
      <div className="flex items-baseline gap-3 flex-wrap">
        <h2 className="text-xl font-extrabold text-gray-900">Desempenho do período</h2>
        <span className="text-sm font-medium text-gray-500">
          Comparado a {formatarDataCurta(ant.dataInicio)} – {formatarDataCurta(ant.dataFim)} ({ant.dias} {ant.dias === 1 ? 'dia' : 'dias'})
        </span>
      </div>

      {erroFin && (
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
          Não foi possível calcular o faturamento do período ({erroFin}).
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <CartaoKpi
          titulo="Faturamento"
          rodape={
            <>
              <Variacao atual={fin?.atual.faturamento} anterior={fin ? fin.anterior.faturamento : null} carregando={carregandoFin} />
              {fin && <span className="text-xs text-gray-500">{fmtN(fin.atual.vendasArr.length)} venda(s) no período</span>}
            </>
          }
        >
          {carregandoFin ? spinner : (fin ? fmtBRL(fin.atual.faturamento) : '—')}
        </CartaoKpi>

        <CartaoKpi
          titulo="Vendido"
          rodape={<Variacao atual={vendido} anterior={unidadesAnterior ? unidadesAnterior.vendido : null} carregando={isLoadingUnidades} />}
        >
          {isLoadingUnidades ? spinner : <>{fmtN(vendido)} <span className="text-base font-semibold text-gray-500">un.</span></>}
        </CartaoKpi>

        <CartaoKpi
          titulo="Produzido"
          onClick={() => !isLoadingUnidades && produzidoDetalhado.length > 0 && setMostrarProduzido(true)}
          dica={!isLoadingUnidades && produzidoDetalhado.length > 0 ? 'Ver por produto' : null}
          rodape={
            !isLoadingUnidades && (
              <span className="text-xs font-semibold text-slate-600 bg-slate-100 px-3 py-1 rounded-full self-start">
                {diferenca === 0
                  ? 'igual ao vendido'
                  : `${fmtN(Math.abs(diferenca))} un. a ${diferenca > 0 ? 'mais' : 'menos'} que o vendido`}
              </span>
            )
          }
        >
          {isLoadingUnidades ? spinner : <>{fmtN(produzido)} <span className="text-base font-semibold text-gray-500">un.</span></>}
        </CartaoKpi>

        <CartaoKpi
          titulo="Ticket médio"
          rodape={
            <>
              <Variacao atual={fin?.atual.ticketMedio} anterior={fin ? fin.anterior.ticketMedio : null} carregando={carregandoFin} />
              <span className="text-xs text-gray-500">por venda</span>
            </>
          }
        >
          {carregandoFin ? spinner : (fin ? fmtBRL(fin.atual.ticketMedio) : '—')}
        </CartaoKpi>
      </div>

      {mostrarProduzido && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setMostrarProduzido(false)}>
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full max-h-[80vh] overflow-hidden flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
              <div>
                <p className="font-bold text-gray-900">Produzido — por produto</p>
                <p className="text-xs text-gray-500">Período selecionado no filtro</p>
              </div>
              <button onClick={() => setMostrarProduzido(false)} className="text-gray-400 hover:text-gray-600 text-xl leading-none">×</button>
            </div>
            <div className="overflow-y-auto p-5 space-y-2">
              {produzidoDetalhado.map((p) => (
                <div key={p.produto_id} className="flex items-center justify-between bg-blue-50 rounded-xl px-4 py-3">
                  <p className="text-sm font-semibold text-gray-800">{p.produto_nome}</p>
                  <span className="text-sm font-black text-blue-700">{fmtN(p.quantidade_produzida)} un.</span>
                </div>
              ))}
            </div>
            <div className="px-5 py-4 border-t border-gray-100 bg-blue-50 flex items-center justify-between">
              <p className="font-bold text-blue-800 text-sm">Total</p>
              <p className="font-black text-blue-700">{fmtN(produzido)} un.</p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
