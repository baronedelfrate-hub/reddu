import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { Helmet } from 'react-helmet';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/customSupabaseClient';
import DashboardLayout from '@/components/DashboardLayout';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Loader2, Smile } from 'lucide-react';

const EMOJI = ['😡', '🙁', '😐', '🙂', '😍'];
const PERIODOS = [
  { id: '7', rotulo: '7 dias', dias: 7 },
  { id: '30', rotulo: '30 dias', dias: 30 },
  { id: 'tudo', rotulo: 'Tudo', dias: null },
];
const DIA_MS = 86400000;

const media = (lista) => (lista.length ? lista.reduce((s, r) => s + r.nota, 0) / lista.length : null);
const fmtNota = (n) => (n === null ? '–' : n.toFixed(1).replace('.', ','));

export default function PesquisaExperienciaPage() {
  const { empresaId } = useAuth();
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [respostas, setRespostas] = useState([]);
  const [totalPedidos, setTotalPedidos] = useState({});
  const [periodo, setPeriodo] = useState('30');

  const carregar = useCallback(async () => {
    if (!empresaId) { setLoading(false); return; }
    setLoading(true);
    try {
      const { data, error } = await supabase
        .from('cardapio_pesquisas')
        .select('id, pedido_id, nota, comentario, created_at, pedidos_cardapio(numero_pedido)')
        .eq('empresa_id', empresaId)
        .order('created_at', { ascending: false })
        .limit(1000);
      if (error) throw error;
      setRespostas(data || []);

      // Pedidos online (não balcão) do mesmo período, para a taxa de resposta.
      const desde = new Date(Date.now() - 90 * DIA_MS).toISOString();
      const { data: peds } = await supabase
        .from('pedidos_cardapio').select('created_at')
        .eq('empresa_id', empresaId).eq('origem', 'app').gte('created_at', desde).limit(5000);
      setTotalPedidos({ datas: (peds || []).map((p) => new Date(p.created_at).getTime()) });
    } catch (e) {
      toast({ title: 'Erro ao carregar a pesquisa', description: e.message, variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }, [empresaId, toast]);

  useEffect(() => { carregar(); }, [carregar]);

  const { atual, anterior, pedidosNoPeriodo } = useMemo(() => {
    const dias = PERIODOS.find((p) => p.id === periodo)?.dias;
    const agora = Date.now();
    const t = (r) => new Date(r.created_at).getTime();
    if (!dias) return { atual: respostas, anterior: null, pedidosNoPeriodo: null };
    return {
      atual: respostas.filter((r) => agora - t(r) <= dias * DIA_MS),
      anterior: respostas.filter((r) => agora - t(r) > dias * DIA_MS && agora - t(r) <= 2 * dias * DIA_MS),
      pedidosNoPeriodo: (totalPedidos.datas || []).filter((d) => agora - d <= dias * DIA_MS).length,
    };
  }, [respostas, periodo, totalPedidos]);

  const mediaAtual = media(atual);
  const mediaAnt = anterior ? media(anterior) : null;
  const diff = mediaAtual !== null && mediaAnt !== null ? mediaAtual - mediaAnt : null;
  const baixas = atual.filter((r) => r.nota <= 2).length;
  const dist = [5, 4, 3, 2, 1].map((n) => ({ n, q: atual.filter((r) => r.nota === n).length }));
  const maxQ = Math.max(1, ...dist.map((d) => d.q));
  const comentarios = atual.filter((r) => r.comentario);

  return (
    <DashboardLayout>
      <Helmet><title>Pesquisa de experiência - Reddu</title></Helmet>
      <div className="p-4 md:p-6 max-w-5xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><Smile className="h-6 w-6 text-amber-500" /> Pesquisa de experiência</h1>
          <div className="flex overflow-hidden rounded-md border border-gray-300">
            {PERIODOS.map((p) => (
              <button key={p.id} type="button" onClick={() => setPeriodo(p.id)}
                className={`px-3 py-1.5 text-sm ${periodo === p.id ? 'bg-red-600 text-white' : 'bg-white text-gray-700'}`}>{p.rotulo}</button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="flex justify-center py-16"><Loader2 className="h-8 w-8 animate-spin text-gray-400" /></div>
        ) : respostas.length === 0 ? (
          <div className="rounded-xl border bg-white p-10 text-center text-gray-500">
            Ainda não chegou nenhuma resposta. A pergunta aparece para o cliente na tela de pedido enviado do cardápio online.
          </div>
        ) : (
          <>
            <div className="grid gap-3 md:grid-cols-3">
              <div className="rounded-xl border bg-white p-4">
                <p className="text-sm text-gray-500">Nota média</p>
                <p className="text-3xl font-extrabold">{fmtNota(mediaAtual)}</p>
                {diff !== null && (
                  <p className={`text-xs ${diff >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                    {diff >= 0 ? '▲' : '▼'} {Math.abs(diff).toFixed(1).replace('.', ',')} vs. período anterior
                  </p>
                )}
              </div>
              <div className="rounded-xl border bg-white p-4">
                <p className="text-sm text-gray-500">Respostas</p>
                <p className="text-3xl font-extrabold">{atual.length}</p>
                {pedidosNoPeriodo ? (
                  <p className="text-xs text-gray-500">de {pedidosNoPeriodo} pedidos online ({Math.round((atual.length / pedidosNoPeriodo) * 100)}%)</p>
                ) : null}
              </div>
              <div className="rounded-xl border bg-white p-4">
                <p className="text-sm text-gray-500">Notas baixas (1–2)</p>
                <p className={`text-3xl font-extrabold ${baixas ? 'text-red-600' : ''}`}>{baixas}</p>
                <p className="text-xs text-gray-500">{baixas ? 'pedem atenção' : 'nenhuma no período'}</p>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-xl border bg-white p-4">
                <h2 className="mb-3 font-semibold">Distribuição das notas</h2>
                {dist.map((d) => (
                  <div key={d.n} className="my-2 flex items-center gap-2 text-sm">
                    <span className="w-12">{d.n} {EMOJI[d.n - 1]}</span>
                    <div className="h-3 flex-1 overflow-hidden rounded bg-gray-100">
                      <div className="h-full rounded bg-amber-500" style={{ width: `${(d.q / maxQ) * 100}%` }} />
                    </div>
                    <b className="w-8 text-right">{d.q}</b>
                  </div>
                ))}
              </div>
              <div className="rounded-xl border bg-white p-4">
                <h2 className="mb-3 font-semibold">Comentários</h2>
                {comentarios.length === 0 ? (
                  <p className="text-sm text-gray-500">Nenhum comentário no período.</p>
                ) : (
                  <div className="max-h-96 space-y-2 overflow-y-auto">
                    {comentarios.map((r) => (
                      <div key={r.id} className={`rounded-lg border p-2.5 text-sm ${r.nota <= 2 ? 'border-red-300 bg-red-50' : 'border-gray-200'}`}>
                        <div className="flex justify-between text-xs text-gray-500">
                          <b className="text-gray-900">{EMOJI[r.nota - 1]} {r.nota}</b>
                          <span>
                            {r.pedidos_cardapio?.numero_pedido ? `#${r.pedidos_cardapio.numero_pedido} · ` : ''}
                            {new Date(r.created_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                          </span>
                        </div>
                        <p className="mt-1 text-gray-800">{r.comentario}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
        <div className="flex justify-end"><Button variant="outline" size="sm" onClick={carregar} disabled={loading}>Atualizar</Button></div>
      </div>
    </DashboardLayout>
  );
}
