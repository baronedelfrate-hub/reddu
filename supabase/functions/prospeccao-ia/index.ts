// supabase/functions/prospeccao-ia/index.ts
//
// Assistente comercial de prospecção (Fase 1: com o dono no controle).
// O dono registra a resposta que o estabelecimento mandou; a função entende a intenção, move o
// prospecto no funil e SUGERE a próxima mensagem. Nada é enviado automaticamente por aqui.
//
// Segurança:
//   - Exige usuário logado e usa a empresa DELE; só mexe em prospectos dessa empresa.
//   - A IA só recebe o catálogo/condições que o dono cadastrou; valores fora do cadastro são descartados.
//   - Desconto e condição especial nunca são respondidos pela IA: encaminha ao dono.
//   - Pedido de "não receber mais" marca o prospecto como "não contatar" sem chamar a IA.
//
// Ação (body): { action: 'analisar', prospecto_id, mensagem }
//   -> { intencao, etapa, etapa_anterior, precisa_humano, motivo, resposta }
//
// Deploy: "Verify JWT" LIGADO. Secret: ANTHROPIC_API_KEY.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import { registrarUsoClaude, checarErroClaude } from '../_shared/claude_uso.ts';
import {
  aplicarProtecoes, classificarRegra, etapaAvanca, extrairDecisao, montarSistema,
  RESPOSTA_NAO_CONTATAR, RESPOSTA_SEM_INTERESSE, ETAPA_POR_INTENCAO, type Contexto, type Etapa,
} from './logica.ts';

const MODELO = 'claude-haiku-4-5-20251001';
const LIMITE_MENSAGENS_24H = 40;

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

async function tratar(req: Request) {
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) throw new ErroHttp(401, 'Não autenticado.');
  const corpo = await req.json().catch(() => ({}));
  if (corpo?.action !== 'analisar') throw new ErroHttp(400, 'Ação desconhecida.');

  const prospectoId = String(corpo?.prospecto_id || '');
  const mensagem = String(corpo?.mensagem ?? '').trim().slice(0, 2000);
  if (!/^[0-9a-f-]{36}$/i.test(prospectoId)) throw new ErroHttp(400, 'Informe o prospecto.');
  if (!mensagem) throw new ErroHttp(400, 'Cole a mensagem que o estabelecimento enviou.');

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const jwt = authHeader.replace(/^Bearer\s+/i, '');
  const userClient = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: authHeader } } });
  const { data: userData, error: userError } = await userClient.auth.getUser(jwt);
  if (userError || !userData?.user) throw new ErroHttp(401, 'Sessão inválida. Entre novamente.');
  const { data: usuario } = await userClient.from('usuarios').select('empresa_id').eq('id', userData.user.id).maybeSingle();
  if (!usuario?.empresa_id) throw new ErroHttp(403, 'Usuário sem empresa vinculada.');
  const empresaId = usuario.empresa_id as string;

  const service = createClient(supabaseUrl, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: prospecto } = await service.from('prospectos').select('id, empresa_id, nome, etapa, opt_out')
    .eq('id', prospectoId).eq('empresa_id', empresaId).maybeSingle();
  if (!prospecto) throw new ErroHttp(404, 'Prospecto não encontrado.');

  // Limite diário de análises por prospecto (evita gasto por engano ou abuso).
  const desde = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { count } = await service.from('prospeccao_mensagens').select('id', { count: 'exact', head: true })
    .eq('prospecto_id', prospectoId).eq('direcao', 'recebida').gte('created_at', desde);
  if ((count ?? 0) >= LIMITE_MENSAGENS_24H) throw new ErroHttp(429, 'Muitas mensagens deste contato hoje. Continue pelo WhatsApp.');

  const { data: cfg } = await service.from('prospeccao_config').select('*').eq('empresa_id', empresaId).maybeSingle();
  if (cfg && cfg.ativa === false) throw new ErroHttp(400, 'O assistente de prospecção está desligado nas configurações.');

  const agora = new Date().toISOString();
  const { data: recebida, error: erroMsg } = await service.from('prospeccao_mensagens')
    .insert({ empresa_id: empresaId, prospecto_id: prospectoId, direcao: 'recebida', conteudo: mensagem, origem: 'manual' }).select('id').single();
  if (erroMsg) throw new ErroHttp(500, 'Não foi possível registrar a mensagem.');

  let intencao; let resposta = ''; let precisaHumano = false; let motivo = '';
  const regra = classificarRegra(mensagem);

  if (regra) {
    intencao = regra;
    resposta = regra === 'nao_contatar' ? RESPOSTA_NAO_CONTATAR : RESPOSTA_SEM_INTERESSE;
    motivo = regra === 'nao_contatar' ? 'pediu para não receber mais mensagens' : '';
  } else {
    const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
    if (!apiKey) throw new ErroHttp(500, 'ANTHROPIC_API_KEY ausente no servidor.');
    const [{ data: produtos }, { data: empresa }, { data: hist }] = await Promise.all([
      service.from('prospeccao_produtos').select('nome, descricao, preco_revenda').eq('empresa_id', empresaId).eq('ativo', true).order('ordem').limit(60),
      service.from('empresas').select('nome').eq('id', empresaId).maybeSingle(),
      service.from('prospeccao_mensagens').select('direcao, conteudo').eq('prospecto_id', prospectoId).in('direcao', ['enviada', 'recebida'])
        .order('created_at', { ascending: false }).limit(12),
    ]);
    const ctx: Contexto = {
      empresaNome: empresa?.nome || 'Tô Coxinha',
      produtos: (produtos || []).map((p: any) => ({ nome: p.nome, descricao: p.descricao, preco_revenda: p.preco_revenda == null ? null : Number(p.preco_revenda) })),
      condicoesRevenda: cfg?.condicoes_revenda, condicoesParceiro: cfg?.condicoes_parceiro, faq: cfg?.faq, regrasExtras: cfg?.regras_extras, catalogoUrl: cfg?.catalogo_url,
    };

    // Histórico em ordem cronológica; a última (esta) mensagem vai embrulhada como dado.
    const anteriores = (hist || []).slice().reverse().filter((m: any) => m.conteudo !== mensagem || m.direcao !== 'recebida');
    const messages: { role: 'user' | 'assistant'; content: string }[] = [];
    for (const m of anteriores) {
      const role = m.direcao === 'enviada' ? 'assistant' : 'user';
      const conteudo = role === 'user' ? `<mensagem_do_estabelecimento>${m.conteudo}</mensagem_do_estabelecimento>` : m.conteudo;
      if (messages.length > 0 && messages[messages.length - 1].role === role) messages[messages.length - 1].content += `\n${conteudo}`;
      else messages.push({ role, content: conteudo });
    }
    const atual = `<mensagem_do_estabelecimento>${mensagem}</mensagem_do_estabelecimento>`;
    if (messages.length > 0 && messages[messages.length - 1].role === 'user') messages[messages.length - 1].content += `\n${atual}`;
    else messages.push({ role: 'user', content: atual });
    if (messages[0].role !== 'user') messages.shift();

    const resp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODELO, max_tokens: 500, temperature: 0.2, system: montarSistema(ctx), messages }),
      signal: AbortSignal.timeout(20000),
    });
    if (!resp.ok) {
      const corpoErro = await resp.text();
      console.error('[prospeccao-ia] erro da API:', resp.status, corpoErro.slice(0, 300));
      await checarErroClaude(resp.status, corpoErro);
      throw new ErroHttp(502, 'A IA não respondeu agora. Tente de novo em instantes.');
    }
    const dados = await resp.json();
    await registrarUsoClaude('prospeccao-ia', MODELO, dados?.usage);
    const saida = (dados?.content || []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
    const decisao = extrairDecisao(saida);
    if (!decisao) throw new ErroHttp(502, 'A IA devolveu uma resposta inválida. Tente de novo.');
    const final = aplicarProtecoes(decisao, ctx);
    intencao = final.intencao; resposta = final.resposta; precisaHumano = final.precisa_humano; motivo = final.motivo;
  }

  const etapaAnterior = prospecto.etapa as Etapa;
  const etapa = etapaAvanca(etapaAnterior, ETAPA_POR_INTENCAO[intencao]);
  const terminal = etapa === 'sem_interesse' || etapa === 'nao_contatar';

  await service.from('prospeccao_mensagens').update({ intencao }).eq('id', recebida.id);
  if (resposta) {
    await service.from('prospeccao_mensagens').insert({ empresa_id: empresaId, prospecto_id: prospectoId, direcao: 'sugerida', conteudo: resposta, origem: 'ia', intencao });
  }
  await service.from('prospectos').update({
    etapa, ultima_intencao: intencao, ultima_resposta_em: agora, updated_at: agora,
    precisa_retorno: !terminal, ...(intencao === 'nao_contatar' ? { opt_out: true } : {}),
  }).eq('id', prospectoId).eq('empresa_id', empresaId);

  return jsonResponse({ ok: true, intencao, etapa, etapa_anterior: etapaAnterior, precisa_humano: precisaHumano, motivo, resposta });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return jsonResponse({ error: 'Método não permitido.' }, 405);
  try {
    return await tratar(req);
  } catch (e) {
    if (e instanceof ErroHttp) return jsonResponse({ ok: false, error: e.message }, e.status);
    console.error('[prospeccao-ia] erro inesperado:', e);
    return jsonResponse({ ok: false, error: 'Erro interno inesperado.' }, 500);
  }
});
