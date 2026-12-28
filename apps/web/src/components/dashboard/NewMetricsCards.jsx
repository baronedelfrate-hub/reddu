import React, { useState, useEffect } from 'react';
import { supabase } from '@/lib/customSupabaseClient';
import { useAuth } from '@/contexts/AuthContext';
import { calcularFaturamentoPeriodo } from '@/utils/dashboardFaturamento';
import { Loader2, Clock, AlertTriangle, TrendingUp } from 'lucide-react';

export default function NewMetricsCards({ filters }) {
  const { empresaId } = useAuth();
  const [data, setData] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [mostrarAnalitico, setMostrarAnalitico] = useState(false);

  useEffect(() => {
    if (!empresaId || !filters) return;
    fetchMetrics();
  }, [empresaId, filters]);

  const fetchMetrics = async () => {
    setIsLoading(true);
    try {
      const { dataInicio, dataFim } = filters;

      const {
        vendasArr, modeloNegocioPorNome,
      } = await calcularFaturamentoPeriodo(empresaId, dataInicio, dataFim);

      // Pendente de baixa — só o que é de fato Consignado (não qualquer
      // venda pendente de qualquer canal).
      const vendasPendentesConsignado = vendasArr.filter(v =>
        v.canal_venda === 'MERCADO' &&
        modeloNegocioPorNome[v.cliente_referencia] === 'consignado' &&
        !v.financeiro_baixado
      );
      const valorPendente = vendasPendentesConsignado.reduce((s, v) => s + Number(v.total_final || 0), 0);

      const pendentePorMercado = {};
      vendasPendentesConsignado.forEach(v => {
        const nome = v.cliente_referencia || 'Desconhecido';
        if (!pendentePorMercado[nome]) pendentePorMercado[nome] = { nome, total: 0, qtd: 0 };
        pendentePorMercado[nome].total += Number(v.total_final || 0);
        pendentePorMercado[nome].qtd++;
      });
      const pendenteAnalitico = Object.values(pendentePorMercado).sort((a, b) => b.total - a.total);

      // 3. Giro de Estoque de Bandeja — quanto do que estava disponível pra
      // vender (o que já saiu + o que ainda está em estoque) já girou.
      // Antes comparava produzido-no-período com vendido-no-período, mas
      // bandeja é produzida e vendida em momentos bem diferentes (fica em
      // estoque até vender), então essa conta dava número sem sentido
      // (ex: vendeu 8x mais do que produziu no mesmo período).
      const { data: movsVendaBandeja } = await supabase
        .from('movimentacoes')
        .select('quantidade')
        .eq('empresa_id', empresaId)
        .eq('tipo', 'venda_mercado')
        .gte('data_movimentacao', `${dataInicio}T00:00:00`)
        .lte('data_movimentacao', `${dataFim}T23:59:59`);
      const totalVend = (movsVendaBandeja || []).reduce((s, m) => s + Number(m.quantidade || 0), 0);

      const { data: lotesBandejaAtivos } = await supabase
        .from('lotes')
        .select('quantidade, data_validade')
        .eq('empresa_id', empresaId)
        .eq('tipo_lote', 'bandeja')
        .eq('ativo', true)
        .eq('lote_devolvido', false);
      const todayStrGiro = new Date().toISOString().split('T')[0];
      const totalEstoqueBandeja = (lotesBandejaAtivos || [])
        .filter(l => !l.data_validade || l.data_validade > todayStrGiro)
        .reduce((s, l) => s + Number(l.quantidade || 0), 0);

      const totalDisponivel = totalVend + totalEstoqueBandeja;
      const taxaConversao = totalDisponivel > 0 ? Math.round((totalVend / totalDisponivel) * 100) : 0;

      // 4. Valor em risco (lotes vencendo em 7 dias)
      const hoje = new Date();
      const em7dias = new Date();
      em7dias.setDate(hoje.getDate() + 7);
      // Fetch lotes vencendo sem join para evitar ambiguidade
      const { data: lotesVencendo } = await supabase
        .from('lotes')
        .select('quantidade, produto_id')
        .eq('empresa_id', empresaId)
        .eq('ativo', true)
        .eq('lote_devolvido', false)
        .gte('data_validade', hoje.toISOString().split('T')[0])
        .lte('data_validade', em7dias.toISOString().split('T')[0]);

      // Busca preços separado
      const prodIdsVencendo = [...new Set((lotesVencendo || []).map(l => l.produto_id).filter(Boolean))];
      let precosMap = {};
      if (prodIdsVencendo.length > 0) {
        const { data: prodPrecos } = await supabase
          .from('produtos').select('id, preco_bandeja, preco_venda')
          .in('id', prodIdsVencendo);
        (prodPrecos || []).forEach(p => { precosMap[p.id] = Number(p.preco_bandeja || p.preco_venda || 0); });
      }

      const valorEmRisco = (lotesVencendo || []).reduce((s, l) => {
        return s + (Number(l.quantidade || 0) * (precosMap[l.produto_id] || 0));
      }, 0);

      setData({
        vendasArr,
        valorPendente, qtdPendentes: vendasPendentesConsignado.length, pendenteAnalitico,
        taxaConversao, totalEstoqueBandeja, totalVend,
        valorEmRisco, qtdVencendo: lotesVencendo?.length || 0
      });
    } catch (err) {
      console.error('Erro ao buscar métricas:', err);
      setError(err.message || 'Erro ao carregar indicadores');
    } finally {
      setIsLoading(false);
    }
  };

  const fmt = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v || 0);
  const fmtN = (v) => new Intl.NumberFormat('pt-BR').format(v || 0);

    
  if (isLoading) return (
    <div className="flex justify-center py-8">
      <Loader2 className="h-8 w-8 animate-spin text-gray-400" />
    </div>
  );

  if (error) return (
    <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-red-600 text-sm">
      Erro ao carregar indicadores: {error}
    </div>
  );

  if (!data) return null;

  return (
    <div className="space-y-6">

      {/* Pendentes, Valor em Risco e Giro (faturamento, ticket, canais e mercados ficam nos blocos novos) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 items-start">
        
        {/* Vendas Pendentes (Consignado) */}
        <button
          onClick={() => data.qtdPendentes > 0 && setMostrarAnalitico(true)}
          className={`bg-white rounded-2xl border shadow-sm p-5 transition-shadow text-left ${data.qtdPendentes > 0 ? 'border-amber-200 hover:shadow-md cursor-pointer' : 'border-gray-100'}`}
        >
          <div className="flex items-center justify-between mb-3">
            <p className="text-sm font-semibold text-gray-500">Consignado Pendente</p>
            <div className={`p-2 rounded-xl ${data.qtdPendentes > 0 ? 'bg-amber-100' : 'bg-gray-100'}`}>
              <Clock className={`h-4 w-4 ${data.qtdPendentes > 0 ? 'text-amber-600' : 'text-gray-400'}`} />
            </div>
          </div>
          <p className={`text-2xl font-black ${data.qtdPendentes > 0 ? 'text-amber-600' : 'text-gray-900'}`}>{fmt(data.valorPendente)}</p>
          <p className="text-xs text-gray-400 mt-1">
            {data.qtdPendentes} venda(s) a receber{data.qtdPendentes > 0 ? ' — clique pra ver por mercado' : ''}
          </p>
        </button>

        {/* Valor em Risco */}
        <div className={`bg-white rounded-2xl border shadow-sm p-5 hover:shadow-md transition-shadow ${data.valorEmRisco > 0 ? 'border-red-200' : 'border-gray-100'}`}>
          <div className="flex items-center justify-between mb-3">
            <p className="text-sm font-semibold text-gray-500">Em Risco (7 dias)</p>
            <div className={`p-2 rounded-xl ${data.valorEmRisco > 0 ? 'bg-red-100' : 'bg-gray-100'}`}>
              <AlertTriangle className={`h-4 w-4 ${data.valorEmRisco > 0 ? 'text-red-600' : 'text-gray-400'}`} />
            </div>
          </div>
          <p className={`text-2xl font-black ${data.valorEmRisco > 0 ? 'text-red-600' : 'text-gray-900'}`}>{fmt(data.valorEmRisco)}</p>
          <p className="text-xs text-gray-400 mt-1">{data.qtdVencendo} lote(s) vencendo</p>
        </div>

        {/* Taxa de Conversão */}
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5">
          <div className="flex items-center gap-2 mb-4">
            <TrendingUp className="h-5 w-5 text-purple-500" />
            <h3 className="font-bold text-gray-900">Giro de Estoque</h3>
          </div>
          <div className="flex flex-col items-center justify-center py-2">
            <div className="relative w-28 h-28">
              <svg viewBox="0 0 100 100" className="w-full h-full -rotate-90">
                <circle cx="50" cy="50" r="40" fill="none" stroke="#f3f4f6" strokeWidth="10" />
                <circle cx="50" cy="50" r="40" fill="none"
                  stroke={data.taxaConversao >= 70 ? '#22c55e' : data.taxaConversao >= 40 ? '#f59e0b' : '#ef4444'}
                  strokeWidth="10"
                  strokeDasharray={`${data.taxaConversao * 2.51} 251`}
                  strokeLinecap="round" />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-3xl font-black text-gray-900">{data.taxaConversao}%</span>
              </div>
            </div>
            <p className="text-sm font-semibold text-gray-600 mt-3">Giro de Estoque de Bandeja</p>
            <div className="flex gap-4 mt-2 text-xs text-gray-500">
              <span>Vendido: <strong>{fmtN(data.totalVend)}</strong></span>
              <span>Em estoque: <strong>{fmtN(data.totalEstoqueBandeja)}</strong></span>
            </div>
          </div>
        </div>

      </div>

      {mostrarAnalitico && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setMostrarAnalitico(false)}>
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full max-h-[80vh] overflow-hidden flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
              <div>
                <p className="font-bold text-gray-900">Consignado Pendente — por mercado</p>
                <p className="text-xs text-gray-500">Vendas aguardando baixa do Pedido Consignado</p>
              </div>
              <button onClick={() => setMostrarAnalitico(false)} className="text-gray-400 hover:text-gray-600 text-xl leading-none">×</button>
            </div>
            <div className="overflow-y-auto p-5 space-y-2">
              {data.pendenteAnalitico.map((m, i) => (
                <div key={m.nome} className="flex items-center justify-between bg-amber-50 rounded-xl px-4 py-3">
                  <div>
                    <p className="text-sm font-semibold text-gray-800">{m.nome}</p>
                    <p className="text-xs text-gray-500">{m.qtd} venda(s)</p>
                  </div>
                  <span className="text-sm font-black text-amber-700">{fmt(m.total)}</span>
                </div>
              ))}
            </div>
            <div className="px-5 py-4 border-t border-gray-100 bg-amber-50 flex items-center justify-between">
              <p className="font-bold text-amber-800 text-sm">Total Pendente</p>
              <p className="font-black text-amber-700">{fmt(data.valorPendente)}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}