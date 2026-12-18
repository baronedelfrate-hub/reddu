import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Helmet } from 'react-helmet';
import { useAuth } from '@/contexts/AuthContext';
import { invocarFuncao } from '@/lib/invocarFuncao';
import { supabase } from '@/lib/customSupabaseClient';
import DashboardLayout from '@/components/DashboardLayout';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Loader2, ShoppingBag, Phone, MapPin, Store, Clock, XCircle, ChevronRight, Eye, RotateCcw, CalendarClock, BellRing, Printer, Wallet, Archive, ArchiveRestore, Receipt, Timer, RefreshCw,
} from 'lucide-react';
import RegistrarPagamentoModal from '@/components/pedidos-cardapio/RegistrarPagamentoModal';
import { useNFCeEmission } from '@/hooks/useNFCeEmission';
import { textoOrigemItem, atualizarPagamentoPedido } from '@/utils/cupomPedidoCardapio';
import { montarMensagemPedidoAgendado } from '@/utils/mensagemPedidoWhatsApp';

const COLUNAS = [
  { status: 'PENDENTE', label: 'Pendente', color: 'border-amber-300 bg-amber-50', dot: 'bg-amber-400' },
  { status: 'CONFIRMADO', label: 'Confirmado', color: 'border-blue-300 bg-blue-50', dot: 'bg-blue-400' },
  { status: 'EM_PREPARO', label: 'Em preparo', color: 'border-violet-300 bg-violet-50', dot: 'bg-violet-400' },
  { status: 'PRONTO', label: 'Pronto', color: 'border-emerald-300 bg-emerald-50', dot: 'bg-emerald-400' },
  { status: 'ENTREGUE', label: 'Entregue', color: 'border-gray-300 bg-gray-50', dot: 'bg-gray-400' },
];
const STATUS_ORDER = COLUNAS.map((c) => c.status);
const STATUS_LABEL = Object.fromEntries(COLUNAS.map((c) => [c.status, c.label]));
STATUS_LABEL.CANCELADO = 'Cancelado';

// Texto curto do que a Cielo respondeu na consulta do Pix (status oficiais da Cielo).
const STATUS_CIELO = {
  0: 'não finalizado', 1: 'autorizado', 2: 'pago', 3: 'negado', 10: 'cancelado', 11: 'estornado',
  12: 'aguardando o pagamento', 13: 'abortado', 20: 'agendado',
};
const descreverConsultaCielo = (r) => {
  if (!r) return '';
  if (r.consulta_ok === false) {
    if (r.motivo === 'falha_cielo') return `A Cielo recusou a consulta (HTTP ${r.cielo_http ?? '?'})`;
    if (r.motivo === 'sem_payment_id') return 'Pedido sem código de pagamento da Cielo';
    if (r.motivo === 'sem_config') return 'Cielo não configurada';
    return 'Falha ao consultar a Cielo';
  }
  const n = r.cielo_status;
  return n === null || n === undefined ? 'Resposta da Cielo sem status' : `Status na Cielo: ${STATUS_CIELO[n] || 'desconhecido'} (${n})`;
};

export default function PedidosCardapioPage() {
  const { empresaId, empresaNome, isAdmin } = useAuth();
  const { toast } = useToast();
  const { emitirNFCeHook } = useNFCeEmission();
  const [emitindoNfId, setEmitindoNfId] = useState(null);

  // Relógio compartilhado pelo contador de preparo de todos os cards — um só
  // setInterval pra tela inteira, em vez de um por card.
  const [agora, setAgora] = useState(() => Date.now());
  useEffect(() => {
    const interval = setInterval(() => setAgora(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  const [loading, setLoading] = useState(true);
  const [pedidos, setPedidos] = useState([]);
  const [mostrarCancelados, setMostrarCancelados] = useState(false);
  const [expandido, setExpandido] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [canceling, setCanceling] = useState(false);
  const [pedidosNovosIds, setPedidosNovosIds] = useState(new Set());
  const idsConhecidosRef = useRef(null); // null = ainda não carregou nenhuma vez
  const [pagamentoTarget, setPagamentoTarget] = useState(null);
  const [arquivando, setArquivando] = useState(null); // id do pedido sendo (des)arquivado

  // Arquivados: entregues/cancelados há mais de 24h somem da fila automaticamente
  // (varredura horária no banco) pra não deixar a coluna "Entregue" gigante.
  // A lista só é buscada quando o usuário abre "Ver arquivados".
  const [mostrarArquivados, setMostrarArquivados] = useState(false);
  const [arquivados, setArquivados] = useState([]);
  const [carregandoArquivados, setCarregandoArquivados] = useState(false);

  // Impressão automática: quando o PIX de um pedido cai, ele avança sozinho
  // pra "Confirmado" (ver loadData) e, se essa opção estiver ligada, já
  // imprime na hora — sem precisar clicar em nada. Fica salvo por aparelho
  // (cada terminal/impressora pode querer um comportamento diferente).
  const [impressaoAutomatica, setImpressaoAutomatica] = useState(() => {
    try { return localStorage.getItem('cardapio_impressao_automatica') !== 'false'; } catch { return true; }
  });
  const toggleImpressaoAutomatica = () => {
    setImpressaoAutomatica((prev) => {
      const novo = !prev;
      try { localStorage.setItem('cardapio_impressao_automatica', String(novo)); } catch (e) { /* ignore */ }
      return novo;
    });
  };

  // statusPagamentoAnteriorRef: guarda o status_pagamento visto no último
  // loadData pra detectar a transição pendente → pago e avançar o pedido
  // sozinho pra "Confirmado". moverStatusRef sempre aponta pra versão mais
  // recente de moverStatus (definida mais abaixo), pra não usar closure
  // velha (loadData é memoizado e não é recriado a cada render).
  const statusPagamentoAnteriorRef = useRef({});
  const moverStatusRef = useRef(null);
  const autoAvancadosRef = useRef(new Set()); // pedidos que o auto-avanço do Pix já tentou mover (não repete a cada 5 s)

  const tocarSom = () => {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const beep = (inicio, freq) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.25, ctx.currentTime + inicio);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + inicio + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + inicio);
        osc.stop(ctx.currentTime + inicio + 0.35);
      };
      beep(0, 880);
      beep(0.18, 1180);
    } catch (e) {
      console.warn('Não foi possível tocar o som de notificação:', e);
    }
  };

  const loadData = useCallback(async (silencioso = false) => {
    if (!empresaId) {
      if (!silencioso) setLoading(false);
      return;
    }
    if (!silencioso) setLoading(true);
    try {
      // vendas(...) traz o pagamento registrado na venda que a
      // rpc_criar_pedido_cardapio já cria por trás do pedido (ligada por
      // venda_id) — usado só pra decidir se mostra "Registrar pagamento" no
      // card (pedidos "pra pagar na entrega/retirada" criados pelo PDV
      // Pedidos Balcão). Nenhum total/status do pedido em si depende disso.
      const { data, error } = await supabase
        .from('pedidos_cardapio')
        .select('*, pedidos_cardapio_itens(*, locais(nome), lotes(numero_lote, data_validade)), vendas(financeiro_baixado, forma_pagamento, forma_pagamento_detalhes, cpf_cliente, status_fiscal, nfe_url_pdf, nfe_erro_mensagem)')
        .eq('empresa_id', empresaId)
        .eq('arquivado', false)
        .order('created_at', { ascending: true });
      if (error) throw error;

      // Pedidos agendados e do Balcão ficam na tela "Pedidos Agendados" enquanto
      // pendentes — só entram neste quadro quando alguém inicia a produção
      // (status deixa de ser PENDENTE). Assim o Pix de um agendado também não
      // empurra o pedido pra produção antes da hora.
      const novaLista = (data || []).filter((p) => !(p.status === 'PENDENTE' && (p.data_agendamento || p.origem === 'balcao')));
      const idsAtuais = new Set(novaLista.map((p) => p.id));

      if (idsConhecidosRef.current !== null) {
        const novos = novaLista.filter((p) => !idsConhecidosRef.current.has(p.id));
        if (novos.length > 0) {
          tocarSom();
          novos.forEach((p) => {
            toast({ title: `🔔 Novo pedido #${p.numero_pedido}`, description: p.cliente_nome });
          });
          setPedidosNovosIds((prev) => new Set([...prev, ...novos.map((p) => p.id)]));
          novos.forEach((p) => {
            setTimeout(() => {
              setPedidosNovosIds((prev) => {
                const next = new Set(prev);
                next.delete(p.id);
                return next;
              });
            }, 15000);
          });
        }
      }
      idsConhecidosRef.current = idsAtuais;

      // PIX que acabou de cair: pedido ainda "Pendente" na fila mas o
      // pagamento virou "pago" desde o último loadData → avança sozinho pra
      // "Confirmado" (e imprime, se a impressão automática estiver ligada).
      // Também pega o Pix que caiu enquanto a tela não estava olhando (aberta depois do pagamento, ou
      // o painel estava em outra página): pedido de app, pago nas últimas 3 horas e ainda Pendente.
      // Antes só avançava quem a tela via virar "pago" ao vivo, e o pedido #80 ficou 8 min parado.
      const statusAnterior = statusPagamentoAnteriorRef.current;
      const limitePagoRecente = Date.now() - 3 * 60 * 60 * 1000;
      const pedidosRecemPagos = novaLista.filter((p) => {
        if (p.status !== 'PENDENTE' || p.status_pagamento !== 'pago') return false;
        if (autoAvancadosRef.current.has(p.id)) return false;
        const viuVirarPago = !!statusAnterior[p.id] && statusAnterior[p.id] !== 'pago';
        const pagoRecente = !!p.forma_pagamento_online && !!p.pago_em && new Date(p.pago_em).getTime() > limitePagoRecente;
        return viuVirarPago || pagoRecente;
      });
      statusPagamentoAnteriorRef.current = Object.fromEntries(novaLista.map((p) => [p.id, p.status_pagamento]));
      pedidosRecemPagos.forEach((p) => {
        autoAvancadosRef.current.add(p.id);
        moverStatusRef.current?.(p, 'CONFIRMADO');
      });

      setPedidos(novaLista);
    } catch (error) {
      console.error('Erro ao carregar pedidos do cardápio:', error);
      if (!silencioso) toast({ title: 'Erro ao carregar pedidos', description: error.message, variant: 'destructive' });
    } finally {
      if (!silencioso) setLoading(false);
    }
  }, [empresaId, toast]);

  useEffect(() => { loadData(); }, [loadData]);

  useEffect(() => {
    const interval = setInterval(() => loadData(true), 5000);
    return () => clearInterval(interval);
  }, [loadData]);

  // Pix pela Cielo: o status só muda se alguém perguntar à Cielo. Antes isso só
  // acontecia com a tela do cliente aberta; se ele fechava depois de pagar (ou o
  // aviso automático da Cielo não chegava), o pedido ficava "Aguardando PIX" pra
  // sempre. Aqui a tela da equipe pergunta sozinha (a cada 20 s, só pedidos
  // recentes) e também por botão. Quando a Cielo diz que pagou, a função grava
  // "pago" e o loadData avança o pedido pra Confirmado (e imprime).
  const [verificandoPagamentoId, setVerificandoPagamentoId] = useState(null);
  const [diagCielo, setDiagCielo] = useState({}); // pedido.id -> última resposta da Cielo, em texto
  const [confirmarManualAlvo, setConfirmarManualAlvo] = useState(null);
  const [estornoAlvo, setEstornoAlvo] = useState(null);
  const [estornoValor, setEstornoValor] = useState('');
  const [estornando, setEstornando] = useState(false);

  const restanteEstorno = (p) => Math.max(0, Math.round(((Number(p?.total) || 0) - (Number(p?.estornado_valor) || 0)) * 100) / 100);
  const podeEstornar = (p) => !!isAdmin?.() && p.forma_pagamento_online === 'pix' && !!p.cielo_payment_id
    && p.status_pagamento === 'pago' && restanteEstorno(p) > 0;
  const abrirEstorno = (p) => { setEstornoAlvo(p); setEstornoValor(restanteEstorno(p).toFixed(2).replace('.', ',')); };

  const confirmarEstorno = async () => {
    if (!estornoAlvo) return;
    const valor = Number(String(estornoValor).replace(',', '.'));
    if (!Number.isFinite(valor) || valor <= 0 || valor > restanteEstorno(estornoAlvo) + 0.001) {
      toast({ title: 'Valor inválido', description: `Informe um valor entre R$ 0,01 e R$ ${restanteEstorno(estornoAlvo).toFixed(2).replace('.', ',')}.`, variant: 'destructive' });
      return;
    }
    setEstornando(true);
    try {
      const r = await invocarFuncao('cielo-estornar-pagamento', { pedido_id: estornoAlvo.id, valor });
      toast({ title: 'Estorno feito', description: `R$ ${Number(r.valor).toFixed(2).replace('.', ',')} devolvidos ao cliente pelo Pix.` });
      setEstornoAlvo(null);
      loadData();
    } catch (error) {
      toast({ title: 'Não foi possível estornar', description: error.message, variant: 'destructive' });
    } finally {
      setEstornando(false);
    }
  };
  const [confirmandoManual, setConfirmandoManual] = useState(false);
  const pedidosRef = useRef([]);
  useEffect(() => { pedidosRef.current = pedidos; }, [pedidos]);

  const verificarPagamentoCielo = useCallback(async (lista) => {
    const resultados = await Promise.all(lista.map(async (p) => {
      try {
        const { data, error } = await supabase.functions.invoke('cielo-verificar-pagamento', { body: { pedido_id: p.id } });
        if (error) return { pedido: p, status: null, consulta_ok: false, motivo: 'erro_funcao' };
        return {
          pedido: p, status: data?.status ?? null, consulta_ok: data?.consulta_ok !== false,
          cielo_status: data?.cielo_status ?? null, cielo_http: data?.cielo_http ?? null, motivo: data?.motivo ?? null,
        };
      } catch {
        return { pedido: p, status: null, consulta_ok: false, motivo: 'erro_funcao' };
      }
    }));
    setDiagCielo((prev) => ({ ...prev, ...Object.fromEntries(resultados.map((r) => [r.pedido.id, descreverConsultaCielo(r)])) }));
    if (resultados.some((r) => r.status && r.status !== 'pendente')) await loadData(true);
    return resultados;
  }, [loadData]);

  // Chave dos Pix da Cielo ainda pendentes: quando muda (pedido novo, ou a lista acabou
  // de carregar), já consulta na hora em vez de esperar o próximo ciclo de 20 s.
  const chavePixPendentes = pedidos
    .filter((p) => p.cielo_payment_id && p.forma_pagamento_online && p.status_pagamento === 'pendente' && p.status !== 'CANCELADO')
    .map((p) => p.id).join(',');

  useEffect(() => {
    const checar = () => {
      const limite = Date.now() - 48 * 3600 * 1000;
      const pendentes = pedidosRef.current
        .filter((p) => p.cielo_payment_id && p.forma_pagamento_online && p.status_pagamento === 'pendente' && p.status !== 'CANCELADO'
          && new Date(p.created_at).getTime() > limite)
        .slice(0, 5);
      if (pendentes.length > 0) verificarPagamentoCielo(pendentes);
    };
    checar();
    const interval = setInterval(checar, 20000);
    return () => clearInterval(interval);
  }, [verificarPagamentoCielo, chavePixPendentes]);

  const verificarPagamentoManual = async (pedido) => {
    if (verificandoPagamentoId) return;
    setVerificandoPagamentoId(pedido.id);
    try {
      const [r] = await verificarPagamentoCielo([pedido]);
      const detalhe = descreverConsultaCielo(r);
      if (r?.status === 'pago') toast({ title: `Pedido #${pedido.numero_pedido}: pagamento confirmado`, className: 'bg-emerald-600 text-white border-none' });
      else if (!r?.consulta_ok) toast({ title: 'Não consegui consultar a Cielo', description: detalhe, variant: 'destructive' });
      else toast({ title: `Pedido #${pedido.numero_pedido}: a Cielo não confirmou o pagamento`, description: `${detalhe}. Se o dinheiro já caiu, use "Confirmar pagamento manualmente".` });
    } finally {
      setVerificandoPagamentoId(null);
    }
  };

  // Dinheiro já caiu mas a Cielo não confirmou (ou a consulta falha): a loja confirma o recebimento.
  // Usa a mesma função do banco da tela de Pedidos Agendados (marca como pago "confirmado pela loja");
  // em seguida o loadData vê pendente -> pago e avança o pedido pra Confirmado.
  const confirmarPagamentoManual = async () => {
    const alvo = confirmarManualAlvo;
    if (!alvo) return;
    setConfirmandoManual(true);
    try {
      const { error } = await supabase.rpc('rpc_aceitar_pedido_cardapio', { p_pedido_id: alvo.id, p_pagamento_confirmado: true, p_origem: null });
      if (error) throw error;
      toast({ title: `Pedido #${alvo.numero_pedido}: pagamento confirmado pela loja`, className: 'bg-emerald-600 text-white border-none' });
      setConfirmarManualAlvo(null);
      await loadData(true);
    } catch (e) {
      toast({ title: 'Não foi possível confirmar o pagamento', description: e.message?.replace(/^.*ERROR:\s*/i, ''), variant: 'destructive' });
    } finally {
      setConfirmandoManual(false);
    }
  };

  const rotuloFormaPagamento = (f) => {
    const mapa = {
      dinheiro: 'Dinheiro', pix: 'Pix', credito: 'Cartão de crédito', debito: 'Cartão de débito',
      cartao: 'Cartão', cartao_credito: 'Cartão de crédito', cartao_debito: 'Cartão de débito',
    };
    const chave = String(f || '').toLowerCase();
    return mapa[chave] || (f ? String(f) : '');
  };

  // Bloco "Pagamento" do cupom: online (pago/aguardando) ou a cobrar na entrega/retirada.
  const montarPagamentoHtml = (pedido) => {
    const online = pedido.forma_pagamento_online;
    if (online) {
      const pago = pedido.status_pagamento === 'pago';
      return `<div class="info">Forma de pagamento: ${rotuloFormaPagamento(online)} (online)</div>`
        + `<div class="info bold">${pago ? '* PAGO - nao cobrar *' : '* PAGAMENTO ONLINE PENDENTE *'}</div>`;
    }
    const tipoEntrega = pedido.pagamento_entrega_tipo; // 'dinheiro' | 'cartao' | 'pix' | null (pedidos antigos)
    const forma = tipoEntrega === 'cartao' ? 'Cartão (maquininha)'
      : tipoEntrega === 'pix' ? 'Pix'
      : tipoEntrega === 'dinheiro' ? 'Dinheiro'
        : rotuloFormaPagamento(pedido.vendas?.forma_pagamento);
    const quando = pedido.tipo_entrega === 'entrega' ? 'na entrega' : 'na retirada';
    let html = `<div class="info">Forma de pagamento: ${forma && forma !== 'A combinar' ? `${forma} (${quando})` : `Pagar ${quando}`}</div>`;
    if (tipoEntrega === 'dinheiro') {
      const trocoPara = Number(pedido.troco_para || 0);
      html += trocoPara > 0
        ? `<div class="info">Troco para: ${formatPreco(trocoPara)} (troco ${formatPreco(Math.max(0, trocoPara - Number(pedido.total || 0)))})</div>`
        : `<div class="info">Troco: Nao precisa</div>`;
    }
    if (tipoEntrega === 'cartao' && pedido.taxa_retorno_aplicada) {
      html += `<div class="info">Taxa de entrega inclui retorno da maquininha</div>`;
    }
    return html + `<div class="info bold">* Cobrar do cliente *</div>`;
  };

  // Busca o pagamento atual (o webhook pode ter confirmado depois de a tela carregar o pedido) e imprime.
  const imprimirPedido = async (pedidoTela) => {
    const pedido = await atualizarPagamentoPedido(pedidoTela);
    try {
      const printWindow = window.open('', '_blank', 'width=400,height=700');
      if (!printWindow) {
        toast({ title: 'Popup bloqueado', description: 'Permita popups para este site pra imprimir automaticamente.', variant: 'destructive' });
        return;
      }

      const linhas = agruparItens(pedido);
      const taxaCupom = Number(pedido.taxa_entrega || 0);
      const descontoCupom = Number(pedido.desconto_aplicado || 0);
      const subtotalCupom = Math.max(0, Number(pedido.total || 0) - taxaCupom + descontoCupom);
      const itensHtml = linhas.map((linha) => {
        if (linha.tipo === 'simples') {
          const o = textoOrigemItem(linha.item);
          return `<div class="linha"><span>${linha.item.quantidade}x ${linha.item.nome_item}</span><span>${formatPreco(linha.item.subtotal)}</span></div>${o ? `<div class="origem">${o}</div>` : ''}`;
        }
        const saboresHtml = linha.sabores.map((s) => {
          const o = textoOrigemItem(s);
          return `<div class="sabor">${s.quantidade}x ${s.nome_item} — ${formatPreco(s.subtotal)}</div>${o ? `<div class="origem">${o}</div>` : ''}`;
        }).join('');
        const totalGrupo = linha.header.subtotal + linha.sabores.reduce((s, x) => s + x.subtotal, 0);
        return `<div class="linha bold"><span>${linha.header.quantidade}x ${linha.header.nome_item}</span><span>${formatPreco(totalGrupo)}</span></div>${saboresHtml}`;
      }).join('');

      const html = `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="UTF-8">
            <title>Pedido #${pedido.numero_pedido}</title>
            <style>
              * { margin: 0; padding: 0; box-sizing: border-box; }
              body { font-family: Arial, Helvetica, sans-serif; font-weight: 700; font-size: 13px; color: #000; width: 80mm; padding: 3mm 9mm 3mm 6mm; overflow-wrap: anywhere; }
              @page { size: 80mm auto; margin: 0mm; }
              .center { text-align: center; }
              .bold { font-weight: bold; }
              .titulo { font-size: 16px; font-weight: bold; }
              .divisor { border-top: 1px dashed #000; margin: 2mm 0; }
              /* a impressora térmica corta as bordas do papel de 80 mm, mais a direita que a esquerda (medido em impressão real): margem de 6 mm à esquerda e 9 mm à direita */
              .linha { display: flex; justify-content: space-between; gap: 2mm; margin-top: 1mm; }
              .linha > :last-child, .total > :last-child { white-space: nowrap; flex-shrink: 0; }
              .sabor { padding-left: 3mm; font-size: 14px; font-weight: 700; margin-top: 1.5mm; }
              .sabor::before { content: '■ '; font-size: 10px; }
              .origem { font-size: 10px; font-weight: 400; color: #000; padding-left: 8mm; }
              .origem::before { content: '» '; }
              .info { margin-top: 1mm; }
              .total { display: flex; justify-content: space-between; gap: 2mm; font-size: 14px; font-weight: bold; margin-top: 2mm; }
            </style>
          </head>
          <body>
            <div class="center titulo">${empresaNome || 'Cardápio Digital'}</div>
            <div class="center bold" style="font-size:14px;margin-top:1mm;">PEDIDO #${pedido.numero_pedido}</div>
            <div class="divisor"></div>
            <div class="info bold">${pedido.cliente_nome}</div>
            <div class="info">Tel: ${pedido.cliente_telefone}</div>
            <div class="info">${pedido.tipo_entrega === 'entrega' ? `Entrega: ${pedido.endereco_entrega || ''}` : 'Retirada no local'}</div>
            ${pedido.data_agendamento ? `<div class="info bold">Agendado para: ${formatHora(pedido.data_agendamento)}</div>` : ''}
            <div class="divisor"></div>
            ${itensHtml}
            <div class="divisor"></div>
            ${pedido.observacao ? `<div class="info">Obs: ${pedido.observacao}</div><div class="divisor"></div>` : ''}
            <div class="linha"><span>Subtotal</span><span>${formatPreco(subtotalCupom)}</span></div>
            ${taxaCupom > 0 ? `<div class="linha"><span>Taxa de entrega</span><span>${formatPreco(taxaCupom)}</span></div>` : (pedido.tipo_entrega === 'entrega' ? `<div class="linha"><span>Taxa de entrega</span><span>Gratis</span></div>` : '')}
            ${descontoCupom > 0 ? `<div class="linha"><span>Desconto${pedido.cupom_codigo ? ` (${pedido.cupom_codigo})` : ''}</span><span>-${formatPreco(descontoCupom)}</span></div>` : ''}
            <div class="total"><span>TOTAL</span><span>${formatPreco(pedido.total)}</span></div>
            <div class="divisor"></div>
            <div class="bold">Pagamento</div>
            ${montarPagamentoHtml(pedido)}
            <div class="center info" style="margin-top:2mm;">${formatHora(pedido.created_at)}</div>
          </body>
        </html>
      `;

      printWindow.document.write(html);
      printWindow.document.close();

      const executarPrint = () => {
        printWindow.focus();
        printWindow.print();
        printWindow.close();
      };
      printWindow.onload = () => setTimeout(executarPrint, 400);
      setTimeout(() => { if (!printWindow.closed) executarPrint(); }, 1200);
    } catch (error) {
      console.error('Erro ao imprimir pedido:', error);
      toast({ title: 'Erro ao imprimir', description: error.message, variant: 'destructive' });
    }
  };

  const [whatsappConfig, setWhatsappConfig] = useState(null);
  const [notificacoesAtivas, setNotificacoesAtivas] = useState(false);
  const [mensagensConfig, setMensagensConfig] = useState({});

  useEffect(() => {
    if (!empresaId) return;
    (async () => {
      try {
        const [{ data: wConfig }, { data: empresaData }] = await Promise.all([
          supabase.from('whatsapp_configuracoes').select('base_url, instance_name').eq('empresa_id', empresaId).maybeSingle(),
          supabase.from('empresas').select('cardapio_config').eq('id', empresaId).maybeSingle(),
        ]);
        setWhatsappConfig(wConfig || null);
        setNotificacoesAtivas(!!empresaData?.cardapio_config?.whatsapp_notificacoes_pedido_ativo);
        setMensagensConfig(empresaData?.cardapio_config || {});
      } catch (error) {
        console.error('Erro ao carregar config de WhatsApp:', error);
      }
    })();
  }, [empresaId]);

  const aplicarTokens = (template, pedido) => template
    .replaceAll('{numero}', pedido.numero_pedido)
    .replaceAll('{total}', Number(pedido.total).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));

  const STATUS_MENSAGEM_CLIENTE = {
    CONFIRMADO: (p) => {
      const personalizada = mensagensConfig.whatsapp_msg_confirmado?.trim();
      // Pedido agendado: manda o resumo completo (itens, taxa, endereço e total).
      if (p.data_agendamento) return montarMensagemPedidoAgendado(p, personalizada ? aplicarTokens(personalizada, p) : null);
      return aplicarTokens(personalizada || 'Seu pedido #{numero} foi confirmado! ✅', p);
    },
    EM_PREPARO: (p) => aplicarTokens(mensagensConfig.whatsapp_msg_em_preparo?.trim() || 'Seu pedido #{numero} está sendo preparado agora! 👨‍🍳', p),
    PRONTO: (p) => {
      const padrao = `Seu pedido #{numero} está pronto${p.tipo_entrega === 'entrega' ? ' e vai sair para entrega' : ' para retirada'}! 🎉`;
      return aplicarTokens(mensagensConfig.whatsapp_msg_pronto?.trim() || padrao, p);
    },
    ENTREGUE: (p) => aplicarTokens(mensagensConfig.whatsapp_msg_entregue?.trim() || 'Pedido #{numero} entregue! Obrigado pela preferência 🙏', p),
    CANCELADO: (p) => aplicarTokens(mensagensConfig.whatsapp_msg_cancelado?.trim() || 'Seu pedido #{numero} foi cancelado.', p),
  };

  const STATUS_TOGGLE_CONFIG_KEY = {
    CONFIRMADO: 'whatsapp_notif_confirmado_ativo',
    EM_PREPARO: 'whatsapp_notif_em_preparo_ativo',
    PRONTO: 'whatsapp_notif_pronto_ativo',
    ENTREGUE: 'whatsapp_notif_entregue_ativo',
    CANCELADO: 'whatsapp_notif_cancelado_ativo',
  };

  const notificarClienteWhatsApp = async (pedido, novoStatus) => {
    if (!notificacoesAtivas || !whatsappConfig?.base_url || !whatsappConfig?.instance_name) return;
    const chaveToggle = STATUS_TOGGLE_CONFIG_KEY[novoStatus];
    if (chaveToggle && mensagensConfig[chaveToggle] === false) return;
    const gerarTexto = STATUS_MENSAGEM_CLIENTE[novoStatus];
    if (!gerarTexto) return;
    try {
      // Pedido agendado (ou feito no balcão) confirmado: vai como imagem do pedido (a função cuida de tudo).
      // Sem imagem (ou se falhar), segue com a mensagem de texto de sempre.
      if (novoStatus === 'CONFIRMADO' && (pedido.data_agendamento || pedido.origem === 'balcao')) {
        const { data: resp } = await supabase.functions.invoke('enviar-confirmacao-pedido', {
          body: { pedido_id: pedido.id, tipo: 'confirmado' },
        });
        // 'confirmado na criação': pedido do balcão já foi confirmado ao ser criado, não repete.
        if (resp?.enviado === 'imagem' || resp?.skipped === 'confirmado na criação') return;
      }
      await supabase.functions.invoke('evolution-api', {
        body: {
          action: 'sendText',
          base_url: whatsappConfig.base_url,
          instance_name: whatsappConfig.instance_name,
          numero: pedido.cliente_telefone,
          texto: gerarTexto(pedido),
        },
      });
    } catch (error) {
      console.error('Erro ao notificar cliente por WhatsApp:', error);
    }
  };

  const moverStatus = async (pedido, novoStatus) => {
    if (pedido.forma_pagamento_online && pedido.status_pagamento !== 'pago' && novoStatus !== 'CANCELADO') {
      toast({
        title: 'Pagamento ainda não confirmado',
        description: pedido.status_pagamento === 'falhou'
          ? 'O PIX desse pedido falhou. Cancele ou aguarde o cliente tentar de novo.'
          : 'Aguarde o PIX cair antes de avançar esse pedido (ou cancele).',
        variant: 'destructive',
      });
      return;
    }
    try {
      if (novoStatus === 'EM_PREPARO') {
        const { error } = await supabase.rpc('rpc_confirmar_preparo_pedido_cardapio', { p_pedido_id: pedido.id });
        if (error) throw error;
        toast({ title: `Pedido #${pedido.numero_pedido} em preparo`, description: pedido.estoque_baixado ? undefined : 'Estoque baixado agora.' });
        notificarClienteWhatsApp(pedido, novoStatus);
        loadData();
        return;
      }
      const { error } = await supabase.rpc('rpc_atualizar_status_pedido_cardapio', { p_pedido_id: pedido.id, p_novo_status: novoStatus });
      if (error) throw error;
      let pedidoAtual = { ...pedido, status: novoStatus };
      if (!pedido.estoque_baixado && novoStatus !== 'PENDENTE' && novoStatus !== 'CANCELADO') {
        // Pedido agendado: a baixa de estoque aconteceu agora (local e lote definidos).
        // Recarrega o pedido para a tela e o cupom já mostrarem de onde sai cada item.
        const { data: fresco } = await supabase
          .from('pedidos_cardapio')
          .select('*, pedidos_cardapio_itens(*, locais(nome), lotes(numero_lote, data_validade)), vendas(financeiro_baixado, forma_pagamento, forma_pagamento_detalhes, cpf_cliente, status_fiscal, nfe_url_pdf, nfe_erro_mensagem)')
          .eq('id', pedido.id)
          .maybeSingle();
        if (fresco) pedidoAtual = fresco;
        toast({ title: `Pedido #${pedido.numero_pedido} confirmado`, description: 'Estoque baixado: local e lote definidos.' });
      }
      setPedidos((prev) => prev.map((p) => (p.id === pedido.id ? pedidoAtual : p)));
      notificarClienteWhatsApp(pedidoAtual, novoStatus);
      if (novoStatus === 'CONFIRMADO' && impressaoAutomatica) {
        imprimirPedido(pedidoAtual);
      }
    } catch (error) {
      toast({ title: 'Erro ao atualizar status', description: error.message?.replace(/^.*ERROR:\s*/i, ''), variant: 'destructive' });
    }
  };

  // Mantém moverStatusRef sempre na versão mais recente de moverStatus, pra
  // o auto-avanço disparado de dentro do loadData (que é memoizado e não
  // "vê" closures novas) nunca usar uma versão velha.
  useEffect(() => { moverStatusRef.current = moverStatus; });

  const handleCancelar = async () => {
    if (!cancelTarget) return;
    setCanceling(true);
    try {
      const { error } = await supabase.rpc('rpc_cancelar_pedido_cardapio', { p_pedido_id: cancelTarget.id });
      if (error) throw error;
      toast({ title: 'Pedido cancelado', description: 'O estoque foi devolvido automaticamente.' });
      notificarClienteWhatsApp(cancelTarget, 'CANCELADO');
      const pedidoCancelado = cancelTarget;
      setCancelTarget(null);
      loadData();
      if (podeEstornar(pedidoCancelado)) abrirEstorno(pedidoCancelado);
    } catch (error) {
      toast({ title: 'Erro ao cancelar pedido', description: error.message?.replace(/^.*ERROR:\s*/i, ''), variant: 'destructive' });
    } finally {
      setCanceling(false);
    }
  };

  const arquivarPedido = async (pedido) => {
    setArquivando(pedido.id);
    try {
      const { error } = await supabase.rpc('rpc_arquivar_pedido_cardapio', { p_pedido_id: pedido.id, p_arquivar: true });
      if (error) throw error;
      setPedidos((prev) => prev.filter((p) => p.id !== pedido.id));
    } catch (error) {
      toast({ title: 'Erro ao arquivar pedido', description: error.message?.replace(/^.*ERROR:\s*/i, ''), variant: 'destructive' });
    } finally {
      setArquivando(null);
    }
  };

  const carregarArquivados = useCallback(async () => {
    if (!empresaId) return;
    setCarregandoArquivados(true);
    try {
      const { data, error } = await supabase
        .from('pedidos_cardapio')
        .select('*, pedidos_cardapio_itens(*, locais(nome), lotes(numero_lote, data_validade)), vendas(financeiro_baixado, forma_pagamento, forma_pagamento_detalhes, cpf_cliente, status_fiscal, nfe_url_pdf, nfe_erro_mensagem)')
        .eq('empresa_id', empresaId)
        .eq('arquivado', true)
        .order('created_at', { ascending: false })
        .limit(200);
      if (error) throw error;
      setArquivados(data || []);
    } catch (error) {
      toast({ title: 'Erro ao carregar arquivados', description: error.message, variant: 'destructive' });
    } finally {
      setCarregandoArquivados(false);
    }
  }, [empresaId, toast]);

  const toggleMostrarArquivados = () => {
    const novoValor = !mostrarArquivados;
    setMostrarArquivados(novoValor);
    if (novoValor && arquivados.length === 0) carregarArquivados();
  };

  const desarquivarPedido = async (pedido) => {
    setArquivando(pedido.id);
    try {
      const { error } = await supabase.rpc('rpc_arquivar_pedido_cardapio', { p_pedido_id: pedido.id, p_arquivar: false });
      if (error) throw error;
      setArquivados((prev) => prev.filter((p) => p.id !== pedido.id));
      toast({ title: `Pedido #${pedido.numero_pedido} restaurado pro Kanban` });
      loadData(true);
    } catch (error) {
      toast({ title: 'Erro ao desarquivar pedido', description: error.message?.replace(/^.*ERROR:\s*/i, ''), variant: 'destructive' });
    } finally {
      setArquivando(null);
    }
  };

  const formatPreco = (v) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const formatHora = (d) => new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

  // Tempo de preparo configurado em Cardápio Digital > Configurações (padrão
  // 30min se a loja nunca configurou). Mesmo cardapio_config já carregado
  // acima pras mensagens de WhatsApp.
  const tempoPreparoMinutos = Number(mensagensConfig.tempo_preparo_minutos) > 0 ? Number(mensagensConfig.tempo_preparo_minutos) : 30;

  // Contador regressivo de preparo: só faz sentido enquanto o pedido ainda
  // está sendo preparado (some depois de Pronto/Entregue/Cancelado).
  const STATUS_COM_CONTADOR = ['PENDENTE', 'CONFIRMADO', 'EM_PREPARO'];
  const contadorPreparo = (pedido) => {
    if (!STATUS_COM_CONTADOR.includes(pedido.status)) return null;
    const prazo = new Date(pedido.created_at).getTime() + tempoPreparoMinutos * 60000;
    const restanteMs = prazo - agora;
    const atrasado = restanteMs <= 0;
    const totalSeg = Math.floor(Math.abs(restanteMs) / 1000);
    const mm = String(Math.floor(totalSeg / 60)).padStart(2, '0');
    const ss = String(totalSeg % 60).padStart(2, '0');
    return { atrasado, texto: atrasado ? `Atrasado ${mm}:${ss}` : `Prepare em até ${mm}:${ss}` };
  };

  // Emissão de NFC-e pro pedido do cardápio: busca os itens já vinculados a
  // produto (NCM/CFOP/etc. vêm do cadastro de produto) e monta o payload no
  // mesmo formato usado pelo PDV. Itens "cabeçalho" de combo sem preço
  // próprio (preço fica todo nos sabores) são ignorados pra não entrar uma
  // linha de R$ 0,00 na nota.
  const handleEmitirNFCe = async (pedido) => {
    if (pedido.vendas?.status_fiscal === 'emitido') {
      if (pedido.vendas?.nfe_url_pdf) window.open(pedido.vendas.nfe_url_pdf, '_blank');
      return;
    }
    if (!pedido.venda_id) {
      toast({ title: 'Pedido sem venda vinculada', variant: 'destructive' });
      return;
    }
    setEmitindoNfId(pedido.id);
    try {
      const { data: itensVenda, error: itensError } = await supabase
        .from('pedidos_cardapio_itens')
        .select('*, produtos(nome, ncm, cfop_padrao, barcode, origem_produto)')
        .eq('pedido_id', pedido.id);
      if (itensError) throw itensError;

      const items = (itensVenda || [])
        .filter((item) => !(item.produto_id === null && Number(item.preco_unitario || 0) === 0))
        .map((item) => ({
          produto_id: item.produto_id,
          produto_nome: item.produtos?.nome || item.nome_item,
          nome: item.nome_item,
          ncm: item.produtos?.ncm,
          cfop_padrao: item.produtos?.cfop_padrao,
          barcode: item.produtos?.barcode,
          origem_produto: item.produtos?.origem_produto,
          quantidade: item.quantidade,
          preco: item.preco_unitario,
          tipo_item: 'NORMAL',
        }));

      if (items.length === 0) {
        toast({ title: 'Pedido sem itens pra emitir nota', variant: 'destructive' });
        return;
      }

      const vendaPayload = {
        id: pedido.venda_id,
        cliente_referencia: pedido.cliente_nome,
        items,
        total_final: pedido.total,
        taxa_motoboy: Number(pedido.taxa_entrega || 0),
        desconto: Number(pedido.desconto_aplicado || 0),
        forma_pagamento: pedido.vendas?.forma_pagamento || pedido.forma_pagamento_online || 'dinheiro',
        forma_pagamento_detalhes: pedido.vendas?.forma_pagamento_detalhes || null,
        cpf_cliente: pedido.vendas?.cpf_cliente || null,
      };

      await emitirNFCeHook(vendaPayload, empresaId);
      loadData(true);
    } catch (error) {
      toast({ title: 'Erro ao emitir NFC-e', description: error.message, variant: 'destructive' });
    } finally {
      setEmitindoNfId(null);
    }
  };

  // Agrupa linhas de combo (cabeçalho + sabores) numa única "linha lógica",
  // e mantém itens simples como estavam.
  const agruparItens = (pedido) => {
    const grupos = {};
    const linhas = [];
    pedido.pedidos_cardapio_itens.forEach((item) => {
      if (item.combo_grupo_id) {
        grupos[item.combo_grupo_id] = grupos[item.combo_grupo_id] || { header: null, sabores: [] };
        if (item.produto_id === null) {
          grupos[item.combo_grupo_id].header = item;
        } else {
          grupos[item.combo_grupo_id].sabores.push(item);
        }
      } else {
        linhas.push({ tipo: 'simples', item });
      }
    });
    Object.values(grupos).forEach((g) => {
      if (g.header) linhas.push({ tipo: 'combo', header: g.header, sabores: g.sabores });
    });
    return linhas;
  };

  const pedidosPorStatus = (status) => pedidos.filter((p) => p.status === status);
  const cancelados = pedidos.filter((p) => p.status === 'CANCELADO');

  if (loading) {
    return (
      <DashboardLayout>
        <div className="flex items-center justify-center h-64">
          <Loader2 className="h-8 w-8 animate-spin text-gray-400" />
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <Helmet><title>Pedidos do Cardápio - Reddu</title></Helmet>
      <div className="p-4 md:p-6 space-y-4 h-full flex flex-col">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
              <ShoppingBag className="h-6 w-6" /> Pedidos do Cardápio Digital
            </h1>
            <p className="text-gray-500 text-sm">Arraste o pedido de fase clicando em "Avançar". Entregues/cancelados somem daqui 24h depois, automaticamente.</p>
          </div>
          <div className="flex gap-2 items-center flex-wrap">
            <Button
              variant="outline" size="sm" className="gap-1.5"
              onClick={toggleImpressaoAutomatica}
              title="Quando ligado, o pedido já sai imprimindo sozinho assim que é confirmado (inclusive quando o PIX cai automaticamente)."
            >
              <Printer className="h-3.5 w-3.5" /> Impressão {impressaoAutomatica ? 'automática' : 'manual'}
            </Button>
            <Button
              variant="outline" size="sm"
              onClick={() => setMostrarCancelados((v) => !v)}
            >
              {mostrarCancelados ? 'Ocultar cancelados' : `Ver cancelados (${cancelados.length})`}
            </Button>
            <Button
              variant="outline" size="sm" className="gap-1.5"
              onClick={toggleMostrarArquivados}
            >
              <Archive className="h-3.5 w-3.5" /> {mostrarArquivados ? 'Ocultar arquivados' : 'Ver arquivados'}
            </Button>
          </div>
        </div>

        {/* Kanban: colunas por fase, scroll horizontal no celular */}
        <div className="flex gap-3 overflow-x-auto pb-4 -mx-4 px-4 md:mx-0 md:px-0 snap-x snap-mandatory md:snap-none">
          {COLUNAS.map((col) => {
            const lista = pedidosPorStatus(col.status);
            return (
              <div key={col.status} className="shrink-0 w-[85vw] max-w-[320px] md:w-72 snap-center">
                <div className={`rounded-t-xl border px-3 py-2 flex items-center justify-between ${col.color}`}>
                  <span className="font-semibold text-gray-800 flex items-center gap-2">
                    <span className={`h-2 w-2 rounded-full ${col.dot}`} /> {col.label}
                  </span>
                  <span className="text-sm font-bold text-gray-600">{lista.length}</span>
                </div>
                <div className="border border-t-0 rounded-b-xl bg-white min-h-[120px] p-2 space-y-2">
                  {lista.length === 0 && (
                    <p className="text-xs text-gray-300 text-center py-6">Vazio</p>
                  )}
                  {lista.map((pedido) => {
                    const idx = STATUS_ORDER.indexOf(pedido.status);
                    const proximo = STATUS_ORDER[idx + 1];
                    const aberto = expandido === pedido.id;
                    return (
                      <div
                        key={pedido.id}
                        className={`border rounded-lg p-2.5 bg-gray-50 ${pedidosNovosIds.has(pedido.id) ? 'border-red-400 border-2 animate-pulse' : ''
                          }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-medium text-gray-900 text-sm truncate">
                              <span className="text-gray-400 font-normal">#{pedido.numero_pedido}</span> {pedido.cliente_nome}
                              {pedidosNovosIds.has(pedido.id) && (
                                <span className="ml-1 inline-flex items-center gap-0.5 text-[10px] bg-red-500 text-white rounded-full px-1.5 py-0.5 align-middle">
                                  <BellRing className="h-2.5 w-2.5" /> NOVO
                                </span>
                              )}
                              {pedido.forma_pagamento_online && pedido.status_pagamento === 'pendente' && (
                                <span className="ml-1 inline-flex items-center text-[10px] bg-amber-100 text-amber-700 rounded-full px-1.5 py-0.5 align-middle">
                                  ⏳ Aguardando PIX
                                </span>
                              )}
                              {pedido.cielo_payment_id && pedido.forma_pagamento_online && pedido.status_pagamento === 'pendente' && (
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); verificarPagamentoManual(pedido); }}
                                  disabled={!!verificandoPagamentoId}
                                  className="ml-1 inline-flex items-center gap-0.5 text-[10px] border border-amber-300 text-amber-800 rounded-full px-1.5 py-0.5 align-middle hover:bg-amber-50 disabled:opacity-60"
                                  data-testid="btn-verificar-pagamento"
                                  aria-label="Verificar pagamento na Cielo"
                                >
                                  {verificandoPagamentoId === pedido.id ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : <RefreshCw className="h-2.5 w-2.5" />} Verificar pagamento
                                </button>
                              )}
                              {pedido.forma_pagamento_online && pedido.status_pagamento === 'pendente' && (
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); setConfirmarManualAlvo(pedido); }}
                                  className="ml-1 inline-flex items-center gap-0.5 text-[10px] border border-emerald-300 text-emerald-800 rounded-full px-1.5 py-0.5 align-middle hover:bg-emerald-50"
                                  data-testid="btn-confirmar-pagamento-manual"
                                >
                                  Confirmar pagamento manualmente
                                </button>
                              )}
                              {pedido.cielo_payment_id && pedido.status_pagamento === 'pendente' && diagCielo[pedido.id] && (
                                <span className="block text-[10px] text-gray-500 font-normal mt-0.5" data-testid="diag-cielo">{diagCielo[pedido.id]}</span>
                              )}
                              {pedido.forma_pagamento_online && pedido.status_pagamento === 'pago' && (
                                <span className="ml-1 inline-flex items-center text-[10px] bg-green-100 text-green-700 rounded-full px-1.5 py-0.5 align-middle">
                                  ✓ Pago
                                </span>
                              )}
                              {pedido.status_pagamento === 'pago' && Number(pedido.estornado_valor) > 0 && (
                                <span className="ml-1 inline-flex items-center text-[10px] bg-orange-100 text-orange-700 rounded-full px-1.5 py-0.5 align-middle" data-testid="badge-estorno-parcial">
                                  ↩ Estornado R$ {Number(pedido.estornado_valor).toFixed(2).replace('.', ',')}
                                </span>
                              )}
                              {pedido.status_pagamento === 'estornado' && (
                                <span className="ml-1 inline-flex items-center text-[10px] bg-orange-100 text-orange-700 rounded-full px-1.5 py-0.5 align-middle" data-testid="badge-estornado">
                                  ↩ Estornado{pedido.estornado_em ? ` em ${new Date(pedido.estornado_em).toLocaleDateString('pt-BR')}` : ''}
                                </span>
                              )}
                              {podeEstornar(pedido) && (
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); abrirEstorno(pedido); }}
                                  className="ml-1 inline-flex items-center gap-0.5 text-[10px] border border-orange-300 text-orange-800 rounded-full px-1.5 py-0.5 align-middle hover:bg-orange-50"
                                  data-testid="btn-estornar-pix"
                                >
                                  Estornar Pix
                                </button>
                              )}
                              {pedido.forma_pagamento_online && pedido.status_pagamento === 'falhou' && (
                                <span className="ml-1 inline-flex items-center text-[10px] bg-red-100 text-red-700 rounded-full px-1.5 py-0.5 align-middle">
                                  ✕ Pagamento falhou
                                </span>
                              )}
                              {pedido.vendas?.financeiro_baixado === false && !pedido.forma_pagamento_online && (
                                <span className="ml-1 inline-flex items-center text-[10px] bg-amber-100 text-amber-700 rounded-full px-1.5 py-0.5 align-middle">
                                  💳 Pagamento pendente
                                </span>
                              )}
                              {pedido.pagamento_entrega_tipo && !pedido.forma_pagamento_online && (
                                <span className="ml-1 inline-flex items-center text-[10px] bg-sky-100 text-sky-700 rounded-full px-1.5 py-0.5 align-middle">
                                  {pedido.pagamento_entrega_tipo === 'cartao' ? '💳 Cartão na entrega' : pedido.pagamento_entrega_tipo === 'pix' ? '📱 Pix na entrega' : `💵 Dinheiro${Number(pedido.troco_para) > 0 ? ` (troco p/ ${Number(pedido.troco_para).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })})` : ''}`}
                                </span>
                              )}
                            </p>
                            <p className="text-xs text-gray-500 flex items-center gap-1">
                              <Clock className="h-3 w-3" /> {formatHora(pedido.created_at)}
                            </p>
                            {contadorPreparo(pedido) && (
                              <p className={`text-xs font-semibold flex items-center gap-1 mt-0.5 ${contadorPreparo(pedido).atrasado ? 'text-red-600' : 'text-gray-600'}`}>
                                <Timer className="h-3 w-3" /> {contadorPreparo(pedido).texto}
                              </p>
                            )}
                            {pedido.data_agendamento && (
                              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5 mt-1 inline-flex items-center gap-1 font-medium">
                                <CalendarClock className="h-3 w-3" /> {formatHora(pedido.data_agendamento)}
                              </p>
                            )}
                          </div>
                          <span className="text-sm font-bold text-gray-900 shrink-0">{formatPreco(pedido.total)}</span>
                        </div>

                        <button
                          className="text-xs text-blue-600 flex items-center gap-1 mt-1.5"
                          onClick={() => setExpandido(aberto ? null : pedido.id)}
                        >
                          <Eye className="h-3 w-3" /> {aberto ? 'Ocultar detalhes' : `${agruparItens(pedido).length} ${agruparItens(pedido).length === 1 ? 'item' : 'itens'}`}
                        </button>

                        {aberto && (
                          <div className="mt-2 space-y-1.5 border-t pt-2">
                            {agruparItens(pedido).map((linha) => (
                              linha.tipo === 'simples' ? (
                                <div key={linha.item.id} className="text-xs text-gray-600">
                                  <div className="flex justify-between">
                                    <span>{linha.item.quantidade}x {linha.item.nome_item}</span>
                                    <span>{formatPreco(linha.item.subtotal)}</span>
                                  </div>
                                  {textoOrigemItem(linha.item) && (
                                    <p data-testid="origem-item" className="text-[11px] text-blue-600 pl-2">📍 {textoOrigemItem(linha.item)}</p>
                                  )}
                                </div>
                              ) : (
                                <div key={linha.header.id} className="text-xs text-gray-600">
                                  <div className="flex justify-between font-medium">
                                    <span>{linha.header.quantidade}x {linha.header.nome_item}</span>
                                    <span>{formatPreco(linha.header.subtotal + linha.sabores.reduce((s, x) => s + x.subtotal, 0))}</span>
                                  </div>
                                  <div className="pl-2 text-gray-400 space-y-0.5 mt-0.5">
                                    {linha.sabores.map((s) => (
                                      <div key={s.id}>
                                        <p>{s.quantidade}x {s.nome_item}{s.subtotal > 0 ? ` — ${formatPreco(s.subtotal)}` : ''}</p>
                                        {textoOrigemItem(s) && <p data-testid="origem-item" className="text-[11px] text-blue-600">📍 {textoOrigemItem(s)}</p>}
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )
                            ))}
                            <p className="text-xs text-gray-500 flex items-center gap-1 pt-1">
                              <Phone className="h-3 w-3" /> {pedido.cliente_telefone}
                            </p>
                            <p className="text-xs text-gray-500 flex items-center gap-1">
                              {pedido.tipo_entrega === 'entrega' ? <MapPin className="h-3 w-3" /> : <Store className="h-3 w-3" />}
                              {pedido.tipo_entrega === 'entrega' ? pedido.endereco_entrega : 'Retirada no local'}
                            </p>
                            {pedido.observacao && (
                              <p className="text-xs text-gray-500 italic">"{pedido.observacao}"</p>
                            )}
                          </div>
                        )}

                        {pedido.vendas?.financeiro_baixado === false && !pedido.forma_pagamento_online && (
                          <Button
                            size="sm" variant="outline"
                            className="h-7 text-xs w-full mt-2 gap-1 text-amber-700 border-amber-200 bg-amber-50 hover:bg-amber-100"
                            onClick={() => setPagamentoTarget(pedido)}
                          >
                            <Wallet className="h-3 w-3" /> Registrar pagamento
                          </Button>
                        )}

                        <div className="flex gap-1.5 mt-2">
                          {proximo && (
                            <Button size="sm" className="h-7 text-xs flex-1 px-2" onClick={() => moverStatus(pedido, proximo)}>
                              Avançar <ChevronRight className="h-3 w-3 ml-0.5" />
                            </Button>
                          )}
                          <Button
                            size="sm" variant="outline" className="h-7 text-xs px-2"
                            onClick={() => imprimirPedido(pedido)}
                          >
                            <Printer className="h-3 w-3" />
                          </Button>
                          <Button
                            size="sm" variant="outline"
                            className={`h-7 text-xs px-2 gap-1 ${pedido.vendas?.status_fiscal === 'emitido' ? 'text-emerald-700 border-emerald-200 bg-emerald-50' :
                                pedido.vendas?.status_fiscal === 'erro' ? 'text-red-600 border-red-200' : ''
                              }`}
                            onClick={() => handleEmitirNFCe(pedido)}
                            disabled={emitindoNfId === pedido.id}
                            title={pedido.vendas?.status_fiscal === 'erro' ? (pedido.vendas?.nfe_erro_mensagem || 'Erro ao emitir — clique pra tentar de novo') : pedido.vendas?.status_fiscal === 'emitido' ? 'Ver NFC-e' : 'Emitir NFC-e'}
                          >
                            {emitindoNfId === pedido.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Receipt className="h-3 w-3" />}
                            {pedido.vendas?.status_fiscal === 'emitido' ? 'NF ✓' : pedido.vendas?.status_fiscal === 'erro' ? 'NF ⚠' : 'NF'}
                          </Button>
                          {col.status === 'ENTREGUE' && (
                            <Button
                              size="sm" variant="outline" className="h-7 text-xs px-2 text-gray-500"
                              onClick={() => arquivarPedido(pedido)}
                              disabled={arquivando === pedido.id}
                              title="Arquivar agora"
                            >
                              {arquivando === pedido.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Archive className="h-3 w-3" />}
                            </Button>
                          )}
                          <Button
                            size="sm" variant="outline" className="h-7 text-xs px-2 text-red-600 border-red-200"
                            onClick={() => setCancelTarget(pedido)}
                          >
                            <XCircle className="h-3 w-3" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        {mostrarCancelados && (
          <div>
            <h2 className="text-sm font-semibold text-gray-500 mb-2 flex items-center gap-1">
              <RotateCcw className="h-3.5 w-3.5" /> Cancelados
            </h2>
            {cancelados.length === 0 ? (
              <p className="text-sm text-gray-400">Nenhum pedido cancelado.</p>
            ) : (
              <div className="space-y-2">
                {cancelados.map((pedido) => (
                  <div key={pedido.id} className="border rounded-lg p-2.5 bg-gray-50 flex items-center justify-between">
                    <div>
                      <p className="font-medium text-gray-700 text-sm">#{pedido.numero_pedido} {pedido.cliente_nome}</p>
                      <p className="text-xs text-gray-400">{formatHora(pedido.created_at)}</p>
                    </div>
                    <span className="text-sm text-gray-500">{formatPreco(pedido.total)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {mostrarArquivados && (
          <div>
            <h2 className="text-sm font-semibold text-gray-500 mb-2 flex items-center gap-1">
              <Archive className="h-3.5 w-3.5" /> Arquivados (entregues/cancelados há mais de 24h)
            </h2>
            {carregandoArquivados ? (
              <div className="flex items-center justify-center py-6">
                <Loader2 className="h-5 w-5 animate-spin text-gray-400" />
              </div>
            ) : arquivados.length === 0 ? (
              <p className="text-sm text-gray-400">Nenhum pedido arquivado ainda.</p>
            ) : (
              <div className="space-y-2">
                {arquivados.map((pedido) => (
                  <div key={pedido.id} className="border rounded-lg p-2.5 bg-gray-50 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium text-gray-700 text-sm truncate">
                        #{pedido.numero_pedido} {pedido.cliente_nome}
                        <span className="ml-1.5 text-[10px] bg-gray-200 text-gray-600 rounded-full px-1.5 py-0.5 align-middle">
                          {STATUS_LABEL[pedido.status] || pedido.status}
                        </span>
                      </p>
                      <p className="text-xs text-gray-400">{formatHora(pedido.created_at)}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-sm text-gray-500">{formatPreco(pedido.total)}</span>
                      <Button
                        size="sm" variant="outline" className="h-7 text-xs px-2 gap-1"
                        onClick={() => desarquivarPedido(pedido)}
                        disabled={arquivando === pedido.id}
                        title="Desarquivar"
                      >
                        {arquivando === pedido.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <ArchiveRestore className="h-3 w-3" />}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <AlertDialog open={!!cancelTarget} onOpenChange={(open) => !open && setCancelTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancelar pedido #{cancelTarget?.numero_pedido} de {cancelTarget?.cliente_nome}?</AlertDialogTitle>
            <AlertDialogDescription>
              O estoque de cada item desse pedido será devolvido automaticamente. Essa ação não pode ser desfeita.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction onClick={handleCancelar} disabled={canceling} className="bg-red-600 hover:bg-red-700">
              {canceling ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Cancelar pedido'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!estornoAlvo} onOpenChange={(open) => { if (!open && !estornando) setEstornoAlvo(null); }}>
        <AlertDialogContent data-testid="dialog-estorno">
          <AlertDialogHeader>
            <AlertDialogTitle>Estornar o Pix do pedido #{estornoAlvo?.numero_pedido}?</AlertDialogTitle>
            <AlertDialogDescription>
              O dinheiro volta para o cliente pelo Pix, pela Cielo. Isso é real e não pode ser desfeito.
              Você pode devolver o valor todo ou só uma parte.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1">
            <label className="text-sm font-medium" htmlFor="estorno-valor">Valor a estornar (R$)</label>
            <input
              id="estorno-valor"
              data-testid="input-estorno-valor"
              inputMode="decimal"
              value={estornoValor}
              onChange={(e) => setEstornoValor(e.target.value)}
              className="w-full border rounded-md px-3 py-2 text-sm"
            />
            {estornoAlvo && (
              <p className="text-xs text-gray-500">Máximo: R$ {restanteEstorno(estornoAlvo).toFixed(2).replace('.', ',')}</p>
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={estornando}>Agora não</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); confirmarEstorno(); }}
              disabled={estornando}
              className="bg-orange-600 hover:bg-orange-700"
              data-testid="btn-confirmar-estorno"
            >
              {estornando ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Estornar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!confirmarManualAlvo} onOpenChange={(open) => { if (!open && !confirmandoManual) setConfirmarManualAlvo(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirmar o pagamento do pedido #{confirmarManualAlvo?.numero_pedido}?</AlertDialogTitle>
            <AlertDialogDescription>
              Use só se você já viu o Pix recebido (no painel da Cielo ou no extrato). O pedido fica como pago, registrado como "confirmado pela loja", e segue para Confirmado.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={confirmandoManual}>Voltar</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); confirmarPagamentoManual(); }} disabled={confirmandoManual} className="bg-emerald-600 hover:bg-emerald-700" data-testid="confirmar-manual-ok">
              {confirmandoManual ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Confirmar pagamento'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <RegistrarPagamentoModal
        isOpen={!!pagamentoTarget}
        onClose={() => setPagamentoTarget(null)}
        pedido={pagamentoTarget}
        onSuccess={() => loadData(true)}
      />
    </DashboardLayout>
  );
}