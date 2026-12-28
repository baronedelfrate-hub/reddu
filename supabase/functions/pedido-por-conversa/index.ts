// supabase/functions/pedido-por-conversa/index.ts
//
// "Montar pedido desta conversa" (Etapa 1: assistida). A atendente clica no botão na tela de Conversas;
// a IA lê a conversa do WhatsApp e devolve uma PROPOSTA de pedido (itens, sabores, entrega, data, pagamento).
// Nada é criado aqui: a proposta abre no Pedidos Balcão para a atendente conferir e gerar.
//
// Segurança:
//   - Exige usuário logado; só lê conversas e cardápio da empresa DELE.
//   - A IA não tem ferramenta de escrita. O que ela devolve é validado contra o cardápio real
//     (id inexistente, quantidade absurda, sabor de outro item e soma que não bate são descartados/avisados).
//   - Preço, frete e desconto nunca vêm da IA: o Pedidos Balcão calcula.
//   - O texto da conversa é tratado como dado, nunca como instrução.
//
// Ação (body): { action: 'extrair', conversa_id }  -> { ok, rascunho, telefone, conversa_nome }
//
// ETAPA 2 (robô) — ação 'bot', só com a chave de serviço (chamada pelo cardapio-whatsapp-bot):
//   { action: 'bot', empresa_id, telefone_jid, texto_recebido }  -> { ok, acao, ... }
//   Só age quando: a empresa ligou whatsapp_pedido_ia_ativo, o cliente pediu atendente e NENHUM humano assumiu
//   ainda. Pergunta de uma vez o que faltar (no máximo 3 rodadas) e, com tudo completo e válido, cria o pedido
//   PENDENTE (a equipe confere e aceita). Textos ao cliente são montados em coleta.ts a partir de dados validados.
//
// Deploy: "Verify JWT" LIGADO. Secrets: ANTHROPIC_API_KEY, EVOLUTION_API_KEY (opcional: PEDIDO_CONVERSA_MODELO).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import { registrarUsoClaude, checarErroClaude } from '../_shared/claude_uso.ts';
import {
  extrairJson, horaBrasilia, montarCatalogoTexto, montarSistema, montarTranscricao, telefoneDoJid, validarRascunho,
  type ItemCatalogo, type Rascunho,
} from './logica.ts';
import {
  MAX_PERGUNTAS, OBS_ROBO, TEXTO_FORA_DA_AREA, TEXTO_PASSAR_PARA_EQUIPE, TEXTO_SEM_ESTOQUE, dataAgendamentoISO, decidirProximoPasso,
  enderecoCompleto, itensParaRpc, mensagemPedidoAnotado, pareceTextoDePedido,
} from './coleta.ts';

const MODELO = Deno.env.get('PEDIDO_CONVERSA_MODELO') || 'claude-haiku-4-5-20251001';
const MAX_MENSAGENS = 80;

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

class ErroHttp extends Error {
  status: number;
  constructor(status: number, mensagem: string) { super(mensagem); this.status = status; }
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

type Cliente = any;

// ---------- cardápio e extração (compartilhados pelo botão da atendente e pelo robô) ----------

async function carregarCatalogo(service: Cliente, empresaId: string): Promise<ItemCatalogo[]> {
  const [{ data: itensBrutos }, { data: categorias }] = await Promise.all([
    service.from('cardapio_itens')
      .select('id, nome, preco, categoria_id, produto_id, local_id, combo_quantidade_total, combo_modo, combo_permite_acima, quantidade_maxima, ordem')
      .eq('empresa_id', empresaId).eq('ativo', true).order('ordem').limit(300),
    service.from('cardapio_categorias').select('id, nome').eq('empresa_id', empresaId),
  ]);
  const comboIds = (itensBrutos || []).filter((i: any) => i.combo_quantidade_total != null).map((i: any) => i.id);
  const opcoesPorItem = new Map<string, { id: string; nome: string }[]>();
  if (comboIds.length > 0) {
    const { data: opcoes } = await service.from('cardapio_combo_opcoes').select('id, nome, cardapio_item_id, ordem')
      .in('cardapio_item_id', comboIds).eq('ativo', true).order('ordem');
    for (const o of opcoes || []) {
      const lista = opcoesPorItem.get(o.cardapio_item_id) || [];
      lista.push({ id: o.id, nome: o.nome });
      opcoesPorItem.set(o.cardapio_item_id, lista);
    }
  }
  const nomeCategoria = new Map((categorias || []).map((c: any) => [c.id, c.nome]));
  // Só o que dá para pedir no balcão: combo com sabores, ou item simples ligado ao estoque.
  return (itensBrutos || [])
    .filter((i: any) => (i.combo_quantidade_total != null ? (opcoesPorItem.get(i.id)?.length || 0) > 0 : !!i.produto_id && !!i.local_id))
    .map((i: any) => ({
      id: i.id, nome: i.nome, categoria: nomeCategoria.get(i.categoria_id) || null, preco: Number(i.preco) || 0,
      combo_quantidade_total: i.combo_quantidade_total, combo_modo: i.combo_modo, combo_permite_acima: i.combo_permite_acima,
      quantidade_maxima: i.quantidade_maxima, opcoes: opcoesPorItem.get(i.id) || [],
    }));
}

async function dicasDoCliente(service: Cliente, empresaId: string, telefone: string | null) {
  let nomeCadastrado: string | null = null;
  let ultimoEndereco: string | null = null;
  if (telefone) {
    const [{ data: cli }, { data: ped }] = await Promise.all([
      service.from('cardapio_clientes').select('nome').eq('empresa_id', empresaId).eq('telefone', telefone).maybeSingle(),
      service.from('pedidos_cardapio').select('endereco_entrega').eq('empresa_id', empresaId).eq('cliente_telefone', telefone)
        .eq('tipo_entrega', 'entrega').not('endereco_entrega', 'is', null).order('created_at', { ascending: false }).limit(1),
    ]);
    nomeCadastrado = cli?.nome || null;
    ultimoEndereco = ped?.[0]?.endereco_entrega || null;
  }
  return { nomeCadastrado, ultimoEndereco };
}

async function lerMensagens(service: Cliente, conversaId: string, desdeIso: string | null) {
  let q = service.from('whatsapp_mensagens').select('from_me, tipo, conteudo, timestamp_mensagem').eq('conversa_id', conversaId)
    .order('timestamp_mensagem', { ascending: false }).limit(MAX_MENSAGENS);
  if (desdeIso) q = q.gte('timestamp_mensagem', desdeIso);
  const { data } = await q;
  return (data || []).slice().reverse();
}

async function extrairRascunho(
  mensagens: any[], catalogo: ItemCatalogo[], dicas: { nomeCadastrado: string | null; ultimoEndereco: string | null }, agora: Date,
): Promise<Rascunho> {
  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) throw new ErroHttp(500, 'ANTHROPIC_API_KEY ausente no servidor.');
  const transcricao = montarTranscricao(mensagens);
  if (!transcricao) throw new ErroHttp(422, 'Esta conversa ainda não tem mensagens.');
  if (catalogo.length === 0) throw new ErroHttp(422, 'O cardápio não tem itens disponíveis para pedir.');

  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: MODELO, max_tokens: 2000, temperature: 0,
      system: montarSistema(montarCatalogoTexto(catalogo), horaBrasilia(agora), dicas),
      messages: [{ role: 'user', content: `<conversa>\n${transcricao}\n</conversa>` }],
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!resp.ok) {
    const corpoErro = await resp.text();
    console.error('[pedido-por-conversa] erro da API:', resp.status, corpoErro.slice(0, 300));
    await checarErroClaude(resp.status, corpoErro);
    throw new ErroHttp(502, 'A IA não respondeu agora. Tente de novo em instantes.');
  }
  const dados = await resp.json();
  await registrarUsoClaude('pedido-por-conversa', MODELO, dados?.usage);
  const saida = (dados?.content || []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  const bruto = extrairJson(saida);
  if (!bruto) throw new ErroHttp(502, 'A IA devolveu uma resposta inválida. Tente de novo.');
  return validarRascunho(bruto, catalogo, agora);
}

// ---------- ação 'extrair' (botão "Montar pedido" da atendente) ----------

async function tratarExtrair(req: Request, corpo: any, authHeader: string) {
  const conversaId = String(corpo?.conversa_id || '');
  if (!/^[0-9a-f-]{36}$/i.test(conversaId)) throw new ErroHttp(400, 'Informe a conversa.');

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const jwt = authHeader.replace(/^Bearer\s+/i, '');
  const userClient = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authHeader } } });
  const { data: userData, error: userError } = await userClient.auth.getUser(jwt);
  if (userError || !userData?.user) throw new ErroHttp(401, 'Sessão inválida. Entre novamente.');
  const { data: usuario } = await userClient.from('usuarios').select('empresa_id').eq('id', userData.user.id).maybeSingle();
  if (!usuario?.empresa_id) throw new ErroHttp(403, 'Usuário sem empresa vinculada.');
  const empresaId = usuario.empresa_id as string;

  const service = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: conversa } = await service.from('whatsapp_conversas').select('*').eq('id', conversaId).eq('empresa_id', empresaId).maybeSingle();
  if (!conversa) throw new ErroHttp(404, 'Conversa não encontrada.');

  const mensagens = await lerMensagens(service, conversaId, null);
  if (mensagens.length === 0) throw new ErroHttp(422, 'Esta conversa ainda não tem mensagens.');
  const catalogo = await carregarCatalogo(service, empresaId);
  const telefone = telefoneDoJid(String(conversa.telefone_jid || ''));
  const dicas = await dicasDoCliente(service, empresaId, telefone);
  const rascunho = await extrairRascunho(mensagens, catalogo, dicas, new Date());
  return jsonResponse({ ok: true, rascunho, telefone, nome_cadastrado: dicas.nomeCadastrado });
}

// ---------- ação 'bot' (Etapa 2) ----------

async function enviarEResgistrar(service: Cliente, cfg: { base_url: string; instance_name: string }, evolutionKey: string, empresaId: string, conversa: any, texto: string) {
  const numero = String(conversa.telefone_jid).split('@')[0];
  const resp = await fetch(`${cfg.base_url.replace(/\/+$/, '')}/message/sendText/${encodeURIComponent(cfg.instance_name)}`, {
    method: 'POST',
    headers: { apikey: evolutionKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ number: numero, text: texto, linkPreview: false }),
    signal: AbortSignal.timeout(15000),
  });
  const evo = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    console.error('[pedido-por-conversa] erro ao enviar ao cliente:', resp.status, JSON.stringify(evo).slice(0, 200));
    return false;
  }
  const agora = new Date().toISOString();
  await service.from('whatsapp_conversas').update({ ultima_mensagem_preview: texto.slice(0, 120), ultima_mensagem_at: agora }).eq('id', conversa.id);
  await service.from('whatsapp_mensagens').insert({
    empresa_id: empresaId, conversa_id: conversa.id, evolution_message_id: evo?.key?.id ?? null,
    from_me: true, origem: 'robo', tipo: 'text', conteudo: texto, status: 'enviado', timestamp_mensagem: agora,
  });
  // Uma mensagem enviada enquanto o atendimento está solicitado pode ser lida pelo banco como "humano assumiu".
  // A resposta é do robô, então o atendimento continua aguardando a equipe (o alarme da loja segue ligado).
  await service.from('whatsapp_conversas').update({ atendente_assumido_em: null }).eq('id', conversa.id);
  return true;
}

const nada = (motivo: string) => jsonResponse({ ok: true, acao: 'nada', motivo });

async function tratarBot(service: Cliente, corpo: any) {
  const empresaId = String(corpo?.empresa_id || '');
  const telefoneJid = String(corpo?.telefone_jid || '');
  const texto = String(corpo?.texto_recebido ?? '').trim().slice(0, 2000);
  if (!/^[0-9a-f-]{36}$/i.test(empresaId) || !telefoneJid) throw new ErroHttp(400, 'empresa_id e telefone_jid são obrigatórios.');

  const { data: empresa } = await service.from('empresas').select('nome, cardapio_slug, cardapio_config').eq('id', empresaId).maybeSingle();
  const cfgEmpresa = empresa?.cardapio_config || {};
  if (!cfgEmpresa.whatsapp_pedido_ia_ativo) return nada('desligado');

  const { data: conversa } = await service.from('whatsapp_conversas').select('*').eq('empresa_id', empresaId).eq('telefone_jid', telefoneJid).maybeSingle();
  if (!conversa) return nada('conversa não encontrada');
  if (!conversa.atendente_solicitado_em) return nada('cliente não pediu atendente');
  if (conversa.atendente_assumido_em) return nada('um humano já assumiu a conversa');

  // Estado da coleta (uma linha por conversa). Nova rodada de "atendente" = recomeça as perguntas.
  let { data: estado } = await service.from('whatsapp_pedido_bot_estado').select('*').eq('conversa_id', conversa.id).maybeSingle();
  const solicitadoMs = new Date(conversa.atendente_solicitado_em).getTime();
  if (!estado) {
    const { data: novo } = await service.from('whatsapp_pedido_bot_estado')
      .insert({ conversa_id: conversa.id, empresa_id: empresaId, solicitado_em: conversa.atendente_solicitado_em, perguntas: 0, status: 'coletando' }).select('*').single();
    estado = novo;
  } else if (!estado.solicitado_em || new Date(estado.solicitado_em).getTime() !== solicitadoMs) {
    await service.from('whatsapp_pedido_bot_estado').update({
      solicitado_em: conversa.atendente_solicitado_em, perguntas: 0, ultima_pergunta_em: null, status: 'coletando', motivo: null, updated_at: new Date().toISOString(),
    }).eq('conversa_id', conversa.id);
    estado = { ...estado, perguntas: 0, status: 'coletando' };
  }
  if (!estado || estado.status !== 'coletando') return nada(`coleta ${estado?.status || 'indisponível'}`);
  if (estado.perguntas === 0 && !pareceTextoDePedido(texto)) return nada('mensagem sem cara de pedido');

  const { data: cfgWhats } = await service.from('whatsapp_configuracoes').select('base_url, instance_name').eq('empresa_id', empresaId).maybeSingle();
  const evolutionKey = Deno.env.get('EVOLUTION_API_KEY');
  if (!cfgWhats?.base_url || !cfgWhats?.instance_name || !evolutionKey) return nada('whatsapp não configurado');

  const agora = new Date();
  const limite24h = new Date(agora.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const desde = estado.pedido_criado_em && estado.pedido_criado_em > limite24h ? estado.pedido_criado_em : limite24h;
  const mensagens = await lerMensagens(service, conversa.id, desde);
  const catalogo = await carregarCatalogo(service, empresaId);
  const telefone = telefoneDoJid(telefoneJid);
  const dicas = await dicasDoCliente(service, empresaId, telefone);
  const rascunho = await extrairRascunho(mensagens, catalogo, dicas, agora);

  const nomeExibicao = /[a-zA-ZÀ-ú]/.test(String(conversa.nome_exibicao || '')) ? String(conversa.nome_exibicao).trim() : null;
  const nomeCliente = dicas.nomeCadastrado || rascunho.cliente_nome || nomeExibicao;
  const base = String(cfgEmpresa.site_base_url || '').replace(/\/+$/, '').replace(/\/cardapio\/[^/]+$/, '');
  const link = base && empresa?.cardapio_slug ? `${base}/cardapio/${empresa.cardapio_slug}` : null;
  const passo = decidirProximoPasso(rascunho, { nomeConhecido: !!nomeCliente, linkCardapio: link });
  const salvarEstado = (campos: Record<string, unknown>) =>
    service.from('whatsapp_pedido_bot_estado').update({ ...campos, updated_at: new Date().toISOString() }).eq('conversa_id', conversa.id);
  const falar = (t: string) => enviarEResgistrar(service, cfgWhats, evolutionKey, empresaId, conversa, t);

  if (passo.tipo === 'nada') { await salvarEstado({ motivo: passo.motivo }); return nada(passo.motivo); }

  if (passo.tipo === 'perguntar') {
    if (estado.perguntas >= MAX_PERGUNTAS) {
      await salvarEstado({ status: 'humano', motivo: 'limite de perguntas; equipe finaliza' });
      await falar(TEXTO_PASSAR_PARA_EQUIPE);
      return jsonResponse({ ok: true, acao: 'passou_para_equipe' });
    }
    // trava otimista: dois webhooks da mesma mensagem não geram duas perguntas
    const { data: travou } = await service.from('whatsapp_pedido_bot_estado')
      .update({ perguntas: estado.perguntas + 1, ultima_pergunta_em: agora.toISOString(), motivo: `faltam: ${passo.faltas.join(', ') || 'esclarecer itens'}`, updated_at: agora.toISOString() })
      .eq('conversa_id', conversa.id).eq('perguntas', estado.perguntas).eq('status', 'coletando').select('conversa_id');
    if (!travou || travou.length === 0) return nada('outra execução já respondeu');
    await falar(passo.texto);
    return jsonResponse({ ok: true, acao: 'perguntou', faltas: passo.faltas, problemas: passo.problemas });
  }

  // passo.tipo === 'criar'
  if (!telefone || !nomeCliente) {
    await salvarEstado({ status: 'humano', motivo: 'sem telefone ou nome utilizável' });
    await falar(TEXTO_PASSAR_PARA_EQUIPE);
    return jsonResponse({ ok: true, acao: 'passou_para_equipe', motivo: 'sem telefone ou nome' });
  }
  // reserva a criação ANTES de chamar a RPC (evita pedido duplicado se o webhook repetir)
  const { data: reservou } = await service.from('whatsapp_pedido_bot_estado')
    .update({ status: 'criado', pedido_criado_em: agora.toISOString(), motivo: 'criando pedido', updated_at: agora.toISOString() })
    .eq('conversa_id', conversa.id).eq('status', 'coletando').select('conversa_id');
  if (!reservou || reservou.length === 0) return nada('outra execução já está criando o pedido');

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  let taxa: number | null = null;
  let bairro: string | null = null;
  if (rascunho.entrega === 'entrega') {
    try {
      const r = await fetch(`${supabaseUrl}/functions/v1/calcular-taxa-entrega`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}`, apikey: serviceKey },
        body: JSON.stringify({ empresa_id: empresaId, endereco_destino: enderecoCompleto(rascunho) }),
        signal: AbortSignal.timeout(20000),
      });
      const d = await r.json().catch(() => null);
      if (d?.success && d.dentro_da_area) { taxa = Number(d.taxa) || 0; bairro = d.bairro || null; }
    } catch (e) { console.error('[pedido-por-conversa] erro ao calcular a taxa:', e); }
    if (taxa === null) {
      await salvarEstado({ status: 'humano', pedido_criado_em: null, motivo: 'entrega fora da área ou taxa não calculada' });
      await falar(TEXTO_FORA_DA_AREA);
      return jsonResponse({ ok: true, acao: 'passou_para_equipe', motivo: 'taxa' });
    }
  }

  const observacao = `${OBS_ROBO}${rascunho.observacao ? ` Observação do cliente: ${rascunho.observacao}` : ''}`.slice(0, 900);
  const { data: pedido, error: erroPedido } = await service.rpc('rpc_criar_pedido_cardapio', {
    p_empresa_id: empresaId,
    p_cliente_nome: nomeCliente,
    p_cliente_telefone: telefone,
    p_tipo_entrega: rascunho.entrega,
    p_endereco_entrega: rascunho.entrega === 'entrega' ? enderecoCompleto(rascunho) : null,
    p_observacao: observacao,
    p_itens: itensParaRpc(rascunho.itens),
    p_data_agendamento: dataAgendamentoISO(rascunho.data_hora),
    p_cupom_codigo: null,
    p_taxa_entrega: taxa ?? 0,
  });
  if (erroPedido || !pedido?.id) {
    const msg = String(erroPedido?.message || 'sem retorno');
    console.error('[pedido-por-conversa] erro ao criar o pedido:', msg);
    await salvarEstado({ status: 'humano', pedido_criado_em: null, motivo: `erro ao criar o pedido: ${msg}`.slice(0, 280) });
    await falar(/estoque|dispon/i.test(msg) ? TEXTO_SEM_ESTOQUE : TEXTO_PASSAR_PARA_EQUIPE);
    return jsonResponse({ ok: true, acao: 'passou_para_equipe', motivo: 'erro ao criar o pedido' });
  }

  if (rascunho.pagamento) {
    const { error: e } = await service.rpc('rpc_definir_pagamento_entrega', {
      p_pedido_id: pedido.id, p_tipo: rascunho.pagamento, p_troco_para: rascunho.troco_para, p_taxa_retorno_aplicada: false,
    });
    if (e) console.error('[pedido-por-conversa] erro ao gravar o pagamento:', e.message);
  }
  if (bairro) {
    const { error: e } = await service.rpc('rpc_atualizar_bairro_pedido_cardapio', { p_pedido_id: pedido.id, p_bairro: bairro });
    if (e) console.error('[pedido-por-conversa] erro ao gravar o bairro:', e.message);
  }
  await salvarEstado({ pedido_id: pedido.id, motivo: `pedido nº ${pedido.numero_pedido ?? '?'} criado (pendente)` });
  await falar(mensagemPedidoAnotado(pedido.numero_pedido ?? null));
  return jsonResponse({ ok: true, acao: 'criou_pedido', pedido_id: pedido.id, numero_pedido: pedido.numero_pedido ?? null });
}

// ---------- entrada ----------

async function tratar(req: Request) {
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) throw new ErroHttp(401, 'Não autenticado.');
  const corpo = await req.json().catch(() => ({}));
  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const jwt = authHeader.replace(/^Bearer\s+/i, '');

  if (corpo?.action === 'bot') {
    // Só o servidor (cardapio-whatsapp-bot) pode acionar o robô: exige a chave de serviço.
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    if (!jwt || jwt !== serviceKey) throw new ErroHttp(403, 'Ação restrita ao servidor.');
    return await tratarBot(createClient(supabaseUrl, serviceKey), corpo);
  }
  if (corpo?.action === 'extrair') return await tratarExtrair(req, corpo, authHeader);
  throw new ErroHttp(400, 'Ação desconhecida.');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return jsonResponse({ error: 'Método não permitido.' }, 405);
  try {
    return await tratar(req);
  } catch (e) {
    if (e instanceof ErroHttp) return jsonResponse({ ok: false, error: e.message }, e.status);
    console.error('[pedido-por-conversa] erro inesperado:', e);
    return jsonResponse({ ok: false, error: 'Erro interno inesperado.' }, 500);
  }
});
