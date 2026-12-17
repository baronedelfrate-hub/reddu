// Mensagem de WhatsApp do pedido agendado do Cardápio Digital, com todos os detalhes
// (data, itens, sabores dos combos, taxa, endereço, desconto e valor a pagar).
// O mesmo formato é usado na mensagem de "recebido" (função enviar-confirmacao-pedido).
import { agruparItensPedido } from './cupomPedidoCardapio';

const formatPreco = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const FUSO = 'America/Sao_Paulo';

// "17/12/2026 às 13:00hrs"
export const formatarDataAgendamento = (iso) => {
  const d = new Date(iso);
  const data = d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: FUSO });
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: FUSO });
  return `${data} às ${hora}hrs`;
};

// O endereço do cardápio vem do Google com o número (e o complemento) no fim, por exemplo
// "Rua X - Bairro, Cidade - SP, Brasil, 820 - Apto 61". Na mensagem o número fica logo depois da rua:
// "Rua X, 820 - Bairro, Cidade - SP, Brasil - Apto 61". Só muda o texto enviado; o endereço salvo não é alterado.
export const ajustarEnderecoMensagem = (endereco) => {
  const e = String(endereco || '').trim();
  const m = e.match(/^(.*),\s*(\d{1,5}[A-Za-z]?|s\/?n)(?:\s+-\s+(.+))?$/i);
  if (!m) return e;
  const [, bruto, numero, complemento] = m;
  const esc = numero.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const principal = bruto.replace(new RegExp(`,\\s*${esc}$`, 'i'), ''); // número repetido no fim
  let corpo;
  if (new RegExp(`^[^,]+,\\s*${esc}(?!\\d)`, 'i').test(principal)) {
    corpo = principal; // a rua já traz o número
  } else {
    const i = principal.search(/\s?-\s|,/);
    corpo = i > 0 ? `${principal.slice(0, i)}, ${numero}${principal.slice(i)}` : `${principal}, ${numero}`;
  }
  return complemento ? `${corpo} - ${complemento}` : corpo;
};

export const montarBlocoItens = (pedido) => {
  const nome = (i) => String(i.nome_item || '').toUpperCase();
  return agruparItensPedido(pedido).map((linha) => {
    if (linha.tipo === 'simples') {
      return `➡ *${linha.item.quantidade}x ${nome(linha.item)} = ${formatPreco(linha.item.subtotal)}*`;
    }
    const total = Number(linha.header.subtotal || 0) + linha.sabores.reduce((s, x) => s + Number(x.subtotal || 0), 0);
    const sabores = linha.sabores.map((s) => `${s.quantidade} - ${nome(s)}`).join('\n');
    return `➡ *${linha.header.quantidade}x ${nome(linha.header)} = ${formatPreco(total)}*${sabores ? `\n${sabores}` : ''}`;
  }).join('\n\n');
};

// `abertura`: primeira linha (a mensagem personalizada da loja, se houver).
export const montarMensagemPedidoAgendado = (pedido, abertura) => {
  const cabecalho = abertura || `*Pedido #${pedido.numero_pedido} confirmado!* ✅`;
  const entrega = pedido.tipo_entrega === 'entrega';
  const taxa = Number(pedido.taxa_entrega || 0);
  const desconto = Number(pedido.desconto_aplicado || 0);

  const partes = [cabecalho];
  partes.push(`*${entrega ? 'Entrega' : 'Retirada'}: ${formatarDataAgendamento(pedido.data_agendamento)}*`);
  partes.push(`*Itens:*\n${montarBlocoItens(pedido)}`);

  const endereco = ajustarEnderecoMensagem(pedido.endereco_entrega);
  partes.push(entrega
    ? [`🛵 *Delivery* ${taxa > 0 ? `(taxa de: *${formatPreco(taxa)}*)` : '(taxa grátis)'}`, endereco ? `🏠 ${endereco}` : null].filter(Boolean).join('\n')
    : '🏪 *Retirada na loja*');

  if (desconto > 0) partes.push(`*Desconto: -${formatPreco(desconto)}*`);
  const pagoOnline = pedido.forma_pagamento_online && pedido.status_pagamento === 'pago';
  const pagar = [pagoOnline ? `✅ *Pago online = ${formatPreco(pedido.total)}*` : `*Valor a Pagar = ${formatPreco(pedido.total)}*`];
  if (!pagoOnline && pedido.pagamento_entrega_tipo === 'dinheiro' && Number(pedido.troco_para) > 0) {
    pagar.push(`💵 Troco para ${formatPreco(pedido.troco_para)}`);
  }
  partes.push(pagar.join('\n'));

  return partes.join('\n\n');
};
