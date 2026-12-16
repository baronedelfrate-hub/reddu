// Mensagem de WhatsApp do pedido do Cardápio Digital com todos os detalhes
// (itens, sabores dos combos, taxa, endereço e valor a pagar). Usada no aviso
// de "confirmado" dos pedidos agendados.
import { agruparItensPedido } from './cupomPedidoCardapio';

const formatPreco = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const FUSO = 'America/Sao_Paulo';

const capitalizar = (s) => s.split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('-');

// "Sexta-Feira 18/12/2026 às 13:00h"
export const formatarDataAgendamento = (iso) => {
  const d = new Date(iso);
  const dia = capitalizar(d.toLocaleDateString('pt-BR', { weekday: 'long', timeZone: FUSO }));
  const data = d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: FUSO });
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: FUSO });
  return `${dia} ${data} às ${hora}h`;
};

export const montarBlocoItens = (pedido) => {
  const nome = (i) => String(i.nome_item || '').toUpperCase();
  return agruparItensPedido(pedido).map((linha) => {
    if (linha.tipo === 'simples') {
      return `➡ *${linha.item.quantidade}x ${nome(linha.item)} = ${formatPreco(linha.item.subtotal)}*`;
    }
    const total = Number(linha.header.subtotal || 0) + linha.sabores.reduce((s, x) => s + Number(x.subtotal || 0), 0);
    const sabores = linha.sabores.map((s) => `${s.quantidade}x ${nome(s)}`).join('\n');
    return `➡ *${linha.header.quantidade}x ${nome(linha.header)} = ${formatPreco(total)}*${sabores ? `\n${sabores}` : ''}`;
  }).join('\n\n');
};

// `abertura`: texto inicial (a mensagem personalizada da loja, se houver).
export const montarMensagemPedidoAgendado = (pedido, abertura) => {
  const cabecalho = abertura
    || `Pedido *nº ${pedido.numero_pedido}* agendado para *${formatarDataAgendamento(pedido.data_agendamento)}* 🕙`;
  const taxa = Number(pedido.taxa_entrega || 0);
  const desconto = Number(pedido.desconto_aplicado || 0);

  const partes = [cabecalho, `*Itens:*\n${montarBlocoItens(pedido)}`];

  const entrega = pedido.tipo_entrega === 'entrega';
  const linhasEntrega = entrega
    ? [`🛵 *Delivery* ${taxa > 0 ? `(taxa de: *${formatPreco(taxa)}*)` : '(taxa grátis)'}`, pedido.endereco_entrega ? `🏠 ${pedido.endereco_entrega}` : null]
    : ['🏪 *Retirada na loja*'];
  partes.push(linhasEntrega.filter(Boolean).join('\n'));

  const fim = [];
  if (desconto > 0) fim.push(`🏷 Desconto: -${formatPreco(desconto)}`);
  const pagoOnline = pedido.forma_pagamento_online && pedido.status_pagamento === 'pago';
  fim.push(pagoOnline ? `✅ *Pago online = ${formatPreco(pedido.total)}*` : `*Valor a Pagar = ${formatPreco(pedido.total)}*`);
  if (!pagoOnline && pedido.pagamento_entrega_tipo === 'dinheiro' && Number(pedido.troco_para) > 0) {
    fim.push(`💵 Troco para ${formatPreco(pedido.troco_para)}`);
  }
  partes.push(fim.join('\n'));

  return partes.join('\n\n');
};
