import React from 'react';
import { Loader2 } from 'lucide-react';

const fmtBRL = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0);
const fmtN = (v) => new Intl.NumberFormat('pt-BR').format(v || 0);

const CANAL_LABEL = { PDV: 'PDV', MERCADO: 'Mercados', APP: 'App', CARDAPIO_DIGITAL: 'Venda Digital', EVENTOS: 'Eventos', OUTROS: 'Outros' };
const CANAL_COR = {
  PDV: 'bg-blue-600', MERCADO: 'bg-violet-600', APP: 'bg-green-600',
  CARDAPIO_DIGITAL: 'bg-rose-600', EVENTOS: 'bg-amber-500', OUTROS: 'bg-slate-500',
};
const MEDALHA = ['bg-amber-400 text-amber-950', 'bg-slate-300 text-slate-800', 'bg-orange-300 text-orange-950'];

function Cartao({ titulo, cor, children }) {
  return (
    <div className={`bg-white rounded-2xl border border-gray-200 border-t-4 ${cor} shadow-sm p-5 flex flex-col gap-4`}>
      <h3 className="text-lg font-extrabold text-gray-900">{titulo}</h3>
      {children}
    </div>
  );
}

const Carregando = () => (
  <div className="flex justify-center py-8"><Loader2 className="h-7 w-7 animate-spin text-gray-300" /></div>
);

export default function VendasEProdutosSection({ fin, carregando, summaryData, rankingData = [], isLoadingUnidades }) {
  const porCanal = fin ? Object.entries(fin.atual.porCanal).sort((a, b) => b[1].total - a[1].total) : [];
  const totalCanais = porCanal.reduce((s, [, i]) => s + i.total, 0);
  const topMercados = fin?.atual.topMercados || [];
  const maxMercado = Math.max(...topMercados.map((m) => m.total), 0);

  const topProdutos = [...rankingData]
    .filter((p) => p.quantidade_vendida > 0)
    .sort((a, b) => b.quantidade_vendida - a.quantidade_vendida)
    .slice(0, 5);
  const maxProduto = Math.max(...topProdutos.map((p) => p.quantidade_vendida), 0);

  return (
    <section className="space-y-3">
      <h2 className="text-xl font-extrabold text-gray-900">Quem vende e o que vende</h2>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">

        <Cartao titulo="Vendas por canal" cor="border-t-blue-600">
          {carregando ? <Carregando /> : porCanal.length === 0 ? (
            <p className="text-sm text-gray-500 text-center py-4">Nenhuma venda no período</p>
          ) : (
            <>
              {/* barra única dividida por canal */}
              <div className="flex h-4 rounded-full overflow-hidden bg-gray-100" aria-hidden="true">
                {porCanal.map(([canal, info]) => (
                  <div key={canal} className={CANAL_COR[canal] || 'bg-slate-500'} style={{ width: `${totalCanais > 0 ? (info.total / totalCanais) * 100 : 0}%` }} />
                ))}
              </div>
              <div className="space-y-3">
                {porCanal.map(([canal, info]) => {
                  const pct = totalCanais > 0 ? Math.round((info.total / totalCanais) * 100) : 0;
                  return (
                    <div key={canal} className="flex items-center gap-3">
                      <span className={`w-3.5 h-3.5 rounded-full shrink-0 ${CANAL_COR[canal] || 'bg-slate-500'}`} />
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-bold text-gray-900">{CANAL_LABEL[canal] || canal}</p>
                        <p className="text-xs text-gray-500">
                          {info.qtd > 0 ? `${fmtN(info.qtd)} venda(s)` : canal === 'MERCADO' ? 'reabastecimento' : ''}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-sm font-extrabold text-gray-900">{fmtBRL(info.total)}</p>
                        <p className="text-xs font-bold text-gray-500">{pct}%</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </Cartao>

        <Cartao titulo="Top mercados" cor="border-t-violet-600">
          {carregando ? <Carregando /> : topMercados.length === 0 ? (
            <p className="text-sm text-gray-500 text-center py-4">Nenhuma venda em mercados</p>
          ) : (
            <div className="space-y-3">
              {topMercados.map((m, i) => (
                <div key={m.nome} className="flex items-center gap-3">
                  <span className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-black shrink-0 ${MEDALHA[i] || 'bg-violet-100 text-violet-800'}`}>{i + 1}</span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="text-sm font-bold text-gray-900 truncate">{m.nome}</p>
                      <p className="text-sm font-extrabold text-gray-900 shrink-0">{fmtBRL(m.total)}</p>
                    </div>
                    <div className="h-2.5 rounded-full bg-violet-100 overflow-hidden mt-1">
                      <div className="h-full rounded-full bg-violet-600" style={{ width: `${maxMercado > 0 ? Math.max(4, Math.round((m.total / maxMercado) * 100)) : 0}%` }} />
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5">{m.vendaDireta ? 'reabastecimento' : `${fmtN(m.qtd)} venda(s)`}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Cartao>

        <Cartao titulo="Produtos em destaque" cor="border-t-orange-600">
          {isLoadingUnidades ? <Carregando /> : topProdutos.length === 0 ? (
            <p className="text-sm text-gray-500 text-center py-4">Nenhum produto vendido no período</p>
          ) : (
            <>
              <div className="space-y-3">
                {topProdutos.map((p, i) => (
                  <div key={p.produto_id}>
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="text-sm font-bold text-gray-900 truncate">{i + 1}. {p.produto_nome}</p>
                      <p className="text-sm font-extrabold text-gray-900 shrink-0">{fmtN(p.quantidade_vendida)} un.</p>
                    </div>
                    <div className="h-2.5 rounded-full bg-orange-100 overflow-hidden mt-1">
                      <div className="h-full rounded-full bg-orange-600" style={{ width: `${maxProduto > 0 ? Math.max(4, Math.round((p.quantidade_vendida / maxProduto) * 100)) : 0}%` }} />
                    </div>
                  </div>
                ))}
              </div>
              {summaryData?.produto_maior_estoque_parado_nome && Number(summaryData?.quantidade_estoque_parado) > 0 && (
                <div className="rounded-xl bg-red-50 border border-red-200 px-3 py-2">
                  <p className="text-xs font-extrabold uppercase tracking-wide text-red-700">Maior estoque parado</p>
                  <p className="text-sm font-bold text-gray-900 truncate">{summaryData.produto_maior_estoque_parado_nome}</p>
                  <p className="text-xs font-semibold text-red-700">{fmtN(summaryData.quantidade_estoque_parado)} un. em estoque, sem vendas no período</p>
                </div>
              )}
            </>
          )}
        </Cartao>

      </div>
    </section>
  );
}
