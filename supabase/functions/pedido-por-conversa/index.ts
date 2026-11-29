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
// Deploy: "Verify JWT" LIGADO. Secret: ANTHROPIC_API_KEY (opcional: PEDIDO_CONVERSA_MODELO).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';
import {
  extrairJson, horaBrasilia, montarCatalogoTexto, montarSistema, montarTranscricao, telefoneDoJid, validarRascunho,
  type ItemCatalogo,
} from './logica.ts';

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

async function tratar(req: Request) {
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) throw new ErroHttp(401, 'Não autenticado.');
  const corpo = await req.json().catch(() => ({}));
  if (corpo?.action !== 'extrair') throw new ErroHttp(400, 'Ação desconhecida.');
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

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) throw new ErroHttp(500, 'ANTHROPIC_API_KEY ausente no servidor.');

  const [{ data: mensagens }, { data: itensBrutos }, { data: categorias }] = await Promise.all([
    service.from('whatsapp_mensagens').select('from_me, tipo, conteudo, timestamp_mensagem').eq('conversa_id', conversaId)
      .order('timestamp_mensagem', { ascending: false }).limit(MAX_MENSAGENS),
    service.from('cardapio_itens')
      .select('id, nome, preco, categoria_id, produto_id, local_id, combo_quantidade_total, combo_modo, combo_permite_acima, quantidade_maxima, ordem')
      .eq('empresa_id', empresaId).eq('ativo', true).order('ordem').limit(300),
    service.from('cardapio_categorias').select('id, nome').eq('empresa_id', empresaId),
  ]);

  const transcricao = montarTranscricao((mensagens || []).slice().reverse());
  if (!transcricao) throw new ErroHttp(422, 'Esta conversa ainda não tem mensagens.');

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
  const catalogo: ItemCatalogo[] = (itensBrutos || [])
    .filter((i: any) => (i.combo_quantidade_total != null ? (opcoesPorItem.get(i.id)?.length || 0) > 0 : !!i.produto_id && !!i.local_id))
    .map((i: any) => ({
      id: i.id, nome: i.nome, categoria: nomeCategoria.get(i.categoria_id) || null, preco: Number(i.preco) || 0,
      combo_quantidade_total: i.combo_quantidade_total, combo_modo: i.combo_modo, combo_permite_acima: i.combo_permite_acima,
      quantidade_maxima: i.quantidade_maxima, opcoes: opcoesPorItem.get(i.id) || [],
    }));
  if (catalogo.length === 0) throw new ErroHttp(422, 'O cardápio não tem itens disponíveis para pedir.');

  // Dicas do cliente (se já comprou antes): nome e último endereço de entrega.
  const telefone = telefoneDoJid(String(conversa.telefone_jid || ''));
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

  const agora = new Date();
  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: MODELO, max_tokens: 2000, temperature: 0,
      system: montarSistema(montarCatalogoTexto(catalogo), horaBrasilia(agora), { nomeCadastrado, ultimoEndereco }),
      messages: [{ role: 'user', content: `<conversa>\n${transcricao}\n</conversa>` }],
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!resp.ok) {
    console.error('[pedido-por-conversa] erro da API:', resp.status, (await resp.text()).slice(0, 300));
    throw new ErroHttp(502, 'A IA não respondeu agora. Tente de novo em instantes.');
  }
  const dados = await resp.json();
  const saida = (dados?.content || []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
  const bruto = extrairJson(saida);
  if (!bruto) throw new ErroHttp(502, 'A IA devolveu uma resposta inválida. Tente de novo.');

  const rascunho = validarRascunho(bruto, catalogo, agora);
  return jsonResponse({ ok: true, rascunho, telefone, nome_cadastrado: nomeCadastrado });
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
