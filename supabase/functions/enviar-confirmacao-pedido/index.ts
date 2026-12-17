// Confirmação de "pedido recebido" via WhatsApp, disparada pela tela pública
// do cardápio (sem login - por isso NÃO pode usar a function evolution-api,
// que exige sessão de funcionário). Protegida contra abuso: só manda
// mensagem se o pedido existir de verdade no banco, e só uma vez por pedido
// (trava por pedido_id, não aceita telefone/texto arbitrário do chamador).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}


const FUSO = 'America/Sao_Paulo';
const brl = (v: unknown) => Number(v ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

// "17/12/2026 às 13:00hrs"
function dataAgendamentoExtenso(iso: string) {
  const d = new Date(iso);
  const data = d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: FUSO });
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: FUSO });
  return `${data} às ${hora}hrs`;
}

// O endereço do cardápio vem do Google com o número (e o complemento) no fim, por exemplo
// "Rua X - Bairro, Cidade - SP, Brasil, 820 - Apto 61". Na mensagem o número fica logo depois da rua:
// "Rua X, 820 - Bairro, Cidade - SP, Brasil - Apto 61". Só muda o texto enviado; o endereço salvo não é alterado.
function ajustarEndereco(endereco: unknown) {
  const e = String(endereco ?? '').trim();
  const m = e.match(/^(.*),\s*(\d{1,5}[A-Za-z]?|s\/?n)(?:\s+-\s+(.+))?$/i);
  if (!m) return e;
  const [, bruto, numero, complemento] = m;
  const esc = numero.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const principal = bruto.replace(new RegExp(`,\\s*${esc}$`, 'i'), ''); // número repetido no fim
  let corpo: string;
  if (new RegExp(`^[^,]+,\\s*${esc}(?!\\d)`, 'i').test(principal)) {
    corpo = principal; // a rua já traz o número
  } else {
    const i = principal.search(/\s?-\s|,/);
    corpo = i > 0 ? `${principal.slice(0, i)}, ${numero}${principal.slice(i)}` : `${principal}, ${numero}`;
  }
  return complemento ? `${corpo} - ${complemento}` : corpo;
}

// Mesmo resumo usado na tela de pedidos ao confirmar (apps/web/src/utils/mensagemPedidoWhatsApp.js).
function blocoItens(itens: any[]) {
  const nome = (i: any) => String(i.nome_item ?? '').toUpperCase();
  const grupos: Record<string, { header: any; sabores: any[] }> = {};
  const linhas: string[] = [];
  for (const item of itens) {
    if (item.combo_grupo_id) {
      const g = (grupos[item.combo_grupo_id] ??= { header: null, sabores: [] });
      if (item.produto_id === null) g.header = item; else g.sabores.push(item);
    } else {
      linhas.push(`➡ *${item.quantidade}x ${nome(item)} = ${brl(item.subtotal)}*`);
    }
  }
  for (const g of Object.values(grupos)) {
    if (!g.header) continue;
    const total = Number(g.header.subtotal ?? 0) + g.sabores.reduce((a, x) => a + Number(x.subtotal ?? 0), 0);
    const sabores = g.sabores.map((x) => `${x.quantidade} - ${nome(x)}`).join('\n');
    linhas.push(`➡ *${g.header.quantidade}x ${nome(g.header)} = ${brl(total)}*${sabores ? `\n${sabores}` : ''}`);
  }
  return linhas.join('\n\n');
}

function detalhesPedido(pedido: any, itens: any[]) {
  const entrega = pedido.tipo_entrega === 'entrega';
  const taxa = Number(pedido.taxa_entrega ?? 0);
  const desconto = Number(pedido.desconto_aplicado ?? 0);
  const endereco = ajustarEndereco(pedido.endereco_entrega);
  const partes: string[] = [
    `*${entrega ? 'Entrega' : 'Retirada'}: ${dataAgendamentoExtenso(pedido.data_agendamento)}*`,
    `*Itens:*\n${blocoItens(itens)}`,
  ];
  partes.push(entrega
    ? [`🛵 *Delivery* ${taxa > 0 ? `(taxa de: *${brl(taxa)}*)` : '(taxa grátis)'}`, endereco ? `🏠 ${endereco}` : null].filter(Boolean).join('\n')
    : '🏪 *Retirada na loja*');
  if (desconto > 0) partes.push(`*Desconto: -${brl(desconto)}*`);
  const pagoOnline = pedido.forma_pagamento_online && pedido.status_pagamento === 'pago';
  const pagar: string[] = [pagoOnline ? `✅ *Pago online = ${brl(pedido.total)}*` : `*Valor a Pagar = ${brl(pedido.total)}*`];
  if (!pagoOnline && pedido.pagamento_entrega_tipo === 'dinheiro' && Number(pedido.troco_para) > 0) pagar.push(`💵 Troco para ${brl(pedido.troco_para)}`);
  partes.push(pagar.join('\n'));
  return partes.join('\n\n');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const { pedido_id } = await req.json();
    if (!pedido_id) {
      return jsonResponse({ ok: true, skipped: 'sem pedido_id' });
    }

    const serviceClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    const { data: pedido } = await serviceClient
      .from('pedidos_cardapio')
      .select('id, empresa_id, numero_pedido, cliente_nome, cliente_telefone, total, tipo_entrega, data_agendamento, confirmacao_whatsapp_enviada, endereco_entrega, taxa_entrega, desconto_aplicado, forma_pagamento_online, status_pagamento, pagamento_entrega_tipo, troco_para')
      .eq('id', pedido_id)
      .maybeSingle();

    if (!pedido) {
      return jsonResponse({ ok: true, skipped: 'pedido não encontrado' });
    }
    if (pedido.confirmacao_whatsapp_enviada) {
      return jsonResponse({ ok: true, skipped: 'já notificado antes' });
    }

    const { data: empresa } = await serviceClient
      .from('empresas')
      .select('nome, cardapio_config')
      .eq('id', pedido.empresa_id)
      .maybeSingle();

    if (!empresa?.cardapio_config?.whatsapp_notificacoes_pedido_ativo) {
      return jsonResponse({ ok: true, skipped: 'notificação desativada pra essa loja' });
    }

    const { data: config } = await serviceClient
      .from('whatsapp_configuracoes')
      .select('base_url, instance_name')
      .eq('empresa_id', pedido.empresa_id)
      .maybeSingle();

    const evolutionApiKey = Deno.env.get('EVOLUTION_API_KEY');
    if (!config?.base_url || !config?.instance_name || !evolutionApiKey) {
      return jsonResponse({ ok: true, skipped: 'whatsapp não configurado' });
    }

    const totalFormatado = Number(pedido.total).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const templateRecebido = empresa.cardapio_config?.whatsapp_msg_recebido?.trim()
      || 'Recebemos seu pedido #{numero}! 🎉\nTotal: {total}\n\nJá estamos analisando, aguarde a confirmação.';
    let texto = templateRecebido
      .replaceAll('{numero}', pedido.numero_pedido)
      .replaceAll('{total}', totalFormatado);
    if (pedido.data_agendamento) {
      // Pedido agendado: manda o resumo completo (itens, taxa, endereço e total).
      const { data: itens } = await serviceClient
        .from('pedidos_cardapio_itens')
        .select('combo_grupo_id, produto_id, nome_item, quantidade, subtotal')
        .eq('pedido_id', pedido.id)
        .order('created_at', { ascending: true });
      if (itens?.length) {
        // Formato combinado com o cliente: abertura fixa em negrito + resumo completo.
        texto = `*Obaa! Recebemos o seu pedido #${pedido.numero_pedido}!*\n\n${detalhesPedido(pedido, itens)}`;
      } else {
        const dataFormatada = new Date(pedido.data_agendamento).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
        texto += `\nAgendado para: ${dataFormatada}`;
      }
    }

    // O cardápio guarda só DDD + número (10 ou 11 dígitos): completa o DDI 55,
    // senão a Evolution responde "exists: false" e a mensagem nunca sai.
    let numeroLimpo = String(pedido.cliente_telefone).replace(/\D/g, '');
    if (numeroLimpo.length === 11 && numeroLimpo.startsWith('0')) numeroLimpo = numeroLimpo.slice(1);
    if (numeroLimpo.length === 10 || numeroLimpo.length === 11) numeroLimpo = '55' + numeroLimpo;
    const cleanBaseUrl = String(config.base_url).replace(/\/+$/, '');

    const evoResp = await fetch(`${cleanBaseUrl}/message/sendText/${encodeURIComponent(config.instance_name)}`, {
      method: 'POST',
      headers: { apikey: evolutionApiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ number: numeroLimpo, text: texto }),
    });
    const evoData = await evoResp.json().catch(() => ({}));

    if (!evoResp.ok) {
      console.error('[enviar-confirmacao-pedido] falha ao enviar:', evoData);
      return jsonResponse({ ok: false, error: 'falha ao enviar mensagem' });
    }

    await serviceClient.from('pedidos_cardapio').update({ confirmacao_whatsapp_enviada: true }).eq('id', pedido.id);

    // Registra no histórico do WhatsApp normal, pra equipe ver junto com o resto
    const jid = `${numeroLimpo}@s.whatsapp.net`;
    const { data: conversa } = await serviceClient
      .from('whatsapp_conversas')
      .upsert(
        { empresa_id: pedido.empresa_id, telefone_jid: jid, ultima_mensagem_preview: texto.slice(0, 120), ultima_mensagem_at: new Date().toISOString() },
        { onConflict: 'empresa_id,telefone_jid' }
      )
      .select('id')
      .single();

    if (conversa?.id) {
      await serviceClient.from('whatsapp_mensagens').insert({
        empresa_id: pedido.empresa_id,
        conversa_id: conversa.id,
        evolution_message_id: evoData?.key?.id ?? null,
        from_me: true,
        origem: 'sistema',
        tipo: 'text',
        conteudo: texto,
        status: 'enviado',
        timestamp_mensagem: new Date().toISOString(),
      });
    }

    return jsonResponse({ ok: true });
  } catch (error) {
    console.error('[enviar-confirmacao-pedido] erro:', error);
    return jsonResponse({ ok: false, error: error.message || 'Erro inesperado.' }, 500);
  }
});
