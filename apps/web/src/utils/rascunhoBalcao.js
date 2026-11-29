// Rascunho de pedido montado a partir de uma conversa do WhatsApp, levado até o Pedidos Balcão.
// A conversa (tela de Conversas) guarda o rascunho; o Pedidos Balcão lê uma vez e preenche o formulário
// para a atendente conferir. Nada é criado antes de ela clicar em "Gerar pedido".

const CHAVE = 'balcaoRascunho';
export const ROTA_BALCAO = '/dashboard/pdv-pedidos-balcao';

export function guardarRascunho(payload) {
  try {
    sessionStorage.setItem(CHAVE, JSON.stringify({ criado_em: Date.now(), ...payload }));
    return true;
  } catch { return false; }
}

// Lê e apaga. Rascunho antigo (mais de 15 minutos) é descartado: o cardápio e o estoque podem ter mudado.
export function lerRascunho(maxIdadeMs = 15 * 60 * 1000, agora = Date.now()) {
  try {
    const bruto = sessionStorage.getItem(CHAVE);
    if (!bruto) return null;
    sessionStorage.removeItem(CHAVE);
    const o = JSON.parse(bruto);
    if (!o || !o.rascunho || agora - Number(o.criado_em) > maxIdadeMs) return null;
    return o;
  } catch { return null; }
}

const comboEhMinimo = (item) => item.combo_modo === 'livre' || !!item.combo_permite_acima;
const comboLimite = (item) => (comboEhMinimo(item) ? (item.quantidade_maxima || Infinity) : item.combo_quantidade_total);
const comboValido = (item, total) => (comboEhMinimo(item) ? total >= item.combo_quantidade_total && total <= comboLimite(item) : total === item.combo_quantidade_total);
const fatorPrecoCombo = (item, total) => (
  item.combo_permite_acima && Number(item.preco) > 0 && total > item.combo_quantidade_total ? total / item.combo_quantidade_total : 1
);
const textoSabores = (sabores) => (sabores || []).map((s) => `${s.quantidade} ${s.nome}`).join(', ');

// Converte as linhas do rascunho em linhas do carrinho do Pedidos Balcão, com as MESMAS regras do balcão
// (combo, mínimo/máximo, estoque, adicionais). O que não puder entrar sozinho volta em "naoAdicionados".
export function montarCartDoRascunho(rascunho, { itensBrutos, saboresPorItem, gruposPorItem }, agora = Date.now()) {
  const cart = [];
  const naoAdicionados = [];
  let seq = 0;
  for (const linha of rascunho?.itens || []) {
    const item = (itensBrutos || []).find((i) => i.id === linha.item_id);
    const rotulo = `${linha.nome || 'Item'}${linha.sabores?.length ? ` (${textoSabores(linha.sabores)})` : linha.quantidade > 1 ? ` x${linha.quantidade}` : ''}`;
    if (!item) { naoAdicionados.push({ texto: rotulo, motivo: 'Esse item não está mais no cardápio.' }); continue; }
    if ((gruposPorItem?.[item.id] || []).length > 0) { naoAdicionados.push({ texto: rotulo, motivo: 'Tem adicionais para escolher: adicione pelo cardápio.' }); continue; }
    if (!linha.ok) { naoAdicionados.push({ texto: rotulo, motivo: linha.aviso || 'Precisa de conferência.' }); continue; }
    const isCombo = item.combo_quantidade_total != null;

    if (isCombo) {
      const opcoes = saboresPorItem?.[item.id] || [];
      const sabores = [];
      let falta = false;
      for (const s of linha.sabores || []) {
        const o = opcoes.find((x) => x.id === s.opcao_id);
        if (!o) { falta = true; break; }
        sabores.push({ opcaoId: o.id, nome: o.nome, quantidade: s.quantidade, precoAdicional: Number(o.preco_adicional) || 0 });
      }
      const total = sabores.reduce((t, s) => t + s.quantidade, 0);
      if (falta || sabores.length === 0 || !comboValido(item, total)) { naoAdicionados.push({ texto: rotulo, motivo: 'Os sabores não batem com as regras do item. Monte pelo cardápio.' }); continue; }
      seq += 1;
      cart.push({ chave: `${item.id}-${agora}-${seq}`, item, isCombo: true, quantidade: 1, sabores, adicionais: [], fatorPreco: fatorPrecoCombo(item, total) });
      continue;
    }

    if (!item.produto_id || !item.local_id) { naoAdicionados.push({ texto: rotulo, motivo: 'Esse item não está ligado ao estoque.' }); continue; }
    let quantidade = Math.max(1, Math.floor(linha.quantidade) || 1);
    const existente = cart.find((c) => c.chave === item.id);
    if (existente) quantidade += existente.quantidade;
    if (item.quantidade_maxima && quantidade > item.quantidade_maxima) quantidade = item.quantidade_maxima;
    if (existente) existente.quantidade = quantidade;
    else cart.push({ chave: item.id, item, isCombo: false, quantidade, sabores: [], adicionais: [] });
  }
  return { cart, naoAdicionados };
}
