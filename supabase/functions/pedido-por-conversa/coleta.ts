// Etapa 2 (robô): decide o próximo passo de um pedido que chega pelo WhatsApp e escreve as mensagens ao cliente.
// Tudo aqui é determinístico e sem rede: a IA só extrai a proposta (logica.ts); o texto enviado ao cliente
// é montado a partir de dados JÁ validados contra o cardápio.

import type { LinhaRascunho, Rascunho } from './logica.ts';

export const MAX_PERGUNTAS = 3;

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Filtro barato antes de gastar uma chamada de IA: a mensagem tem cara de pedido?
export function pareceTextoDePedido(texto: string): boolean {
  const t = semAcento(String(texto || ''));
  if (!t.trim()) return false;
  if (/\d/.test(t)) return true;
  return /\b(quero|queria|queremos|gostaria|preciso|precisamos|pedido|pedir|encomenda|encomendar|cento|duzia|dezena|entrega|entregar|retirada|retirar|buscar|endereco|pix|dinheiro|cartao|amanha|hoje|sabado|domingo|segunda|terca|quarta|quinta|sexta)\b/.test(t);
}

export type Falta = 'entrega' | 'endereco' | 'pagamento' | 'quando' | 'nome';

export type Passo =
  | { tipo: 'nada'; motivo: string }
  | { tipo: 'perguntar'; texto: string; faltas: Falta[]; problemas: number }
  | { tipo: 'criar' };

const nomeCurto = (l: LinhaRascunho) => (l.sabores.length > 0 ? `${l.sabores.map((s) => `${s.quantidade} ${s.nome}`).join(' + ')}` : `${l.quantidade}× ${l.nome}`);

export function resumoItens(itens: LinhaRascunho[]): string {
  return itens.map(nomeCurto).join(' + ');
}

export function faltasDoPedido(r: Rascunho, nomeConhecido: boolean): Falta[] {
  const f: Falta[] = [];
  if (!r.entrega) f.push('entrega');
  else if (r.entrega === 'entrega' && !r.rua) f.push('endereco');
  if (!r.pagamento) f.push('pagamento');
  if (!r.data_hora && !r.para_agora) f.push('quando');
  if (!nomeConhecido) f.push('nome');
  return f;
}

const PERGUNTA: Record<Falta, string> = {
  entrega: 'Vai ser *entrega* ou *retirada*?',
  endereco: 'Qual o endereço de entrega (rua, número e bairro)?',
  pagamento: 'Como prefere pagar: *Pix*, *dinheiro* ou *cartão*?',
  quando: 'Para quando você precisa do pedido (dia e horário)?',
  nome: 'Qual o seu nome?',
};

export function decidirProximoPasso(r: Rascunho, opts: { nomeConhecido: boolean; linkCardapio?: string | null }): Passo {
  const itensOk = r.itens.filter((i) => i.ok);
  const itensRuins = r.itens.filter((i) => !i.ok);
  if (r.itens.length === 0 && r.nao_encontrados.length === 0) return { tipo: 'nada', motivo: 'sem pedido na conversa' };

  const problemas: string[] = [];
  for (const i of itensRuins) {
    if (i.soma != null && i.regra) problemas.push(`${i.nome}: os sabores somam ${i.soma} e preciso de ${i.regra}. Pode me confirmar a quantidade de cada sabor?`);
    else problemas.push(`${i.nome}: não consegui confirmar a quantidade. Pode me dizer de novo?`);
  }
  for (const n of r.nao_encontrados) {
    problemas.push(`Não encontrei "${n.texto}" no nosso cardápio. Pode dizer como aparece no cardápio${opts.linkCardapio ? ` (${opts.linkCardapio})` : ''}?`);
  }
  const faltas = faltasDoPedido(r, opts.nomeConhecido);

  if (problemas.length === 0 && faltas.length === 0 && itensOk.length > 0) return { tipo: 'criar' };

  const linhas: string[] = [];
  if (itensOk.length > 0) linhas.push(`Anotei: ${resumoItens(itensOk)}.`);
  if (problemas.length > 0) linhas.push(`Preciso de uma ajuda:\n${problemas.map((p) => `• ${p}`).join('\n')}`);
  if (faltas.length > 0) linhas.push(`${problemas.length > 0 ? 'E também' : 'Para finalizar,'} me diga:\n${faltas.map((f, i) => `${i + 1}. ${PERGUNTA[f]}`).join('\n')}`);
  return { tipo: 'perguntar', texto: linhas.join('\n\n'), faltas, problemas: problemas.length };
}

export const TEXTO_PASSAR_PARA_EQUIPE = 'Vou passar para a nossa equipe finalizar o seu pedido com você, tudo bem? Já deixei o que você pediu anotado. 🙏';
export const TEXTO_SEM_ESTOQUE = 'Alguns itens não estão disponíveis nessa quantidade agora. Nossa equipe vai falar com você para ajustar o pedido. 🙏';
export const TEXTO_FORA_DA_AREA = 'Não consegui confirmar a entrega nesse endereço. Nossa equipe vai falar com você para resolver. 🙏';

// Linhas do pedido no formato da rpc_criar_pedido_cardapio (mesmo contrato do Pedidos Balcão).
export function itensParaRpc(itens: LinhaRascunho[]) {
  return itens.filter((i) => i.ok).map((i) => ({
    cardapio_item_id: i.item_id,
    quantidade: i.quantidade,
    ...(i.sabores.length > 0 ? { sabores: i.sabores.map((s) => ({ opcao_id: s.opcao_id, quantidade: s.quantidade })) } : {}),
  }));
}

export const enderecoCompleto = (r: Rascunho) => (r.rua
  ? `${r.rua}${r.numero ? `, ${r.numero}` : ''}${r.complemento ? ` - ${r.complemento}` : ''}`
  : '');

// "AAAA-MM-DDTHH:MM" em horário de Brasília → ISO UTC para a RPC.
export const dataAgendamentoISO = (dataHora: string | null) => (dataHora ? new Date(`${dataHora}:00-03:00`).toISOString() : null);

export const OBS_ROBO = 'Pedido montado pelo robô a partir do WhatsApp. Conferir os itens e o endereço antes de aceitar.';

const PAGAMENTO: Record<string, string> = { dinheiro: 'dinheiro', cartao: 'cartão', pix: 'Pix' };
const fmtDataHora = (s: string) => {
  const [d, h] = s.split('T');
  const [a, m, di] = d.split('-');
  return `${di}/${m}/${a} às ${h}`;
};
const brl = (v: number) => `R$ ${v.toFixed(2).replace('.', ',')}`;

export function mensagemPedidoAnotado(r: Rascunho, numero: number | string | null, extras: { taxa?: number | null; total?: number | null }): string {
  const linhas = [`Pedido${numero ? ` nº ${numero}` : ''} anotado! ✅`, '', `• ${resumoItens(r.itens.filter((i) => i.ok))}`];
  if (r.entrega === 'entrega') linhas.push(`• Entrega: ${enderecoCompleto(r)}${extras.taxa != null ? ` (taxa ${brl(extras.taxa)})` : ''}`);
  else linhas.push('• Retirada na loja');
  linhas.push(`• Para: ${r.data_hora ? fmtDataHora(r.data_hora) : 'o quanto antes'}`);
  if (r.pagamento) linhas.push(`• Pagamento: ${PAGAMENTO[r.pagamento]}${r.troco_para ? ` (troco para ${brl(r.troco_para)})` : ''}`);
  if (extras.total != null) linhas.push(`• Total: ${brl(extras.total)}`);
  linhas.push('', 'Nossa equipe vai confirmar em instantes. Obrigado! 🙌');
  return linhas.join('\n');
}
