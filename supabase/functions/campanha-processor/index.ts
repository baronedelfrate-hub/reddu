// supabase/functions/campanha-processor/index.ts
//
// Chamada pelo pg_cron a cada 1 minuto. Para cada campanha "em_andamento",
// pega um lote de destinatários pendentes (do tamanho configurado em
// mensagens_por_minuto) e dispara, com um pequeno atraso aleatório entre
// cada envio (reduz o padrão "mensagens idênticas em rajada").
//
// IMPORTANTÍSSIMO NO DEPLOY:
//   Assim como a evolution-webhook, essa função precisa estar com
//   "Verify JWT" DESLIGADO — quem chama é o pg_cron do banco, não um
//   usuário logado.
//   - Pela CLI: supabase functions deploy campanha-processor --no-verify-jwt
//
// Segurança: valida um segredo compartilhado (header x-cron-secret),
// configurado no job do pg_cron e no secret WHATSAPP_CAMPAIGN_CRON_SECRET.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.30.0';

// Trava de segurança contra bloqueio do número: no máximo esta quantidade de mensagens de campanha por
// dia (dia de Brasília) para cada empresa. O WhatsApp restringe números que disparam em massa.
const LIMITE_DIARIO = 150;

// Texto de erro legível, venha a mensagem da Evolution como texto, lista ou objeto.
function textoErro(evoData: any, padrao: string): string {
  const m = evoData?.response?.message ?? evoData?.message ?? evoData?.error;
  const primeiro = Array.isArray(m) ? m[0] : m;
  if (primeiro == null) return padrao;
  return typeof primeiro === 'string' ? primeiro : JSON.stringify(primeiro).slice(0, 200);
}

// Erro de conexão do WhatsApp (instância caiu/desconectou): não é culpa do contato.
function erroDeConexao(texto: string): boolean {
  return /connection closed|not connected|disconnect|desconect|logged out|ECONN|fetch failed|timed? ?out/i.test(texto);
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function aguardar(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Primeiro nome para a saudação: ignora emojis/símbolos nas pontas (~, ., ✨), apelidos com números ou e-mail
// e iniciais soltas; se não sobrar um nome de verdade, usa "cliente".
function primeiroNomeSeguro(nome: string | null): string {
  for (const pedaco of String(nome ?? '').trim().split(/\s+/)) {
    const limpo = pedaco.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
    if (!limpo) continue; // só símbolos/emojis
    if (/[\d@_/&]/.test(pedaco)) return 'cliente'; // apelido, e-mail ou telefone
    if (!/^\p{L}[\p{L}'’-]+$/u.test(limpo)) continue; // inicial solta (1 letra)
    if (limpo === limpo.toLowerCase()) return limpo[0].toUpperCase() + limpo.slice(1);
    if (limpo.length > 3 && limpo === limpo.toUpperCase()) return limpo[0] + limpo.slice(1).toLowerCase();
    return limpo;
  }
  return 'cliente';
}

function resolverMensagem(template: string, nome: string | null, variaveis: Record<string, unknown> | null): string {
  const primeiroNome = primeiroNomeSeguro(nome);
  let texto = template.replaceAll('{nome}', primeiroNome);
  if (variaveis) {
    for (const [chave, valor] of Object.entries(variaveis)) {
      if (chave === 'nome') continue; // já tratado acima (usa só o primeiro nome)
      texto = texto.replaceAll(`{${chave}}`, valor == null ? '' : String(valor));
    }
  }
  return texto;
}

// Completa o DDI 55 quando o número vier só com DDD + número (10 ou 11
// dígitos). Assume Brasil, único país atendido por este sistema. Também
// serve como rede de segurança para números já importados sem DDI.
function normalizarNumeroBR(valor: string): string {
  let digits = String(valor).replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10 || digits.length === 11) {
    digits = '55' + digits;
  }
  return digits;
}

// A imagem da campanha precisa ser um arquivo público do bucket whatsapp-media, na pasta da empresa.
function imagemPermitida(url: unknown, supabaseUrl: string, empresaId: string): boolean {
  if (typeof url !== 'string' || !url) return false;
  const prefixo = `${supabaseUrl.replace(/\/+$/, '')}/storage/v1/object/public/whatsapp-media/${empresaId}/`;
  if (!url.startsWith(prefixo)) return false;
  const resto = url.slice(prefixo.length);
  return resto.length > 0 && !/(^|\/)\.\.(\/|$)/.test(resto) && !/%2e%2e|%2f|%5c/i.test(resto);
}

// Horário de Brasília (America/Sao_Paulo) em minutos desde 00:00.
function minutosAgoraBrasilia(): number {
  const partes = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date());
  const h = Number(partes.find((p) => p.type === 'hour')?.value ?? 0) % 24;
  const m = Number(partes.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

function paraMinutos(hora: unknown): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hora ?? ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// Retorna o motivo para esperar (início agendado ou fora da janela de envio), ou null se pode enviar agora.
function motivoEsperar(campanha: Record<string, unknown>): string | null {
  if (campanha.agendada_para && Date.now() < new Date(String(campanha.agendada_para)).getTime()) {
    return 'aguardando início agendado';
  }
  const ini = paraMinutos(campanha.janela_inicio);
  const fim = paraMinutos(campanha.janela_fim);
  if (ini !== null && fim !== null && ini !== fim) {
    const agora = minutosAgoraBrasilia();
    const dentro = ini < fim ? agora >= ini && agora < fim : agora >= ini || agora < fim;
    if (!dentro) return 'fora da janela de envio';
  }
  return null;
}

Deno.serve(async (req) => {
  try {
    const cronSecret = Deno.env.get('WHATSAPP_CAMPAIGN_CRON_SECRET');
    if (cronSecret) {
      const incoming = req.headers.get('x-cron-secret');
      if (incoming !== cronSecret) {
        return jsonResponse({ error: 'Não autorizado.' }, 401);
      }
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const serviceClient = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const evolutionApiKey = Deno.env.get('EVOLUTION_API_KEY');

    if (!evolutionApiKey) {
      return jsonResponse({ error: 'EVOLUTION_API_KEY não configurada.' }, 500);
    }

    // Todas as campanhas em andamento, de qualquer empresa
    const { data: campanhas, error: campanhasError } = await serviceClient
      .from('whatsapp_campanhas')
      .select('*')
      .eq('status', 'em_andamento');

    if (campanhasError) {
      console.error('[campanha-processor] erro ao buscar campanhas:', campanhasError);
      return jsonResponse({ error: 'Erro ao buscar campanhas.' }, 500);
    }

    if (!campanhas || campanhas.length === 0) {
      return jsonResponse({ ok: true, processadas: 0 });
    }

    const resultados: Record<string, unknown> = {};

    for (const campanha of campanhas) {
      const esperar = motivoEsperar(campanha);
      if (esperar) {
        resultados[campanha.id] = { skipped: esperar };
        continue;
      }

      // Configuração da instância dessa empresa
      const { data: config } = await serviceClient
        .from('whatsapp_configuracoes')
        .select('base_url, instance_name')
        .eq('empresa_id', campanha.empresa_id)
        .maybeSingle();

      if (!config?.base_url || !config?.instance_name) {
        resultados[campanha.id] = { skipped: 'instância não configurada' };
        continue;
      }

      // Limite diário por empresa (dia de Brasília): passou, espera até amanhã.
      const hojeBR = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
      const { count: enviadosHoje } = await serviceClient
        .from('whatsapp_campanha_destinatarios')
        .select('id', { count: 'exact', head: true })
        .eq('empresa_id', campanha.empresa_id)
        .eq('status', 'enviado')
        .gte('enviado_em', `${hojeBR}T00:00:00-03:00`);
      const restanteHoje = LIMITE_DIARIO - (enviadosHoje ?? 0);
      if (restanteHoje <= 0) {
        resultados[campanha.id] = { skipped: `limite diário de ${LIMITE_DIARIO} atingido` };
        continue;
      }

      // Pega o lote da vez, já marcando como "enviando" (evita corrida com outra execução)
      const { data: lote, error: loteError } = await serviceClient.rpc('rpc_pegar_lote_campanha', {
        p_campanha_id: campanha.id,
        p_quantidade: Math.min(campanha.mensagens_por_minuto, restanteHoje),
      });

      if (loteError) {
        console.error('[campanha-processor] erro ao pegar lote:', loteError);
        resultados[campanha.id] = { error: loteError.message };
        continue;
      }

      if (!lote || lote.length === 0) {
        // Nada pendente: se não sobrou nada em nenhum status "pendente"/"enviando", encerra a campanha
        const { count } = await serviceClient
          .from('whatsapp_campanha_destinatarios')
          .select('id', { count: 'exact', head: true })
          .eq('campanha_id', campanha.id)
          .in('status', ['pendente', 'enviando']);

        if (!count) {
          await serviceClient
            .from('whatsapp_campanhas')
            .update({ status: 'concluida', concluida_em: new Date().toISOString() })
            .eq('id', campanha.id);
        }
        resultados[campanha.id] = { enviados: 0, motivo: 'sem pendentes' };
        continue;
      }

      // Espalha os envios do lote ao longo de ~50s (deixa uma folga dos 60s do cron)
      const intervaloMs = lote.length > 1 ? Math.floor(50000 / lote.length) : 0;
      let enviados = 0;
      let erros = 0;
      const falhasDeConexao: string[] = [];

      for (const destinatario of lote) {
        const numeroLimpo = normalizarNumeroBR(destinatario.telefone);
        const texto = resolverMensagem(campanha.mensagem_template, destinatario.nome, destinatario.variaveis);

        try {
          // Campanha com imagem: envia a foto com a mensagem como legenda. Só aceita arquivos
          // do próprio bucket da empresa (mesma regra do envio manual).
          const imagemUrl = imagemPermitida(campanha.imagem_url, supabaseUrl, campanha.empresa_id) ? campanha.imagem_url : null;
          if (campanha.imagem_url && !imagemUrl) throw new Error('Imagem da campanha inválida.');
          const evoResponse = imagemUrl
            ? await fetch(
              `${config.base_url.replace(/\/+$/, '')}/message/sendMedia/${encodeURIComponent(config.instance_name)}`,
              {
                method: 'POST',
                headers: { apikey: evolutionApiKey, 'Content-Type': 'application/json' },
                body: JSON.stringify({ number: numeroLimpo, mediatype: 'image', media: imagemUrl, caption: texto }),
              }
            )
            : await fetch(
              `${config.base_url.replace(/\/+$/, '')}/message/sendText/${encodeURIComponent(config.instance_name)}`,
              {
                method: 'POST',
                headers: { apikey: evolutionApiKey, 'Content-Type': 'application/json' },
                body: JSON.stringify({ number: numeroLimpo, text: texto }),
              }
            );
          const evoData = await evoResponse.json().catch(() => ({}));

          if (!evoResponse.ok) {
            throw new Error(textoErro(evoData, 'Falha no envio'));
          }

          await serviceClient
            .from('whatsapp_campanha_destinatarios')
            .update({
              status: 'enviado',
              mensagem_enviada: texto,
              evolution_message_id: evoData?.key?.id ?? null,
              enviado_em: new Date().toISOString(),
            })
            .eq('id', destinatario.id);

          // Também registra na conversa normal, pra aparecer no histórico do cliente.
          // Usamos select + update/insert (em vez de upsert) porque a mesma conversa
          // pode estar sendo escrita ao mesmo tempo pelo webhook (mensagem chegando)
          // e um upsert concorrente pode falhar de forma silenciosa.
          const jid = `${numeroLimpo}@s.whatsapp.net`;
          let conversaId: string | undefined;

          const { data: conversaExistente, error: buscaConversaError } = await serviceClient
            .from('whatsapp_conversas')
            .select('id')
            .eq('empresa_id', campanha.empresa_id)
            .eq('telefone_jid', jid)
            .maybeSingle();

          if (buscaConversaError) {
            console.error('[campanha-processor] erro ao buscar conversa:', buscaConversaError);
          }

          if (conversaExistente?.id) {
            conversaId = conversaExistente.id;
            const { error: updateConversaError } = await serviceClient
              .from('whatsapp_conversas')
              .update({
                ultima_mensagem_preview: texto.slice(0, 120),
                ultima_mensagem_at: new Date().toISOString(),
              })
              .eq('id', conversaId);
            if (updateConversaError) {
              console.error('[campanha-processor] erro ao atualizar conversa:', updateConversaError);
            }
          } else {
            const { data: novaConversa, error: criarConversaError } = await serviceClient
              .from('whatsapp_conversas')
              .insert({
                empresa_id: campanha.empresa_id,
                telefone_jid: jid,
                ultima_mensagem_preview: texto.slice(0, 120),
                ultima_mensagem_at: new Date().toISOString(),
              })
              .select('id')
              .single();

            if (criarConversaError) {
              console.error('[campanha-processor] erro ao criar conversa:', criarConversaError);
            } else {
              conversaId = novaConversa?.id;
            }
          }

          if (conversaId) {
            const { error: msgError } = await serviceClient.from('whatsapp_mensagens').insert({
              empresa_id: campanha.empresa_id,
              conversa_id: conversaId,
              evolution_message_id: evoData?.key?.id ?? null,
              from_me: true,
              origem: 'campanha',
              tipo: imagemUrl ? 'image' : 'text',
              conteudo: texto,
              ...(imagemUrl ? { media_url: imagemUrl } : {}),
              status: 'enviado',
              timestamp_mensagem: new Date().toISOString(),
            });
            if (msgError) {
              console.error('[campanha-processor] erro ao gravar mensagem da campanha:', msgError);
            }
          } else {
            console.error(
              '[campanha-processor] não foi possível determinar a conversa para registrar a mensagem do destinatário:',
              destinatario.id
            );
          }

          enviados++;
        } catch (err) {
          const detalhe = String(err);
          if (erroDeConexao(detalhe)) {
            // Número desconectado: não gasta o contato, devolve para a fila (feito depois do lote).
            falhasDeConexao.push(destinatario.id);
          } else {
            await serviceClient
              .from('whatsapp_campanha_destinatarios')
              .update({ status: 'erro', erro_detalhe: detalhe })
              .eq('id', destinatario.id);
            erros++;
          }
        }

        if (intervaloMs > 0) {
          await aguardar(intervaloMs + Math.floor(Math.random() * 1000));
        }
      }

      // Falha de conexão: devolve esses contatos para a fila e pausa a campanha (evita queimar a lista inteira).
      if (falhasDeConexao.length > 0) {
        await serviceClient
          .from('whatsapp_campanha_destinatarios')
          .update({ status: 'pendente', erro_detalhe: null })
          .in('id', falhasDeConexao);
        if (enviados === 0) {
          await serviceClient
            .from('whatsapp_campanhas')
            .update({ status: 'pausada' })
            .eq('id', campanha.id)
            .eq('status', 'em_andamento');
          console.error('[campanha-processor] WhatsApp desconectado, campanha pausada:', campanha.id);
          resultados[campanha.id] = { pausada: 'whatsapp desconectado' };
          continue;
        }
      }

      await serviceClient
        .from('whatsapp_campanhas')
        .update({
          total_enviados: (campanha.total_enviados || 0) + enviados,
          total_erros: (campanha.total_erros || 0) + erros,
        })
        .eq('id', campanha.id);

      // Se este era o último lote, conclui já, sem esperar a próxima rodada do cron (1 min depois).
      const { count: restantes } = await serviceClient
        .from('whatsapp_campanha_destinatarios')
        .select('id', { count: 'exact', head: true })
        .eq('campanha_id', campanha.id)
        .in('status', ['pendente', 'enviando']);
      if (restantes === 0) {
        await serviceClient
          .from('whatsapp_campanhas')
          .update({ status: 'concluida', concluida_em: new Date().toISOString() })
          .eq('id', campanha.id)
          .eq('status', 'em_andamento');
      }

      resultados[campanha.id] = { enviados, erros };
    }

    return jsonResponse({ ok: true, resultados });
  } catch (err) {
    console.error('[campanha-processor] erro inesperado:', err);
    return jsonResponse({ error: 'Erro interno inesperado.', detalhe: String(err) }, 500);
  }
});
