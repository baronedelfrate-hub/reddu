import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/lib/customSupabaseClient';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Loader2, ShoppingCart, AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import { ROTA_BALCAO, guardarRascunho } from '@/utils/rascunhoBalcao';

const fmtMoeda = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const PAGAMENTO = { dinheiro: 'Dinheiro', cartao: 'Cartão', pix: 'Pix' };
const fmtDataHora = (s) => {
  if (!s) return null;
  const [d, h] = s.split('T');
  const [a, m, di] = d.split('-');
  return `${di}/${m}/${a} às ${h}`;
};

async function chamar(conversaId) {
  const { data, error } = await supabase.functions.invoke('pedido-por-conversa', { body: { action: 'extrair', conversa_id: conversaId } });
  if (error) {
    let msg = error.message;
    try { const c = await error.context?.json?.(); if (c?.error) msg = c.error; } catch { /* mantém */ }
    throw new Error(msg);
  }
  if (data?.ok === false) throw new Error(data.error || 'Não foi possível ler a conversa.');
  return data;
}

// Botão "Montar pedido" da conversa aberta: a IA lê o WhatsApp e propõe o pedido; a atendente confere no Pedidos Balcão.
export default function MontarPedidoConversa({ conversaId, nomeContato }) {
  const navigate = useNavigate();
  const [aberto, setAberto] = useState(false);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState('');
  const [resultado, setResultado] = useState(null);

  const analisar = useCallback(async () => {
    setCarregando(true);
    setErro('');
    setResultado(null);
    try {
      setResultado(await chamar(conversaId));
    } catch (e) {
      setErro(e.message || 'Não foi possível montar o pedido.');
    } finally {
      setCarregando(false);
    }
  }, [conversaId]);

  useEffect(() => { if (aberto) analisar(); }, [aberto, analisar]);

  const r = resultado?.rascunho;
  const temItens = !!r && (r.itens.length > 0 || r.nao_encontrados.length > 0);

  const abrirNoBalcao = () => {
    guardarRascunho({ conversa_id: conversaId, contato: nomeContato || null, rascunho: r, telefone: resultado.telefone, nome_cadastrado: resultado.nome_cadastrado });
    setAberto(false);
    navigate(ROTA_BALCAO);
  };

  return (
    <>
      <Button variant="outline" size="sm" className="gap-1.5 shrink-0" onClick={() => setAberto(true)} data-testid="btn-montar-pedido" title="A IA lê a conversa e monta o pedido para você conferir">
        <ShoppingCart className="h-4 w-4" /> <span className="hidden sm:inline">Montar pedido</span>
      </Button>

      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl" data-testid="dlg-montar-pedido">
          <DialogHeader>
            <DialogTitle>Pedido desta conversa</DialogTitle>
            <DialogDescription>Proposta feita pela IA a partir do WhatsApp. Nada é criado agora: você confere tudo no Pedidos Balcão antes de gerar.</DialogDescription>
          </DialogHeader>

          {carregando && <div className="flex items-center justify-center gap-2 py-10 text-gray-500" data-testid="montando"><Loader2 className="h-5 w-5 animate-spin" /> Lendo a conversa...</div>}
          {erro && !carregando && <div className="rounded-lg border border-red-200 bg-red-50 text-red-700 text-sm p-3" data-testid="erro-montar">{erro}</div>}

          {r && !carregando && (
            <div className="space-y-3 text-sm" data-testid="resumo-pedido">
              <section>
                <p className="text-xs font-semibold uppercase text-gray-500 mb-1">Itens</p>
                {r.itens.length === 0 ? <p className="text-gray-500">Nenhum item identificado com segurança.</p> : (
                  <ul className="space-y-1.5">
                    {r.itens.map((i, idx) => (
                      <li key={`${i.item_id}-${idx}`} className="rounded-lg border p-2" data-testid="item-proposto">
                        <p className="flex items-start gap-1.5">
                          {i.ok ? <CheckCircle2 className="h-4 w-4 text-emerald-600 mt-0.5 shrink-0" /> : <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />}
                          <span><strong>{i.sabores.length > 0 ? '' : `${i.quantidade}× `}{i.nome}</strong>{i.sabores.length === 0 && <span className="text-gray-500"> · {fmtMoeda(i.preco)} cada</span>}</span>
                        </p>
                        {i.sabores.length > 0 && <p className="text-gray-600 ml-5">{i.sabores.map((s) => `${s.quantidade} ${s.nome}`).join(' · ')}</p>}
                        {i.aviso && <p className="text-amber-700 ml-5 text-xs">{i.aviso}</p>}
                      </li>
                    ))}
                  </ul>
                )}
                {r.nao_encontrados.length > 0 && (
                  <ul className="mt-1.5 space-y-1" data-testid="nao-encontrados">
                    {r.nao_encontrados.map((n, idx) => <li key={idx} className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1">{n.quantidade > 0 ? `${n.quantidade}× ` : ''}“{n.texto}” — não achei no cardápio</li>)}
                  </ul>
                )}
              </section>

              <section className="grid grid-cols-2 gap-x-4 gap-y-1">
                <div><p className="text-xs text-gray-500">Cliente</p><p>{resultado.nome_cadastrado || r.cliente_nome || nomeContato || '—'}</p></div>
                <div><p className="text-xs text-gray-500">Telefone</p><p>{resultado.telefone || '—'}</p></div>
                <div><p className="text-xs text-gray-500">Entrega</p><p>{r.entrega === 'entrega' ? 'Entrega' : r.entrega === 'retirada' ? 'Retirada' : '—'}</p></div>
                <div><p className="text-xs text-gray-500">Pagamento</p><p>{r.pagamento ? `${PAGAMENTO[r.pagamento]}${r.troco_para ? ` (troco para ${fmtMoeda(r.troco_para)})` : ''}` : '—'}</p></div>
                {r.rua && <div className="col-span-2"><p className="text-xs text-gray-500">Endereço</p><p>{[r.rua, r.numero, r.complemento].filter(Boolean).join(', ')}</p></div>}
                {r.data_hora && <div className="col-span-2"><p className="text-xs text-gray-500">Para quando</p><p>{fmtDataHora(r.data_hora)}</p></div>}
                {r.observacao && <div className="col-span-2"><p className="text-xs text-gray-500">Observação</p><p>{r.observacao}</p></div>}
              </section>

              {r.pendencias.length > 0 && (
                <section className="rounded-lg border border-amber-200 bg-amber-50 p-2" data-testid="pendencias">
                  <p className="text-xs font-semibold text-amber-900 mb-1">Confirme com o cliente</p>
                  <ul className="list-disc pl-5 text-amber-900">{r.pendencias.map((p, idx) => <li key={idx}>{p}</li>)}</ul>
                </section>
              )}
            </div>
          )}

          <DialogFooter className="gap-2 flex-wrap">
            <Button variant="outline" onClick={analisar} disabled={carregando} className="gap-1.5"><RefreshCw className="h-4 w-4" /> Ler de novo</Button>
            <Button variant="outline" onClick={() => setAberto(false)}>Fechar</Button>
            <Button onClick={abrirNoBalcao} disabled={carregando || !temItens} data-testid="btn-abrir-balcao">Abrir no Pedidos Balcão</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
