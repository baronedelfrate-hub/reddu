import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/lib/customSupabaseClient';
import AlertasTabelaDetalhada from './AlertasTabelaDetalhada';
import { Button } from '@/components/ui/button';
import { Loader2, RefreshCw, AlertTriangle, CheckCircle2, Clock, Package, DollarSign, X } from 'lucide-react';

const formatBRL = (v) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(v) || 0);
const plural = (n, um, varios) => (n === 1 ? um : varios);

// Cor de cada cartão: colorido quando há algo a fazer, verde quando está tudo certo.
const TONS = {
  ok: { box: 'bg-green-100 hover:bg-green-200 border-green-300', title: 'text-green-900', num: 'text-green-900', action: 'text-green-900' },
  vencido: { box: 'bg-red-600 hover:bg-red-700 border-red-700 shadow-md', title: 'text-white', num: 'text-white', action: 'text-white' },
  vencendo: { box: 'bg-amber-400 hover:bg-amber-500 border-amber-500 shadow-md', title: 'text-amber-950', num: 'text-amber-950', action: 'text-amber-950' },
  estoque: { box: 'bg-orange-700 hover:bg-orange-800 border-orange-800 shadow-md', title: 'text-white', num: 'text-white', action: 'text-white' },
  financeiro: { box: 'bg-violet-600 hover:bg-violet-700 border-violet-700 shadow-md', title: 'text-white', num: 'text-white', action: 'text-white' },
};

function CartaoAlerta({ titulo, icone: Icone, valor, tom, acao, onClick }) {
  const t = valor > 0 ? TONS[tom] : TONS.ok;
  const Ic = valor > 0 ? Icone : CheckCircle2;
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex-1 min-w-[200px] text-left rounded-2xl border p-4 min-h-[44px] transition-colors flex flex-col gap-1.5 ${t.box}`}
    >
      <span className={`flex items-center gap-2 text-sm font-extrabold uppercase tracking-wide ${t.title}`}>
        <Ic className="h-4 w-4" /> {titulo}
      </span>
      <span className={`text-5xl font-black leading-none ${t.num}`}>{valor}</span>
      <span className={`text-sm font-extrabold ${t.action}`}>{valor > 0 ? `${acao} →` : 'Tudo certo'}</span>
    </button>
  );
}

export default function AlertasOperacionaisSection({ empresaId, refreshKey = 0 }) {
  const navigate = useNavigate();
  const [detalheAberto, setDetalheAberto] = useState(false);
  const [aba, setAba] = useState('vencendo');
  const [financeiro, setFinanceiro] = useState({ total: 0, valor: null, maisAntiga: null });
  const [data, setData] = useState({
    vencidos: [],
    vencendo: [],
    estoqueBaixo: [],
    totais: { vencidos: 0, vencendo: 0, estoqueBaixo: 0, financeiroPendente: 0 }
  });
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchAlertas = async () => {
    if (!empresaId) return;
    setIsLoading(true);
    setError(null);

    try {
      // 1. Fetch Estoque Baixo dynamically from active lots
      const [lotesEstoqueRes, produtosRes] = await Promise.all([
        supabase
          .from('lotes')
          .select('produto_id, quantidade, locais(id, nome)')
          .eq('empresa_id', empresaId)
          .eq('ativo', true)
          .eq('lote_devolvido', false),
        supabase
          .from('produtos')
          .select('id, nome, estoque_minimo')
          .eq('empresa_id', empresaId)
      ]);

      if (lotesEstoqueRes.error) throw lotesEstoqueRes.error;
      if (produtosRes.error) throw produtosRes.error;

      const estoqueMap = {};
      (lotesEstoqueRes.data || []).forEach(l => {
        const key = `${l.produto_id}_${l.locais?.id}`;
        if (!estoqueMap[key]) {
          estoqueMap[key] = {
            produto_id: l.produto_id,
            local_nome: l.locais?.nome || 'Desconhecido',
            quantidade_atual: 0
          };
        }
        estoqueMap[key].quantidade_atual += (l.quantidade || 0);
      });

      const produtosMap = (produtosRes.data || []).reduce((acc, p) => {
        acc[p.id] = { min: p.estoque_minimo || 0, nome: p.nome };
        return acc;
      }, {});

      const estoqueBaixoRaw = [];
      Object.values(estoqueMap).forEach(est => {
        const prod = produtosMap[est.produto_id];
        if (!prod || prod.min <= 0) return;
        
        // Critical stock logic matching original requirement
        if (est.quantidade_atual <= 10) {
          const percentual = (est.quantidade_atual / prod.min) * 100;
          estoqueBaixoRaw.push({
            produtoNome: prod.nome,
            localNome: est.local_nome,
            quantidadeAtual: est.quantidade_atual,
            estoqueMinimo: prod.min,
            percentual: percentual
          });
        }
      });

      // Sort by percentual ASC (most critical first)
      const estoqueBaixo = estoqueBaixoRaw.sort((a, b) => a.percentual - b.percentual);

      // 2. Fetch Lotes for Vencidos & Vencendo
      const { data: lotesData, error: lotesError } = await supabase
        .from('lotes')
        .select(`
          id, numero_lote, data_validade, quantidade,
          produtos (id, nome),
          locais (id, nome)
        `)
        .eq('empresa_id', empresaId)
        .gt('quantidade', 0)
        .eq('ativo', true)
        .eq('lote_devolvido', false)
        .not('data_validade', 'is', null);

      if (lotesError) throw lotesError;

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const vencidosRaw = [];
      const vencendoRaw = [];

      (lotesData || []).forEach(lote => {
        if (!lote.data_validade) return;
        
        const [year, month, day] = lote.data_validade.split('-');
        const validadeDate = new Date(year, month - 1, day);
        
        const diffTime = validadeDate.getTime() - today.getTime();
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

        const item = {
          produtoNome: lote.produtos?.nome || 'Desconhecido',
          numeroLote: lote.numero_lote,
          localNome: lote.locais?.nome || 'Desconhecido',
          quantidade: lote.quantidade,
          dataValidade: lote.data_validade,
          dias: Math.abs(diffDays)
        };

        if (diffDays < 0) {
          vencidosRaw.push(item);
        } else if (diffDays >= 0 && diffDays <= 7) {
          item.dias = diffDays; // actual remaining days
          vencendoRaw.push(item);
        }
      });

      // Sort Vencidos by dias DESC (oldest expired first)
      const vencidos = vencidosRaw.sort((a, b) => b.dias - a.dias);
      
      // Sort Vencendo by dias ASC (most urgent first)
      const vencendo = vencendoRaw.sort((a, b) => a.dias - b.dias);

      // Vendas com pagamento pendente de baixa (a mais antiga é a mais urgente)
      const { data: pendentes, count: financeiroPendenteCount, error: erroFinanceiro } = await supabase
        .from('vendas')
        .select('id, total_final, cliente_referencia, canal_venda, data_venda', { count: 'exact' })
        .eq('empresa_id', empresaId)
        .eq('financeiro_baixado', false)
        .neq('status', 'CANCELADO')
        .order('data_venda', { ascending: true })
        .limit(1000);
      if (erroFinanceiro) throw erroFinanceiro;
      const listaPendentes = pendentes || [];
      // O valor só é mostrado quando a lista veio inteira (senão a soma ficaria errada).
      const valorPendente = listaPendentes.length === (financeiroPendenteCount || 0)
        ? listaPendentes.reduce((soma, v) => soma + (Number(v.total_final) || 0), 0)
        : null;
      setFinanceiro({ total: financeiroPendenteCount || 0, valor: valorPendente, maisAntiga: listaPendentes[0] || null });

      setData({
        vencidos,
        vencendo,
        estoqueBaixo,
        totais: {
          vencidos: vencidos.length,
          vencendo: vencendo.length,
          estoqueBaixo: estoqueBaixo.length,
          financeiroPendente: financeiroPendenteCount || 0
        }
      });

    } catch (err) {
      console.error('Error fetching alertas operacionais:', err);
      setError('Falha ao carregar os alertas.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchAlertas();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [empresaId, refreshKey]);

  const abrirDetalhe = (qual) => {
    setAba(qual);
    setDetalheAberto(true);
  };

  if (isLoading) {
    return (
      <section className="bg-white rounded-2xl p-8 shadow-sm border border-gray-100 mb-8 flex flex-col items-center justify-center py-16">
        <Loader2 className="h-10 w-10 animate-spin text-indigo-500 mb-4" />
        <p className="text-gray-500 font-medium">Analisando dados operacionais...</p>
      </section>
    );
  }

  if (error) {
    return (
      <section className="bg-red-50 rounded-2xl p-8 border border-red-200 mb-8 flex flex-col items-center text-center">
        <AlertTriangle className="h-10 w-10 text-red-500 mb-3" />
        <h3 className="text-lg font-bold text-red-700 mb-1">Erro ao carregar alertas</h3>
        <p className="text-red-600 mb-4">{error}</p>
        <Button onClick={fetchAlertas} variant="outline" className="gap-2 bg-white text-red-700 border-red-200 hover:bg-red-50">
          <RefreshCw className="h-4 w-4" />
          Tentar Novamente
        </Button>
      </section>
    );
  }

  const t = data.totais;
  const pontos = [t.vencidos, t.vencendo, t.estoqueBaixo, t.financeiroPendente].filter((n) => n > 0).length;
  const hasAlerts = pontos > 0;

  const v0 = data.vencidos[0];
  const e0 = data.vencendo[0];
  const b0 = data.estoqueBaixo[0];
  const f0 = financeiro.maisAntiga;
  const urgentes = [
    v0 && { chave: 'vencido', rotulo: 'Vencido', cls: 'text-white bg-red-600', titulo: `${v0.produtoNome} · lote ${v0.numeroLote}`, detalhe: `venceu há ${v0.dias} ${plural(v0.dias, 'dia', 'dias')} · ${v0.quantidade} un.`, onClick: () => abrirDetalhe('vencidos') },
    e0 && { chave: 'vencendo', rotulo: 'Vencendo', cls: 'text-amber-950 bg-amber-400', titulo: `${e0.produtoNome} · lote ${e0.numeroLote}`, detalhe: `${e0.dias === 0 ? 'vence hoje' : `vence em ${e0.dias} ${plural(e0.dias, 'dia', 'dias')}`} · ${e0.quantidade} un.`, onClick: () => abrirDetalhe('vencendo') },
    b0 && { chave: 'estoque', rotulo: 'Estoque', cls: 'text-white bg-orange-700', titulo: `${b0.produtoNome} · ${b0.localNome}`, detalhe: `${b0.quantidadeAtual} em estoque · mínimo ${b0.estoqueMinimo}`, onClick: () => abrirDetalhe('estoque') },
    f0 && { chave: 'financeiro', rotulo: 'Financeiro', cls: 'text-white bg-violet-600', titulo: f0.cliente_referencia || f0.canal_venda || 'Venda sem cliente', detalhe: `${formatBRL(f0.total_final)} aguardando baixa`, onClick: () => navigate('/dashboard/relatorio-vendas-pendentes') },
  ].filter(Boolean);

  const subtitulo = hasAlerts
    ? `${t.vencidos > 0 ? `${t.vencidos} ${plural(t.vencidos, 'lote vencido', 'lotes vencidos')}.` : 'Validade sob controle.'} ${pontos} ${plural(pontos, 'ponto esperando', 'pontos esperando')} você.`
    : 'Nenhum lote vencido, prestes a vencer ou produto com estoque crítico no momento.';

  return (
    <section className="bg-white rounded-2xl p-5 md:p-6 shadow-sm border border-gray-200 flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className={`p-2.5 rounded-xl ${hasAlerts ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'}`}>
            {hasAlerts ? <AlertTriangle className="h-5 w-5" /> : <CheckCircle2 className="h-5 w-5" />}
          </div>
          <div>
            <h2 className="text-xl font-extrabold text-gray-900">{hasAlerts ? 'Precisa de atenção agora' : 'Tudo sob controle'}</h2>
            <p className="text-sm font-medium text-gray-600">{subtitulo}</p>
          </div>
        </div>
        {hasAlerts && (
          <span className="text-xs font-extrabold text-amber-900 bg-amber-100 border border-amber-300 px-3 py-1.5 rounded-full">
            {pontos} {plural(pontos, 'alerta ativo', 'alertas ativos')}
          </span>
        )}
      </div>

      <div className="flex flex-wrap gap-3">
        <CartaoAlerta titulo="Vencidos" icone={AlertTriangle} valor={t.vencidos} tom="vencido" acao="Ver lotes" onClick={() => abrirDetalhe('vencidos')} />
        <CartaoAlerta titulo="Vencendo em 7 dias" icone={Clock} valor={t.vencendo} tom="vencendo" acao="Ver lotes" onClick={() => abrirDetalhe('vencendo')} />
        <CartaoAlerta titulo="Abaixo do estoque mínimo" icone={Package} valor={t.estoqueBaixo} tom="estoque" acao="Ver os mais críticos" onClick={() => abrirDetalhe('estoque')} />
        <CartaoAlerta
          titulo="Financeiro pendente"
          icone={DollarSign}
          valor={t.financeiroPendente}
          tom="financeiro"
          acao={financeiro.valor !== null ? `${formatBRL(financeiro.valor)} a receber` : 'Ver vendas'}
          onClick={() => navigate('/dashboard/relatorio-vendas-pendentes')}
        />
      </div>

      {urgentes.length > 0 && (
        <div className="border-t border-gray-100 pt-4">
          <p className="text-xs font-bold text-gray-500 uppercase tracking-wide mb-2">Os mais urgentes</p>
          <ul className="divide-y divide-gray-100">
            {urgentes.map((u) => (
              <li key={u.chave}>
                <button type="button" onClick={u.onClick} className="w-full text-left flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 min-h-[44px] hover:bg-gray-50 rounded-lg px-1">
                  <span className={`shrink-0 text-xs font-extrabold px-2.5 py-1 rounded-full w-24 text-center ${u.cls}`}>{u.rotulo}</span>
                  <span className="flex-1 min-w-[200px] text-sm font-bold text-gray-900">{u.titulo}</span>
                  <span className="text-sm font-semibold text-gray-600">{u.detalhe}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {detalheAberto && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-bold text-gray-700">Detalhes dos alertas</p>
            <Button variant="ghost" size="sm" onClick={() => setDetalheAberto(false)} className="gap-1 text-gray-600">
              <X className="h-4 w-4" /> Fechar
            </Button>
          </div>
          <AlertasTabelaDetalhada
            vencidos={data.vencidos}
            vencendo={data.vencendo}
            estoqueBaixo={data.estoqueBaixo}
            aba={aba}
            onAbaChange={setAba}
          />
        </div>
      )}
    </section>
  );
}
