// Congelados (bandejas) na venda mista do Pedidos Balcão: mesmas regras de lote do PDV Rápido.
// Só entram lotes ativos, não devolvidos, liberados para o PDV e com saldo, do tipo escolhido.
// O preço mostrado é o do cadastro; quem vale é o servidor (rpc_adicionar_congelados_pedido).

const arred2 = (n) => Math.round(Number(n || 0) * 100) / 100;

export const tipoLoteDe = (tipo) => (tipo === 'bandeja' ? 'bandeja' : 'base');

export function lotesDisponiveis(lotes, tipo) {
  const alvo = tipoLoteDe(tipo);
  return (lotes || []).filter((l) =>
    l.ativo === true && l.lote_devolvido !== true && l.liberado_pdv === true
    && Number(l.quantidade) > 0 && l.tipo_lote === alvo);
}

export function agruparProdutos(lotes, tipo) {
  const mapa = new Map();
  lotesDisponiveis(lotes, tipo).forEach((l) => {
    const p = l.produtos;
    if (!p) return;
    const preco = tipo === 'bandeja'
      ? parseFloat(Number(p.preco_bandeja).toFixed(2))
      : parseFloat(Number(p.preco_unitario).toFixed(3));
    if (!mapa.has(p.id)) mapa.set(p.id, { id: p.id, nome: p.nome, preco, imagem_url: p.imagem_url || null, lotes: [], total_estoque: 0 });
    const prod = mapa.get(p.id);
    prod.lotes.push({ id: l.id, numero_lote: l.numero_lote, data_validade: l.data_validade, quantidade_disponivel: Number(l.quantidade), tipo_lote: l.tipo_lote });
    prod.total_estoque += Number(l.quantidade);
  });
  const lista = [...mapa.values()];
  lista.forEach((p) => p.lotes.sort((a, b) => String(a.data_validade || '9999').localeCompare(String(b.data_validade || '9999'))));
  return lista.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

export const subtotalLinha = (linha) => arred2(Number(linha.quantidade) * Number(linha.preco));
export const subtotalCongelados = (linhas) => arred2((linhas || []).reduce((s, l) => s + subtotalLinha(l), 0));

// Uma linha por lote: adicionar o mesmo lote de novo soma a quantidade, sem passar do saldo.
export function adicionarLinha(linhas, produto, lote) {
  if (!(Number(produto.preco) > 0)) return { linhas, erro: `"${produto.nome}" está sem preço cadastrado.` };
  const atual = linhas.find((l) => l.lote_id === lote.id);
  if (atual) {
    if (atual.quantidade + 1 > lote.quantidade_disponivel) return { linhas, erro: `Máximo disponível no lote ${lote.numero_lote}: ${lote.quantidade_disponivel}.` };
    return { linhas: linhas.map((l) => (l.lote_id === lote.id ? { ...l, quantidade: l.quantidade + 1 } : l)) };
  }
  if (lote.quantidade_disponivel < 1) return { linhas, erro: `O lote ${lote.numero_lote} está sem saldo.` };
  return {
    linhas: [...linhas, {
      chave: lote.id, lote_id: lote.id, produto_id: produto.id, nome: produto.nome, numero_lote: lote.numero_lote,
      data_validade: lote.data_validade, tipo_lote: lote.tipo_lote, preco: produto.preco, quantidade: 1, max: lote.quantidade_disponivel,
    }],
  };
}

export function definirQuantidade(linhas, chave, n) {
  const q = Math.floor(Number(n)) || 0;
  return linhas
    .map((l) => (l.chave === chave ? { ...l, quantidade: Math.min(Math.max(0, q), l.max) } : l))
    .filter((l) => l.quantidade > 0);
}

export const itensParaRpc = (linhas) => linhas.map((l) => ({ lote_id: l.lote_id, quantidade: l.quantidade }));

export const formatarValidade = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : 'sem validade';
};
