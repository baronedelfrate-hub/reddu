import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Search, ImageOff, Check, Minus } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { supabase } from '@/lib/customSupabaseClient';
import { agruparProdutos, formatarValidade, subtotalCongelados } from '@/utils/congeladosBalcao';

const formatPreco = (v, casas = 2) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: casas });

// Escolha de produto e lote dos congelados (bandejas), como no PDV Rápido.
// Cada clique em um lote adiciona 1 unidade; quantidade e remoção ficam no carrinho do pedido.
export default function CongeladosBalcaoDialog({ aberto, onFechar, empresaId, linhas, onAdicionar, onDefinirQuantidade }) {
  const [locais, setLocais] = useState([]);
  const [localId, setLocalId] = useState('');
  const [tipo, setTipo] = useState('bandeja');
  const [lotes, setLotes] = useState([]);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState('');
  const [busca, setBusca] = useState('');
  const [produtoAberto, setProdutoAberto] = useState(null);
  const [aviso, setAviso] = useState(null); // confirmação rápida do que acabou de entrar no pedido
  const timerAviso = useRef(null);

  useEffect(() => {
    if (!aberto || !empresaId) return undefined;
    let ativo = true;
    (async () => {
      const { data, error } = await supabase.from('locais').select('id, nome').eq('empresa_id', empresaId).eq('mostrar_no_pdv', true).order('nome');
      if (!ativo) return;
      if (error) { setErro(error.message); return; }
      setLocais(data || []);
      setLocalId((prev) => (prev && (data || []).some((l) => l.id === prev) ? prev : (data?.[0]?.id || '')));
    })();
    return () => { ativo = false; };
  }, [aberto, empresaId]);

  useEffect(() => {
    if (!aberto || !empresaId || !localId) return undefined;
    let ativo = true;
    setCarregando(true);
    setErro('');
    supabase.from('lotes')
      .select('id, numero_lote, data_validade, quantidade, produto_id, local_id, tipo_lote, ativo, lote_devolvido, liberado_pdv, produtos(id, nome, preco_unitario, preco_bandeja, imagem_url)')
      .eq('empresa_id', empresaId).eq('local_id', localId)
      .then(({ data, error }) => {
        if (!ativo) return;
        if (error) { setErro(error.message); setLotes([]); } else setLotes(data || []);
      })
      .finally(() => { if (ativo) setCarregando(false); });
    return () => { ativo = false; };
  }, [aberto, empresaId, localId]);

  useEffect(() => { setProdutoAberto(null); }, [tipo, localId, aberto]);

  const produtos = useMemo(() => {
    const todos = agruparProdutos(lotes, tipo);
    const termo = busca.trim().toLowerCase();
    return termo ? todos.filter((p) => p.nome.toLowerCase().includes(termo)) : todos;
  }, [lotes, tipo, busca]);

  const qtdNoCarrinho = (loteId) => linhas.find((l) => l.lote_id === loteId)?.quantidade || 0;
  const casas = tipo === 'bandeja' ? 2 : 3;

  // Tira 1 unidade do lote (remove a linha do pedido quando chega a zero).
  const retirar = (lote) => {
    const atual = qtdNoCarrinho(lote.id);
    if (atual > 0) onDefinirQuantidade(lote.id, atual - 1);
    setAviso(null);
  };
  const totalUnidades = linhas.reduce((n, l) => n + Number(l.quantidade || 0), 0);
  const qtdDoProduto = (p) => p.lotes.reduce((n, l) => n + qtdNoCarrinho(l.id), 0);
  useEffect(() => () => clearTimeout(timerAviso.current), []);
  const escolher = (produto, lote) => {
    // Só confirma se o item entrou de fato (o lote pode estar sem saldo): compara com o que já havia no pedido.
    const antes = qtdNoCarrinho(lote.id);
    const totalProduto = qtdDoProduto(produto);
    onAdicionar(produto, lote);
    if (antes < lote.quantidade_disponivel && Number(produto.preco) > 0) {
      setAviso({ nome: produto.nome, n: totalProduto + 1 });
      clearTimeout(timerAviso.current);
      timerAviso.current = setTimeout(() => setAviso(null), 1600);
    }
  };
  const clicarProduto = (p) => {
    if (p.lotes.length === 1) escolher(p, p.lotes[0]);
    else setProdutoAberto((atual) => (atual === p.id ? null : p.id));
  };

  return (
    <Dialog open={aberto} onOpenChange={(o) => !o && onFechar()}>
      <DialogContent className="max-w-2xl max-h-[90dvh] overflow-y-auto overflow-x-hidden [&>*]:min-w-0" data-testid="dlg-congelados">
        <DialogHeader>
          <DialogTitle>Congelados</DialogTitle>
          <DialogDescription>Escolha o produto e o lote (validade). Cada clique soma 1 unidade; use o − para retirar.</DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded border border-gray-300 overflow-hidden">
            {[['bandeja', 'Bandeja'], ['base', 'Unidade']].map(([v, r]) => (
              <button key={v} type="button" onClick={() => setTipo(v)} data-testid={`tipo-${v}`}
                className={`px-3 py-1.5 text-sm font-semibold ${tipo === v ? 'bg-red-600 text-white' : 'bg-white text-gray-700 hover:bg-gray-50'}`}>{r}</button>
            ))}
          </div>
          {locais.length > 1 && (
            <select value={localId} onChange={(e) => setLocalId(e.target.value)} className="h-9 rounded border border-gray-300 px-2 text-sm" data-testid="sel-local">
              {locais.map((l) => <option key={l.id} value={l.id}>{l.nome}</option>)}
            </select>
          )}
          <div className="relative flex-1 min-w-[140px]">
            <Search className="h-4 w-4 absolute left-2 top-2.5 text-gray-400" />
            <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar produto" className="w-full h-9 pl-8 pr-2 rounded border border-gray-300 text-sm" />
          </div>
        </div>

        {erro && <p className="text-sm text-red-600">Não foi possível carregar os lotes: {erro}</p>}
        {carregando ? (
          <div className="flex items-center justify-center py-10 text-gray-500"><Loader2 className="h-5 w-5 animate-spin mr-2" /> Carregando lotes...</div>
        ) : locais.length === 0 && !erro ? (
          <p className="text-sm text-gray-600 py-6 text-center">Nenhum local marcado para aparecer no PDV. Configure em Locais.</p>
        ) : produtos.length === 0 && !erro ? (
          <p className="text-sm text-gray-600 py-6 text-center" data-testid="congelados-vazio">Nenhum produto com lote liberado para o PDV neste tipo.</p>
        ) : (
          <ul className="space-y-2">
            {produtos.map((p) => (
              <li key={p.id} className="border border-gray-200 rounded">
                <div className={`flex items-stretch ${qtdDoProduto(p) > 0 ? 'bg-sky-50' : ''}`}>
                <button type="button" onClick={() => clicarProduto(p)} data-testid={`prod-${p.id}`} className={`flex-1 min-w-0 flex items-center gap-3 p-2 text-left ${qtdDoProduto(p) > 0 ? 'hover:bg-sky-100' : 'hover:bg-gray-50'}`}>
                  <div className="h-10 w-10 rounded bg-gray-100 overflow-hidden flex items-center justify-center shrink-0">
                    {p.imagem_url ? <img src={p.imagem_url} alt="" className="h-full w-full object-cover" loading="lazy" /> : <ImageOff className="h-4 w-4 text-gray-300" />}
                  </div>
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-semibold text-gray-900 truncate">{p.nome}</span>
                    <span className="block text-xs text-gray-500">{p.lotes.length} lote(s) · {p.total_estoque} em estoque</span>
                  </span>
                  {qtdDoProduto(p) > 0 && (
                    <span data-testid={`no-pedido-${p.id}`} className="shrink-0 inline-flex items-center gap-1 rounded-full bg-sky-600 text-white text-xs font-bold px-2 py-1">
                      <Check className="h-3 w-3" /> {qtdDoProduto(p)}
                    </span>
                  )}
                  <span className="text-sm font-bold text-gray-900 whitespace-nowrap">{formatPreco(p.preco, casas)}</span>
                </button>
                {p.lotes.length === 1 && qtdDoProduto(p) > 0 && (
                  <button type="button" onClick={() => retirar(p.lotes[0])} aria-label={`Retirar 1 ${p.nome}`} data-testid={`retirar-${p.id}`}
                    className="shrink-0 w-12 flex items-center justify-center border-l border-sky-200 text-red-600 hover:bg-red-50">
                    <Minus className="h-5 w-5" />
                  </button>
                )}
                </div>
                {(produtoAberto === p.id) && (
                  <ul className="border-t border-gray-100 divide-y divide-gray-100">
                    {p.lotes.map((l) => {
                      const noCarrinho = qtdNoCarrinho(l.id);
                      const semSaldo = noCarrinho >= l.quantidade_disponivel;
                      return (
                        <li key={l.id} className="flex items-stretch">
                          <button type="button" disabled={semSaldo} onClick={() => escolher(p, l)} data-testid={`lote-${l.id}`}
                            className={`flex-1 min-w-0 flex items-center justify-between px-3 py-2 text-sm text-left hover:bg-red-50 disabled:opacity-60 disabled:hover:bg-transparent ${noCarrinho > 0 ? 'bg-sky-50' : ''}`}>
                            <span>Lote {l.numero_lote} · validade {formatarValidade(l.data_validade)}</span>
                            <span className="text-xs text-gray-600">{l.quantidade_disponivel - noCarrinho} disponível{noCarrinho > 0 ? ` (${noCarrinho} no pedido)` : ''}</span>
                          </button>
                          {noCarrinho > 0 && (
                            <button type="button" onClick={() => retirar(l)} aria-label={`Retirar 1 do lote ${l.numero_lote}`} data-testid={`retirar-lote-${l.id}`}
                              className="shrink-0 w-12 flex items-center justify-center border-l border-sky-200 bg-sky-50 text-red-600 hover:bg-red-50">
                              <Minus className="h-5 w-5" />
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}

        <div className="sticky bottom-0 -mx-6 -mb-6 px-6 py-3 bg-white border-t border-gray-200 flex items-center gap-3" data-testid="rodape-congelados">
          <div className="flex-1 min-w-0 text-sm">
            {aviso ? (
              <p className="font-semibold text-emerald-700 truncate" data-testid="aviso-adicionado" role="status">
                <Check className="inline h-4 w-4 mr-1" />Adicionada: {aviso.nome} (total {aviso.n})
              </p>
            ) : totalUnidades > 0 ? (
              <p className="text-gray-800"><span className="font-bold">{totalUnidades}</span> no pedido · {formatPreco(subtotalCongelados(linhas))}</p>
            ) : (
              <p className="text-gray-500">Nenhum congelado adicionado ainda.</p>
            )}
          </div>
          <button type="button" onClick={onFechar} data-testid="concluir-congelados" className="h-10 px-5 rounded bg-red-600 hover:bg-red-700 text-white text-sm font-bold">
            {totalUnidades > 0 ? 'Concluir' : 'Fechar'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
