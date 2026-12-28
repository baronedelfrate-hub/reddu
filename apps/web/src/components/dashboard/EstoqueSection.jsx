import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { supabase } from '@/lib/customSupabaseClient';

const fmtN = (v) => new Intl.NumberFormat('pt-BR').format(v || 0);

// Cores das fatias de "Onde está o estoque" (a última é sempre "Outros").
const CORES = ['bg-red-600', 'bg-blue-600', 'bg-green-600', 'bg-amber-500', 'bg-violet-600', 'bg-teal-600'];
const COR_OUTROS = 'bg-slate-400';
const MAX_FATIAS = 6;

function Cartao({ titulo, cor, children, onClick, dica }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      onClick={onClick}
      className={`${cor} text-white rounded-2xl p-5 flex flex-col gap-2 text-left shadow-md ${onClick ? 'hover:shadow-xl transition-shadow cursor-pointer' : ''}`}
    >
      <span className="text-sm font-extrabold uppercase tracking-wide text-white/90">{titulo}</span>
      {children}
      {dica && <span className="text-xs font-semibold text-white underline">{dica}</span>}
    </Tag>
  );
}

export default function EstoqueSection({ empresaId, filters, refreshKey = 0 }) {
  const [dados, setDados] = useState(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState(null);
  const [verBandejas, setVerBandejas] = useState(false);
  const [verTodosLocais, setVerTodosLocais] = useState(false);

  useEffect(() => {
    if (!empresaId || !filters?.dataInicio || !filters?.dataFim) return undefined;
    let cancelado = false;
    (async () => {
      setCarregando(true);
      setErro(null);
      try {
        // Se travar por mais de 15s (rede lenta/instável), desiste e mostra um
        // jeito de tentar de novo.
        const timeout = new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Tempo esgotado ao carregar. Tente novamente.')), 15000));

        const dadosPromise = Promise.all([
          supabase
            .from('lotes')
            .select('quantidade, data_validade, tipo_lote, produto_id, local_id, locais(nome), produtos(nome)')
            .eq('empresa_id', empresaId).eq('ativo', true).eq('lote_devolvido', false),
          supabase.from('locais').select('id, tipo').eq('empresa_id', empresaId),
          supabase
            .from('movimentacoes')
            .select('quantidade')
            .eq('empresa_id', empresaId).eq('tipo', 'venda_mercado')
            .gte('data_movimentacao', `${filters.dataInicio}T00:00:00`)
            .lte('data_movimentacao', `${filters.dataFim}T23:59:59`),
        ]);
        const [lotesRes, locaisRes, movsRes] = await Promise.race([dadosPromise, timeout]);
        if (lotesRes.error) throw lotesRes.error;
        if (locaisRes.error) throw locaisRes.error;
        if (movsRes.error) throw movsRes.error;

        const tipoLocal = {};
        (locaisRes.data || []).forEach((l) => { tipoLocal[l.id] = l.tipo; });

        // Só lotes ainda válidos (não vencidos) contam como estoque atual.
        const hoje = new Date().toISOString().split('T')[0];
        const validos = (lotesRes.data || []).filter((l) => !l.data_validade || l.data_validade > hoje);

        const totalItens = validos.reduce((s, l) => s + (l.quantidade || 0), 0);

        // Bandejas em estoque (por produto, para o detalhe).
        const bandejaMap = {};
        validos.filter((l) => (l.tipo_lote || '').toLowerCase().includes('bandeja')).forEach((l) => {
          if (!bandejaMap[l.produto_id]) bandejaMap[l.produto_id] = { produto_id: l.produto_id, nome: l.produtos?.nome || 'Produto', quantidade: 0 };
          bandejaMap[l.produto_id].quantidade += l.quantidade || 0;
        });
        const bandejasPorProduto = Object.values(bandejaMap).sort((a, b) => b.quantidade - a.quantidade);
        const totalBandejas = bandejasPorProduto.reduce((s, b) => s + b.quantidade, 0);

        // Giro de bandejas: quanto do que estava disponível pra vender (o que
        // já saiu + o que ainda está em estoque) já girou.
        const totalVend = (movsRes.data || []).reduce((s, m) => s + Number(m.quantidade || 0), 0);
        const totalEstoqueBandeja = validos
          .filter((l) => l.tipo_lote === 'bandeja')
          .reduce((s, l) => s + Number(l.quantidade || 0), 0);
        const disponivel = totalVend + totalEstoqueBandeja;
        const giro = disponivel > 0 ? Math.round((totalVend / disponivel) * 100) : 0;

        // Distribuição por local — em mercados, só bandeja (é o que fica
        // exposto pra venda ali).
        const distMap = {};
        validos.forEach((l) => {
          const ehMercado = tipoLocal[l.local_id] === 'Mercado';
          if (ehMercado && l.tipo_lote !== 'bandeja') return;
          const nome = l.locais?.nome || 'Desconhecido';
          distMap[nome] = (distMap[nome] || 0) + (l.quantidade || 0);
        });
        const distribuicao = Object.entries(distMap)
          .map(([nome, quantidade]) => ({ nome, quantidade }))
          .filter((d) => d.quantidade > 0)
          .sort((a, b) => b.quantidade - a.quantidade);

        if (!cancelado) setDados({ totalItens, totalBandejas, bandejasPorProduto, giro, totalVend, totalEstoqueBandeja, distribuicao });
      } catch (err) {
        console.error('Erro ao carregar estoque do dashboard:', err);
        if (!cancelado) { setErro(err.message || 'erro'); setDados(null); }
      } finally {
        if (!cancelado) setCarregando(false);
      }
    })();
    return () => { cancelado = true; };
  }, [empresaId, filters.dataInicio, filters.dataFim, refreshKey]);

  const spinner = <Loader2 className="h-8 w-8 animate-spin text-white/70" />;

  // Fatias: as maiores e, se passar do limite, o resto vira "Outros".
  let fatias = [];
  if (dados) {
    const total = dados.distribuicao.reduce((s, d) => s + d.quantidade, 0);
    const principais = dados.distribuicao.slice(0, MAX_FATIAS);
    const resto = dados.distribuicao.slice(MAX_FATIAS).reduce((s, d) => s + d.quantidade, 0);
    fatias = principais.map((d, i) => ({ ...d, cor: CORES[i % CORES.length] }));
    if (resto > 0) fatias.push({ nome: 'Outros locais', quantidade: resto, cor: COR_OUTROS });
    fatias = fatias.map((f) => ({ ...f, pct: total > 0 ? (f.quantidade / total) * 100 : 0 }));
  }
  const totalLocais = dados ? dados.distribuicao.reduce((s, d) => s + d.quantidade, 0) : 0;
  const corGiro = !dados ? 'from-slate-600 to-slate-700'
    : dados.giro >= 70 ? 'from-green-700 to-green-800'
    : dados.giro >= 40 ? 'from-amber-600 to-amber-700'
    : 'from-red-700 to-red-800';

  return (
    <section className="space-y-3">
      <h2 className="text-xl font-extrabold text-gray-900">Estoque</h2>

      {erro && (
        <div className="text-red-600 p-3 bg-red-50 rounded-lg border border-red-200 flex items-center justify-between gap-3 flex-wrap text-sm">
          <span>Erro ao carregar o estoque: {erro}</span>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Cartao titulo="Giro de bandejas" cor={`bg-gradient-to-br ${corGiro}`}>
          <div className="text-4xl font-black leading-tight">{carregando ? spinner : (dados ? `${dados.giro}%` : '—')}</div>
          {dados && (
            <>
              <div className="h-2.5 rounded-full bg-black/20 overflow-hidden" aria-hidden="true">
                <div className="h-full rounded-full bg-white" style={{ width: `${Math.max(dados.giro, 2)}%` }} />
              </div>
              <span className="text-xs font-semibold text-white/90">
                Vendido {fmtN(dados.totalVend)} · Em estoque {fmtN(dados.totalEstoqueBandeja)}
              </span>
            </>
          )}
        </Cartao>

        <Cartao
          titulo="Bandejas em estoque"
          cor="bg-gradient-to-br from-teal-700 to-teal-800"
          onClick={() => dados?.totalBandejas > 0 && setVerBandejas(true)}
          dica={dados?.totalBandejas > 0 ? 'Ver por produto' : null}
        >
          <div className="text-4xl font-black leading-tight">
            {carregando ? spinner : (dados ? <>{fmtN(dados.totalBandejas)} <span className="text-base font-semibold text-white/80">bandejas</span></> : '—')}
          </div>
        </Cartao>

        <Cartao titulo="Total de itens em estoque" cor="bg-gradient-to-br from-blue-700 to-blue-800">
          <div className="text-4xl font-black leading-tight">
            {carregando ? spinner : (dados ? <>{fmtN(dados.totalItens)} <span className="text-base font-semibold text-white/80">un.</span></> : '—')}
          </div>
          {dados && <span className="text-xs font-semibold text-white/90">todos os locais, sem lotes vencidos</span>}
        </Cartao>
      </div>

      <div className="bg-white rounded-2xl border border-gray-200 border-t-4 border-t-red-600 shadow-sm p-5 flex flex-col gap-4">
        <div className="flex items-baseline justify-between gap-2 flex-wrap">
          <h3 className="text-lg font-extrabold text-gray-900">Onde está o estoque</h3>
          <span className="text-xs text-gray-500">Em mercados, só bandejas</span>
        </div>
        {carregando ? (
          <div className="flex justify-center py-6"><Loader2 className="h-7 w-7 animate-spin text-gray-300" /></div>
        ) : fatias.length === 0 ? (
          <p className="text-sm text-gray-500 text-center py-4">Sem estoque nos locais</p>
        ) : (
          <>
            <div className="flex h-5 rounded-full overflow-hidden bg-gray-100 gap-0.5" aria-hidden="true">
              {fatias.map((f) => (
                <div key={f.nome} className={f.cor} style={{ width: `${f.pct}%` }} />
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-2">
              {fatias.map((f) => (
                <div key={f.nome} className="flex items-center gap-2 text-sm min-w-0">
                  <span className={`w-3.5 h-3.5 rounded shrink-0 ${f.cor}`} />
                  <span className="font-bold text-gray-900 truncate">{f.nome}</span>
                  <span className="ml-auto text-gray-700 font-semibold shrink-0">{fmtN(f.quantidade)} un. <span className="text-gray-400">({Math.round(f.pct)}%)</span></span>
                </div>
              ))}
            </div>
            <div>
              <button onClick={() => setVerTodosLocais((v) => !v)} className="text-xs font-bold text-blue-700 underline">
                {verTodosLocais ? 'Esconder lista completa' : `Ver todos os locais (${dados.distribuicao.length})`}
              </button>
              {verTodosLocais && (
                <div className="mt-2 max-h-64 overflow-y-auto divide-y divide-gray-100 border border-gray-100 rounded-xl">
                  {dados.distribuicao.map((d) => (
                    <div key={d.nome} className="flex items-center justify-between px-3 py-2 text-sm">
                      <span className="font-medium text-gray-800">{d.nome}</span>
                      <span className="font-bold text-gray-900">{fmtN(d.quantidade)} un.</span>
                    </div>
                  ))}
                  <div className="flex items-center justify-between px-3 py-2 text-sm bg-gray-50">
                    <span className="font-bold text-gray-900">Total nos locais</span>
                    <span className="font-black text-gray-900">{fmtN(totalLocais)} un.</span>
                  </div>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {verBandejas && dados && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => setVerBandejas(false)}>
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full max-h-[80vh] overflow-hidden flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
              <div>
                <p className="font-bold text-gray-900">Bandejas em estoque — por produto</p>
                <p className="text-xs text-gray-500">Estoque atual, todos os locais</p>
              </div>
              <button onClick={() => setVerBandejas(false)} className="text-gray-400 hover:text-gray-600 text-xl leading-none">×</button>
            </div>
            <div className="overflow-y-auto p-5 space-y-2">
              {dados.bandejasPorProduto.map((b) => (
                <div key={b.produto_id} className="flex items-center justify-between bg-teal-50 rounded-xl px-4 py-3">
                  <p className="text-sm font-semibold text-gray-800">{b.nome}</p>
                  <span className="text-sm font-black text-teal-700">{fmtN(b.quantidade)} un.</span>
                </div>
              ))}
            </div>
            <div className="px-5 py-4 border-t border-gray-100 bg-teal-50 flex items-center justify-between">
              <p className="font-bold text-teal-800 text-sm">Total</p>
              <p className="font-black text-teal-700">{fmtN(dados.totalBandejas)} un.</p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
