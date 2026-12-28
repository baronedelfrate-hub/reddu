import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { calcularFaturamentoPeriodo } from '@/utils/dashboardFaturamento';
import { periodoAnterior, formatarDataCurta } from '@/utils/periodoAnterior';

const fmtBRL = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0);
const fmtN = (v) => new Intl.NumberFormat('pt-BR').format(v || 0);
const fmtUn = (v) => `${fmtN(v)} un.`;
const fmtBRLCurto = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 }).format(v || 0);

// Selo de variação contra o período anterior (fundo claro, legível sobre o cartão colorido).
function Variacao({ atual, anterior, carregando }) {
  const base = 'text-xs font-extrabold px-3 py-1 rounded-full self-start';
  if (carregando) return <span className="text-xs font-semibold text-white/80">comparando…</span>;
  if (anterior == null) return <span className={`${base} text-slate-700 bg-white/90`}>sem comparação</span>;
  if (!anterior) return <span className={`${base} text-slate-700 bg-white/90`}>sem dados no período anterior</span>;
  const pct = ((atual - anterior) / anterior) * 100;
  if (Math.abs(pct) < 0.5) return <span className={`${base} text-slate-700 bg-white/90`}>= igual ao período anterior</span>;
  const subiu = pct > 0;
  return (
    <span className={`${base} bg-white ${subiu ? 'text-green-800' : 'text-red-700'}`}>
      {subiu ? '▲' : '▼'} {Math.abs(Math.round(pct))}% vs. período anterior
    </span>
  );
}

// Duas barras proporcionais (ex.: período atual x anterior), desenhadas com o
// mesmo valor mostrado no cartão — sem dados extras.
function Barras({ itens, formato }) {
  const max = Math.max(...itens.map((i) => Number(i.valor) || 0), 0);
  return (
    <div className="mt-1 space-y-2" aria-hidden="true">
      {itens.map((i) => {
        const pct = max > 0 ? Math.max(4, Math.round(((Number(i.valor) || 0) / max) * 100)) : 0;
        return (
          <div key={i.rotulo}>
            <div className="flex items-center justify-between text-[11px] font-bold text-white/90 mb-0.5">
              <span>{i.rotulo}</span>
              <span>{formato(i.valor)}</span>
            </div>
            <div className="h-2.5 rounded-full bg-black/20 overflow-hidden">
              <div className={`h-full rounded-full ${i.destaque ? 'bg-white' : 'bg-white/50'}`} style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function CartaoKpi({ titulo, cor, children, rodape, barras, onClick, dica }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      onClick={onClick}
      className={`${cor} text-white rounded-2xl p-5 flex flex-col gap-2 text-left shadow-md ${onClick ? 'hover:shadow-xl transition-shadow cursor-pointer' : ''}`}
    >
      <span className="text-sm font-extrabold uppercase tracking-wide text-white/90">{titulo}</span>
      <div className="text-4xl font-black leading-tight tracking-tight">{children}</div>
      {rodape}
      {barras}
      {dica && <span className="text-xs font-semibold text-white underline">{dica}</span>}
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

  const spinner = <Loader2 className="h-8 w-8 animate-spin text-white/70" />;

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
          cor="bg-gradient-to-br from-green-700 to-green-800"
          rodape={
            <>
              <Variacao atual={fin?.atual.faturamento} anterior={fin ? fin.anterior.faturamento : null} carregando={carregandoFin} />
              {fin && <span className="text-xs font-semibold text-white/90">{fmtN(fin.atual.vendasArr.length)} venda(s) no período</span>}
            </>
          }
          barras={fin && (
            <Barras
              formato={fmtBRLCurto}
              itens={[
                { rotulo: 'Atual', valor: fin.atual.faturamento, destaque: true },
                { rotulo: 'Anterior', valor: fin.anterior.faturamento },
              ]}
            />
          )}
        >
          {carregandoFin ? spinner : (fin ? fmtBRL(fin.atual.faturamento) : '—')}
        </CartaoKpi>

        <CartaoKpi
          titulo="Vendido"
          cor="bg-gradient-to-br from-blue-700 to-blue-800"
          rodape={<Variacao atual={vendido} anterior={unidadesAnterior ? unidadesAnterior.vendido : null} carregando={isLoadingUnidades} />}
          barras={!isLoadingUnidades && unidadesAnterior && (
            <Barras
              formato={fmtUn}
              itens={[
                { rotulo: 'Atual', valor: vendido, destaque: true },
                { rotulo: 'Anterior', valor: unidadesAnterior.vendido },
              ]}
            />
          )}
        >
          {isLoadingUnidades ? spinner : <>{fmtN(vendido)} <span className="text-base font-semibold text-white/80">un.</span></>}
        </CartaoKpi>

        <CartaoKpi
          titulo="Produzido"
          cor="bg-gradient-to-br from-violet-700 to-violet-800"
          onClick={() => !isLoadingUnidades && produzidoDetalhado.length > 0 && setMostrarProduzido(true)}
          dica={!isLoadingUnidades && produzidoDetalhado.length > 0 ? 'Ver por produto' : null}
          rodape={
            !isLoadingUnidades && (
              <span className="text-xs font-extrabold text-violet-900 bg-white px-3 py-1 rounded-full self-start">
                {diferenca === 0
                  ? 'igual ao vendido'
                  : `${fmtN(Math.abs(diferenca))} un. a ${diferenca > 0 ? 'mais' : 'menos'} que o vendido`}
              </span>
            )
          }
          barras={!isLoadingUnidades && (
            <Barras
              formato={fmtUn}
              itens={[
                { rotulo: 'Produzido', valor: produzido, destaque: true },
                { rotulo: 'Vendido', valor: vendido },
              ]}
            />
          )}
        >
          {isLoadingUnidades ? spinner : <>{fmtN(produzido)} <span className="text-base font-semibold text-white/80">un.</span></>}
        </CartaoKpi>

        <CartaoKpi
          titulo="Ticket médio"
          cor="bg-gradient-to-br from-orange-700 to-orange-800"
          rodape={
            <>
              <Variacao atual={fin?.atual.ticketMedio} anterior={fin ? fin.anterior.ticketMedio : null} carregando={carregandoFin} />
              <span className="text-xs font-semibold text-white/90">por venda</span>
            </>
          }
          barras={fin && (
            <Barras
              formato={fmtBRLCurto}
              itens={[
                { rotulo: 'Atual', valor: fin.atual.ticketMedio, destaque: true },
                { rotulo: 'Anterior', valor: fin.anterior.ticketMedio },
              ]}
            />
          )}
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
