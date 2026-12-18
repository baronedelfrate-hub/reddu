// Imagem do pedido (agendados): a mensagem sai como um cartão com a identidade da loja
// (logo, itens, entrega e total) e uma legenda curta. Se a imagem falhar, cai no texto.
//   - recebido: disparado pela tela pública do cardápio (uma vez por pedido).
//   - confirmado: chamado pela equipe logada (tipo: 'confirmado'), só para pedidos da própria empresa.
//
// Confirmação de "pedido recebido" via WhatsApp, disparada pela tela pública
// do cardápio (sem login - por isso NÃO pode usar a function evolution-api,
// que exige sessão de funcionário). Protegida contra abuso: só manda
// mensagem se o pedido existir de verdade no banco, e só uma vez por pedido
// (trava por pedido_id, não aceita telefone/texto arbitrário do chamador).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import { gerarImagemPedido } from './imagem.ts';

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
function dataAgendamentoExtenso(iso: string | null) {
  if (!iso) return 'hoje';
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

// Baixa o logo da loja e entrega como data URI para entrar na imagem (null se não houver ou falhar).
async function logoComoDataUri(url: unknown): Promise<string | null> {
  if (typeof url !== 'string' || !url.startsWith('https://')) return null;
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const tipo = (r.headers.get('content-type') ?? '').split(';')[0];
    if (!['image/jpeg', 'image/png'].includes(tipo)) return null;
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (bytes.length > 1_500_000) return null;
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${tipo};base64,${btoa(bin)}`;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  // Desfaz a reserva de envio se algo falhar (definida só depois de reservar; por requisição).
  let liberar: (() => Promise<void>) | null = null;
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const { pedido_id, tipo } = await req.json();
    if (!pedido_id) {
      return jsonResponse({ ok: true, skipped: 'sem pedido_id' });
    }
    const confirmado = tipo === 'confirmado';

    const serviceClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    const { data: pedido } = await serviceClient
      .from('pedidos_cardapio')
      .select('id, empresa_id, origem, numero_pedido, cliente_nome, cliente_telefone, total, tipo_entrega, data_agendamento, confirmacao_whatsapp_enviada, endereco_entrega, taxa_entrega, desconto_aplicado, forma_pagamento_online, status_pagamento, pagamento_entrega_tipo, troco_para')
      .eq('id', pedido_id)
      .maybeSingle();

    if (!pedido) {
      return jsonResponse({ ok: true, skipped: 'pedido não encontrado' });
    }
    if (confirmado) {
      // Só a equipe da própria empresa pode pedir o envio da confirmação.
      const authHeader = req.headers.get('Authorization') ?? '';
      const userClient = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
        global: { headers: { Authorization: authHeader } },
      });
      const { data: userData } = await userClient.auth.getUser();
      if (!userData?.user) return jsonResponse({ ok: false, error: 'Não autenticado.' }, 401);
      const { data: usuarioRow } = await userClient.from('usuarios').select('empresa_id').eq('id', userData.user.id).maybeSingle();
      if (!usuarioRow?.empresa_id || usuarioRow.empresa_id !== pedido.empresa_id) {
        return jsonResponse({ ok: false, error: 'Pedido de outra empresa.' }, 403);
      }
      // Pedido feito pela equipe no balcão já saiu como "confirmado" na criação: não repete.
      if (pedido.origem === 'balcao' && pedido.confirmacao_whatsapp_enviada) {
        return jsonResponse({ ok: true, skipped: 'confirmado na criação' });
      }
    } else if (pedido.confirmacao_whatsapp_enviada) {
      return jsonResponse({ ok: true, skipped: 'já notificado antes' });
    }
    // Pedido feito pela equipe (balcão/PDV), agendado ou não, já nasce aceito pela loja: a mensagem da
    // criação vai direto como "confirmado" (sem "aguarde a confirmação"). Pedido do cliente
    // (cardápio/IA) segue em duas etapas: recebido e, depois, confirmado.
    const confirmadoNaCriacao = !confirmado && pedido.origem === 'balcao';
    const modoConfirmado = confirmado || confirmadoNaCriacao;

    const { data: empresa } = await serviceClient
      .from('empresas')
      .select('nome, logo_url, cardapio_config')
      .eq('id', pedido.empresa_id)
      .maybeSingle();

    if (!confirmado && !empresa?.cardapio_config?.whatsapp_notificacoes_pedido_ativo) {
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

    const totalFormatado = brl(pedido.total);
    const cfg = empresa?.cardapio_config ?? {};
    const aplicar = (t: string) => t.replaceAll('{numero}', pedido.numero_pedido).replaceAll('{total}', totalFormatado);

    // O cardápio guarda só DDD + número (10 ou 11 dígitos): completa o DDI 55,
    // senão a Evolution responde "exists: false" e a mensagem nunca sai.
    let numeroLimpo = String(pedido.cliente_telefone).replace(/\D/g, '');
    if (numeroLimpo.length === 11 && numeroLimpo.startsWith('0')) numeroLimpo = numeroLimpo.slice(1);
    if (numeroLimpo.length === 10 || numeroLimpo.length === 11) numeroLimpo = '55' + numeroLimpo;
    const cleanBaseUrl = String(config.base_url).replace(/\/+$/, '');

    // Pedido agendado ou do balcão, ou qualquer pedido na confirmação (inclui o do app): itens para o resumo
    // (imagem ou texto). O "recebido" do pedido do app comum segue só em texto, como sempre.
    let itens: any[] | null = null;
    if (pedido.data_agendamento || pedido.origem === 'balcao' || confirmado) {
      const r = await serviceClient
        .from('pedidos_cardapio_itens')
        .select('combo_grupo_id, produto_id, nome_item, quantidade, subtotal')
        .eq('pedido_id', pedido.id)
        .order('created_at', { ascending: true });
      itens = r.data;
    }

    // Imagem do pedido: desenha, guarda no bucket da empresa (aparece no histórico) e devolve a URL.
    let mediaUrl: string | null = null;
    if (itens?.length) {
      try {
        const png = await gerarImagemPedido({
          tipo: modoConfirmado ? 'confirmado' : 'recebido',
          empresaNome: empresa?.nome ?? '',
          logoDataUri: await logoComoDataUri(empresa?.logo_url),
          pedido,
          itens,
        });
        const caminho = `${pedido.empresa_id}/pedidos/pedido-${pedido.numero_pedido}-${modoConfirmado ? 'confirmado' : 'recebido'}-${Date.now()}.png`;
        const { error: upErro } = await serviceClient.storage.from('whatsapp-media').upload(caminho, png, { contentType: 'image/png' });
        if (upErro) throw upErro;
        mediaUrl = serviceClient.storage.from('whatsapp-media').getPublicUrl(caminho).data.publicUrl;
      } catch (e) {
        console.error('[enviar-confirmacao-pedido] imagem indisponível, usando texto:', e);
      }
    }

    // Confirmação: sem imagem, quem chamou (tela de pedidos) segue com a mensagem de texto de sempre.
    if (confirmado && !mediaUrl) {
      return jsonResponse({ ok: true, skipped: 'sem imagem' });
    }

    // Legenda curta da imagem (usa o texto da loja quando cadastrado) ou, sem imagem, a mensagem de texto.
    const legenda = modoConfirmado
      ? aplicar(cfg.whatsapp_msg_confirmado?.trim() || 'TUDO CERTO! O seu pedido #{numero} foi confirmado. Obrigado pela preferência!')
      : aplicar(cfg.whatsapp_msg_recebido?.trim() || 'Obaa! Recebemos o seu pedido #{numero}! Em breve enviamos a confirmação por aqui.');

    let texto = legenda;
    if (!mediaUrl) {
      texto = aplicar(cfg.whatsapp_msg_recebido?.trim()
        || 'Recebemos seu pedido #{numero}! 🎉\nTotal: {total}\n\nJá estamos analisando, aguarde a confirmação.');
      if (itens?.length) {
        // Formato combinado com o cliente: abertura fixa em negrito + resumo completo.
        const abertura = confirmadoNaCriacao ? `*Pedido #${pedido.numero_pedido} confirmado!* ✅` : `*Obaa! Recebemos o seu pedido #${pedido.numero_pedido}!*`;
        texto = `${abertura}\n\n${detalhesPedido(pedido, itens)}`;
      } else if (pedido.data_agendamento) {
        const dataFormatada = new Date(pedido.data_agendamento).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
        texto += `\nAgendado para: ${dataFormatada}`;
      }
    }

    // Reserva o envio antes de mandar: duas chamadas quase simultâneas (cardápio público dispara em mais
    // de um ponto) não mandam a mensagem duas vezes. Se o envio falhar, a reserva é desfeita.
    if (!confirmado) {
      const { data: reserva } = await serviceClient
        .from('pedidos_cardapio')
        .update({ confirmacao_whatsapp_enviada: true })
        .eq('id', pedido.id)
        .eq('confirmacao_whatsapp_enviada', false)
        .select('id');
      if (!reserva?.length) return jsonResponse({ ok: true, skipped: 'já notificado antes' });
      liberar = async () => {
        await serviceClient.from('pedidos_cardapio').update({ confirmacao_whatsapp_enviada: false }).eq('id', pedido.id);
      };
    }

    const enviar = (rota: string, corpo: Record<string, unknown>) =>
      fetch(`${cleanBaseUrl}/message/${rota}/${encodeURIComponent(config.instance_name)}`, {
        method: 'POST',
        headers: { apikey: evolutionApiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ number: numeroLimpo, ...corpo }),
      });

    let enviouImagem = false;
    let evoResp: Response | null = null;
    if (mediaUrl) {
      evoResp = await enviar('sendMedia', {
        mediatype: 'image', mimetype: 'image/png', media: mediaUrl, fileName: `pedido-${pedido.numero_pedido}.png`, caption: legenda,
      });
      enviouImagem = evoResp.ok;
      if (!evoResp.ok) console.error('[enviar-confirmacao-pedido] falha ao enviar imagem:', await evoResp.clone().json().catch(() => ({})));
    }
    if (!enviouImagem) {
      // Recebido cai no texto. Confirmação deixa o texto para a tela de pedidos.
      if (confirmado) return jsonResponse({ ok: true, skipped: 'falha ao enviar imagem' });
      texto = mediaUrl ? aplicar(cfg.whatsapp_msg_recebido?.trim() || 'Recebemos seu pedido #{numero}!') + (itens?.length ? `\n\n${detalhesPedido(pedido, itens)}` : '') : texto;
      evoResp = await enviar('sendText', { text: texto });
    }
    const evoData = await evoResp!.json().catch(() => ({}));

    if (!evoResp!.ok) {
      console.error('[enviar-confirmacao-pedido] falha ao enviar:', evoData);
      if (liberar) await liberar();
      return jsonResponse({ ok: false, error: 'falha ao enviar mensagem' });
    }

    // Registra no histórico do WhatsApp normal, pra equipe ver junto com o resto
    const conteudo = enviouImagem ? legenda : texto;
    const jid = `${numeroLimpo}@s.whatsapp.net`;
    const { data: conversa } = await serviceClient
      .from('whatsapp_conversas')
      .upsert(
        { empresa_id: pedido.empresa_id, telefone_jid: jid, ultima_mensagem_preview: conteudo.slice(0, 120), ultima_mensagem_at: new Date().toISOString() },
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
        tipo: enviouImagem ? 'image' : 'text',
        conteudo,
        ...(enviouImagem ? { media_url: mediaUrl, media_mime_type: 'image/png', media_filename: `pedido-${pedido.numero_pedido}.png` } : {}),
        status: 'enviado',
        timestamp_mensagem: new Date().toISOString(),
      });
    }

    return jsonResponse({ ok: true, enviado: enviouImagem ? 'imagem' : 'texto' });
  } catch (error) {
    console.error('[enviar-confirmacao-pedido] erro:', error);
    if (liberar) await liberar();
    return jsonResponse({ ok: false, error: error.message || 'Erro inesperado.' }, 500);
  }
});
