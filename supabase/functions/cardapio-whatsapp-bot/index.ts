// Bot do Cardápio Digital via WhatsApp.
// Chamado pelo evolution-webhook (não diretamente pelo cliente/navegador).
// Protegido pelo mesmo WHATSAPP_WEBHOOK_SECRET usado no evolution-webhook.
//
// FASE 6:
//  - Cliente pediu "atendente": confirma pro cliente e DEPOIS marca
//    atendente_solicitado_em (dispara o alarme no PC da loja). A primeira
//    mensagem enviada por humano (sistema ou celular) marca atendente_assumido_em
//    via trigger no banco e o alarme para.
//  - Depois de "Encerrar conversa", o robô fica quieto até bot_retorno_em
//    (config whatsapp_bot_retorno_minutos, padrão 30) — a mensagem do cliente
//    nesse intervalo cai pra equipe, não pro robô.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-webhook-secret',
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

// Saudação pelo horário de Brasília: bom dia (5h–11h59), boa tarde (12h–17h59), boa noite (resto).
function saudacaoPorHorario(agora: Date = new Date()): string {
  const hora = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hour12: false }).format(agora)) % 24;
  if (hora >= 5 && hora < 12) return 'Bom dia';
  if (hora >= 12 && hora < 18) return 'Boa tarde';
  return 'Boa noite';
}

const SAUDACOES = ['Bom dia', 'Boa tarde', 'Boa noite'];

async function enviarTexto(baseUrl: string, instanceName: string, apiKey: string, numero: string, texto: string) {
  const cleanBaseUrl = baseUrl.replace(/\/+$/, '');
  const resp = await fetch(`${cleanBaseUrl}/message/sendText/${encodeURIComponent(instanceName)}`, {
    method: 'POST',
    headers: { apikey: apiKey, 'Content-Type': 'application/json' },
    // linkPreview:false — sem o cartão gigante (logo + título) que o WhatsApp abre embaixo do link.
    body: JSON.stringify({ number: numero, text: texto, linkPreview: false }),
  });
  const data = await resp.json().catch(() => ({}));
  return { ok: resp.ok, data };
}

async function registrarSaida(serviceClient: any, empresaId: string, jid: string, texto: string, evoData: any) {
  const { data: conversa } = await serviceClient
    .from('whatsapp_conversas')
    .upsert(
      {
        empresa_id: empresaId,
        telefone_jid: jid,
        ultima_mensagem_preview: texto.slice(0, 120),
        ultima_mensagem_at: new Date().toISOString(),
      },
      { onConflict: 'empresa_id,telefone_jid' }
    )
    .select('id')
    .single();

  if (conversa?.id) {
    await serviceClient.from('whatsapp_mensagens').insert({
      empresa_id: empresaId,
      conversa_id: conversa.id,
      evolution_message_id: evoData?.key?.id ?? null,
      from_me: true,
      origem: 'robo',
      tipo: 'text',
      conteudo: texto,
      status: 'enviado',
      timestamp_mensagem: new Date().toISOString(),
    });
  }
}

// Pausa o bot nessa conversa, confirma pro cliente e DEPOIS marca o pedido de
// atendente (dispara o alarme). Usada quando o cliente digita "atendente" e
// quando a IA decide encaminhar para um humano.
async function pedirAtendente(
  serviceClient: any,
  config: { base_url: string; instance_name: string },
  evolutionApiKey: string,
  empresaId: string,
  telefoneJid: string,
  numeroLimpo: string,
) {
  await serviceClient
    .from('whatsapp_conversas')
    .update({ bot_pausado: true, bot_pausado_em: new Date().toISOString(), bot_retorno_em: null })
    .eq('empresa_id', empresaId)
    .eq('telefone_jid', telefoneJid);

  const { data: empresaAtendente } = await serviceClient
    .from('empresas')
    .select('cardapio_config')
    .eq('id', empresaId)
    .maybeSingle();

  const texto = empresaAtendente?.cardapio_config?.whatsapp_mensagem_atendente?.trim()
    || 'Beleza! Já vou chamar um atendente pra te ajudar por aqui mesmo. 🙋';
  const envio = await enviarTexto(config.base_url, config.instance_name, evolutionApiKey, numeroLimpo, texto);

  if (envio.ok) {
    await registrarSaida(serviceClient, empresaId, telefoneJid, texto, envio.data);
  }

  // Só AGORA marca o pedido de atendente (depois da mensagem do robô, pra ela
  // não ser confundida com resposta de humano).
  await serviceClient
    .from('whatsapp_conversas')
    .update({ atendente_solicitado_em: new Date().toISOString(), atendente_assumido_em: null })
    .eq('empresa_id', empresaId)
    .eq('telefone_jid', telefoneJid);
}

// Etapa 2 do pedido pelo WhatsApp: a função decide sozinha se age (flag da loja, atendente solicitado e sem humano).
// Qualquer falha aqui é engolida: o cliente continua com o fluxo de sempre (equipe atende).
async function tentarPedidoPeloRobo(empresaId: string, telefoneJid: string, textoRecebido: string) {
  try {
    const chave = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const resp = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/pedido-por-conversa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chave}`, apikey: chave },
      body: JSON.stringify({ action: 'bot', empresa_id: empresaId, telefone_jid: telefoneJid, texto_recebido: textoRecebido || '' }),
      signal: AbortSignal.timeout(60000),
    });
    return resp.ok ? await resp.json().catch(() => null) : null;
  } catch (e) {
    console.error('[cardapio-whatsapp-bot] erro no pedido pelo robô:', e);
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const webhookSecret = Deno.env.get('WHATSAPP_WEBHOOK_SECRET');
    if (webhookSecret) {
      const incoming = req.headers.get('x-webhook-secret');
      if (incoming !== webhookSecret) {
        return jsonResponse({ error: 'Não autorizado.' }, 401);
      }
    }

    const { empresa_id, telefone_jid, texto_recebido, bot_pausado_atual, bot_pausado_em } = await req.json();

    if (!empresa_id || !telefone_jid) {
      return jsonResponse({ ok: true, skipped: 'payload incompleto' });
    }

    const serviceClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    const numeroLimpo = String(telefone_jid).split('@')[0];
    const textoLower = String(texto_recebido || '').toLowerCase();

    const { data: config } = await serviceClient
      .from('whatsapp_configuracoes')
      .select('base_url, instance_name')
      .eq('empresa_id', empresa_id)
      .maybeSingle();

    if (!config?.base_url || !config?.instance_name) {
      return jsonResponse({ ok: true, skipped: 'whatsapp não configurado' });
    }

    const evolutionApiKey = Deno.env.get('EVOLUTION_API_KEY');
    if (!evolutionApiKey) {
      return jsonResponse({ ok: true, skipped: 'EVOLUTION_API_KEY ausente' });
    }

    // Cliente pediu atendente: pausa o bot nessa conversa, confirma e dispara o alarme.
    if (textoLower.includes('atendente')) {
      await pedirAtendente(serviceClient, config, evolutionApiKey, empresa_id, telefone_jid, numeroLimpo);
      return jsonResponse({ ok: true, acao: 'pausou_bot' });
    }

    // Conversa encerrada há pouco: robô fica quieto até bot_retorno_em.
    const { data: conversaAtual } = await serviceClient
      .from('whatsapp_conversas')
      .select('id, bot_retorno_em')
      .eq('empresa_id', empresa_id)
      .eq('telefone_jid', telefone_jid)
      .maybeSingle();

    if (conversaAtual?.bot_retorno_em && new Date(conversaAtual.bot_retorno_em).getTime() > Date.now()) {
      return jsonResponse({ ok: true, skipped: 'aguardando prazo pra o robô voltar' });
    }

    // A equipe está conversando com o cliente (respondeu pelo celular ou pelo painel há pouco): o robô
    // não entra no meio, nem com boas-vindas, nem com IA, nem tentando montar pedido (janela padrão de
    // 20 min, ajustável em whatsapp_bot_humano_minutos). Quando o cliente digita "atendente" o robô
    // ainda confirma e dispara o alarme, como sempre (isso é tratado antes, acima).
    if (conversaAtual?.id) {
      const { data: empresaHumano } = await serviceClient
        .from('empresas')
        .select('cardapio_config')
        .eq('id', empresa_id)
        .maybeSingle();
      const minutosHumano = Number(empresaHumano?.cardapio_config?.whatsapp_bot_humano_minutos) || 20;
      const desdeHumano = new Date(Date.now() - minutosHumano * 60 * 1000).toISOString();
      const { data: respostaHumana, error: erroHumano } = await serviceClient
        .from('whatsapp_mensagens')
        .select('id')
        .eq('conversa_id', conversaAtual.id)
        .eq('from_me', true)
        .in('origem', ['celular', 'painel'])
        .gte('timestamp_mensagem', desdeHumano)
        .limit(1)
        .maybeSingle();
      if (erroHumano) console.error('[cardapio-whatsapp-bot] erro ao checar resposta da equipe:', erroHumano);
      if (respostaHumana?.id) {
        return jsonResponse({ ok: true, skipped: 'equipe está atendendo essa conversa' });
      }
    }

    // Cliente chamou atendente e ainda ninguém respondeu: se a loja ligou "pedido pelo WhatsApp (robô)", ele tenta
    // montar o pedido (pergunta o que faltar e cria pendente). Se não fizer nada, segue como sempre: bot pausado.
    if (bot_pausado_atual) {
      const resultadoPedido = await tentarPedidoPeloRobo(empresa_id, telefone_jid, texto_recebido);
      if (resultadoPedido?.acao && resultadoPedido.acao !== 'nada') {
        return jsonResponse({ ok: true, acao: `pedido_robo_${resultadoPedido.acao}` });
      }
    }

    // Já está com atendente humano: confere se já passou do prazo configurado
    // pra reativar o bot sozinho (segurança pra caso o atendente esqueça de
    // clicar em "Encerrar conversa").
    if (bot_pausado_atual) {
      const { data: empresaTimeout } = await serviceClient
        .from('empresas')
        .select('cardapio_config')
        .eq('id', empresa_id)
        .maybeSingle();

      const timeoutHoras = Number(empresaTimeout?.cardapio_config?.whatsapp_bot_timeout_horas) || 12;
      const pausadoDesde = bot_pausado_em ? new Date(bot_pausado_em).getTime() : null;
      const expirou = pausadoDesde !== null && (Date.now() - pausadoDesde) > timeoutHoras * 60 * 60 * 1000;

      if (!expirou) {
        return jsonResponse({ ok: true, skipped: 'bot pausado nessa conversa' });
      }

      await serviceClient
        .from('whatsapp_conversas')
        .update({ bot_pausado: false, bot_pausado_em: null, atendente_solicitado_em: null, atendente_assumido_em: null })
        .eq('empresa_id', empresa_id)
        .eq('telefone_jid', telefone_jid);
    }

    // Busca dados públicos do cardápio dessa empresa
    const { data: empresa } = await serviceClient
      .from('empresas')
      .select('nome, cardapio_ativo, cardapio_slug, cardapio_config')
      .eq('id', empresa_id)
      .maybeSingle();

    if (!empresa?.cardapio_ativo || !empresa?.cardapio_slug) {
      return jsonResponse({ ok: true, skipped: 'cardápio não está ativo' });
    }

    const botAtivo = empresa.cardapio_config?.whatsapp_bot_ativo;
    const siteBaseUrl = empresa.cardapio_config?.site_base_url;
    if (!botAtivo || !siteBaseUrl) {
      return jsonResponse({ ok: true, skipped: 'bot do cardápio desativado ou sem site_base_url configurado' });
    }

    const baseLimpo = String(siteBaseUrl).replace(/\/+$/, '').replace(/\/cardapio\/[^/]+$/, '');
    const link = `${baseLimpo}/cardapio/${empresa.cardapio_slug}`;
    const templateBoasVindas = empresa.cardapio_config?.whatsapp_mensagem_boas_vindas?.trim()
      || '{saudacao}, tudo bem? 😊\n\nSegue o nosso cardápio digital de {nome}, é só montar o pedido por aqui:\n{link}\n\nQualquer dúvida é só escrever, ou digite *atendente* para falar com uma pessoa.';
    const montarBoasVindas = (saudacao: string) => templateBoasVindas
      .replaceAll('{saudacao}', saudacao)
      .replaceAll('{nome}', empresa.nome)
      .replaceAll('{link}', link);
    const texto = montarBoasVindas(saudacaoPorHorario());
    // A saudação muda ao longo do dia: a checagem de "já enviei" aceita qualquer uma das três versões.
    const textosPossiveis = [...new Set(SAUDACOES.map(montarBoasVindas))];

    // Não repete a boas-vindas a cada mensagem do cliente: só reenvia se a última
    // boas-vindas dessa conversa for mais antiga que o intervalo (padrão 12h).
    const intervaloHoras = Number(empresa.cardapio_config?.whatsapp_bot_boas_vindas_horas) || 12;
    const limite = new Date(Date.now() - intervaloHoras * 60 * 60 * 1000).toISOString();
    const { data: conversaBoasVindas } = await serviceClient
      .from('whatsapp_conversas')
      .select('id')
      .eq('empresa_id', empresa_id)
      .eq('telefone_jid', telefone_jid)
      .maybeSingle();

    if (conversaBoasVindas?.id) {
      // A comparação é feita aqui, não com .in(): o texto da boas-vindas tem aspas, vírgulas e parênteses,
      // que quebram o filtro `in` do PostgREST (a consulta falhava em silêncio e a boas-vindas se repetia
      // a cada mensagem do cliente).
      const { data: enviadasRecentes, error: erroEnviadas } = await serviceClient
        .from('whatsapp_mensagens')
        .select('id, conteudo')
        .eq('conversa_id', conversaBoasVindas.id)
        .eq('from_me', true)
        .gte('timestamp_mensagem', limite)
        .order('timestamp_mensagem', { ascending: false })
        .limit(50);
      if (erroEnviadas) console.error('[cardapio-whatsapp-bot] erro ao checar boas-vindas anterior:', erroEnviadas);
      const jaEnviada = (enviadasRecentes || []).find((m: { conteudo: string | null }) => textosPossiveis.includes(String(m.conteudo ?? '')));

      if (jaEnviada?.id) {
        // Boas-vindas já foi: se a loja ligou as respostas com IA, é ela quem atende.
        if (!empresa.cardapio_config?.whatsapp_ia_ativa) {
          return jsonResponse({ ok: true, skipped: 'boas-vindas já enviada recentemente' });
        }

        // Cliente que manda várias mensagens seguidas dispara uma chamada da IA por mensagem, e cada uma
        // enxergava as perguntas anteriores e respondia tudo, duplicando a resposta. A conferência é feita
        // DEPOIS que a IA responde (ela leva alguns segundos e novas mensagens chegam nesse meio-tempo):
        // se já existe mensagem mais nova do cliente, esta chamada descarta a resposta e deixa que a da
        // mensagem mais nova responda (o histórico dela já inclui as anteriores).
        const haMensagemMaisNova = async () => {
          const { data: ultimaDoCliente } = await serviceClient
            .from('whatsapp_mensagens')
            .select('conteudo')
            .eq('conversa_id', conversaBoasVindas.id)
            .eq('from_me', false)
            .order('timestamp_mensagem', { ascending: false })
            .limit(1)
            .maybeSingle();
          return !!ultimaDoCliente && String(ultimaDoCliente.conteudo ?? '').trim() !== String(texto_recebido || '').trim();
        };

        let decisao: { acao?: string; resposta?: string } | null = null;
        try {
          const iaResp = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/cardapio-whatsapp-ia`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''}`,
              apikey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
            },
            body: JSON.stringify({ empresa_id, telefone_jid, texto_recebido: texto_recebido || '' }),
            signal: AbortSignal.timeout(25000),
          });
          decisao = iaResp.ok ? await iaResp.json().catch(() => null) : null;
        } catch (e) {
          console.error('[cardapio-whatsapp-bot] erro ao chamar a IA:', e);
        }

        // Chegou mensagem mais nova durante a espera pela IA: a chamada dela responde por todas.
        if (decisao?.acao && await haMensagemMaisNova()) {
          return jsonResponse({ ok: true, skipped: 'mensagem mais nova do cliente vai ser respondida' });
        }

        // IA fora do ar ou resposta inválida: o cliente não fica no vácuo.
        if (!decisao?.acao) {
          await pedirAtendente(serviceClient, config, evolutionApiKey, empresa_id, telefone_jid, numeroLimpo);
          return jsonResponse({ ok: true, acao: 'ia_falhou_chamou_atendente' });
        }

        if (decisao.acao === 'chamar_atendente') {
          await pedirAtendente(serviceClient, config, evolutionApiKey, empresa_id, telefone_jid, numeroLimpo);
          return jsonResponse({ ok: true, acao: 'ia_chamou_atendente' });
        }

        if (decisao.acao === 'responder' && decisao.resposta) {
          const envioIa = await enviarTexto(config.base_url, config.instance_name, evolutionApiKey, numeroLimpo, decisao.resposta);
          if (!envioIa.ok) {
            console.error('[cardapio-whatsapp-bot] erro ao enviar resposta da IA:', envioIa.data);
            return jsonResponse({ ok: false, error: 'falha ao enviar resposta da IA' });
          }
          await registrarSaida(serviceClient, empresa_id, telefone_jid, decisao.resposta, envioIa.data);
          return jsonResponse({ ok: true, acao: 'ia_respondeu' });
        }

        return jsonResponse({ ok: true, skipped: 'IA decidiu não responder' });
      }
    }

    const envio = await enviarTexto(config.base_url, config.instance_name, evolutionApiKey, numeroLimpo, texto);
    if (!envio.ok) {
      console.error('[cardapio-whatsapp-bot] erro ao enviar:', envio.data);
      return jsonResponse({ ok: false, error: 'falha ao enviar mensagem' });
    }

    await registrarSaida(serviceClient, empresa_id, telefone_jid, texto, envio.data);

    return jsonResponse({ ok: true, acao: 'enviou_boas_vindas' });
  } catch (error) {
    console.error('[cardapio-whatsapp-bot] erro:', error);
    return jsonResponse({ ok: false, error: error.message || 'Erro inesperado.' }, 500);
  }
});
