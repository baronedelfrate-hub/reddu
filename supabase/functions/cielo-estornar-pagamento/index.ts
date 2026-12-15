// supabase/functions/cielo-estornar-pagamento/index.ts
//
// Estorno (total ou parcial) de um Pix do cardápio pago pela Cielo. Só administrador.
// body: { pedido_id, valor? }  (valor em reais; vazio = o que ainda não foi estornado)
//
// Segurança: exige usuário logado e admin; só mexe em pedidos da empresa dele; só Pix com
// pagamento confirmado; consulta a Cielo antes; trava contra clique duplo; nunca devolve mais
// que o valor pago. Deploy com "Verify JWT" LIGADO.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

const API_COMANDO = {
  sandbox: 'https://apisandbox.cieloecommerce.cielo.com.br',
  producao: 'https://api.cieloecommerce.cielo.com.br',
};
const API_CONSULTA = {
  sandbox: 'https://apiquerysandbox.cieloecommerce.cielo.com.br',
  producao: 'https://apiquery.cieloecommerce.cielo.com.br',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const centavos = (v: number) => Math.round(v * 100);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  try {
    const auth = req.headers.get('Authorization') ?? '';
    const jwt = auth.replace(/^Bearer\s+/i, '');
    if (!jwt) return jsonResponse({ error: 'Não autenticado.' }, 401);

    const url = Deno.env.get('SUPABASE_URL') ?? '';
    const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY') ?? '', { global: { headers: { Authorization: auth } } });
    const { data: userData, error: userError } = await userClient.auth.getUser(jwt);
    if (userError || !userData?.user) return jsonResponse({ error: 'Sessão inválida.' }, 401);
    const { data: usuario } = await userClient.from('usuarios').select('empresa_id, perfil').eq('id', userData.user.id).maybeSingle();
    if (!usuario?.empresa_id) return jsonResponse({ error: 'Usuário sem empresa.' }, 403);
    if (usuario.perfil !== 'admin') return jsonResponse({ error: 'Só o administrador pode estornar pagamentos.' }, 403);

    const body = await req.json().catch(() => ({}));
    const pedidoId = String(body?.pedido_id ?? '');
    if (!UUID.test(pedidoId)) return jsonResponse({ error: 'Pedido inválido.' }, 400);

    const svc = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
    const { data: pedido } = await svc
      .from('pedidos_cardapio')
      .select('id, empresa_id, numero_pedido, total, status_pagamento, forma_pagamento_online, cielo_payment_id, estornado_valor, estorno_iniciado_em')
      .eq('id', pedidoId)
      .eq('empresa_id', usuario.empresa_id)
      .maybeSingle();
    if (!pedido) return jsonResponse({ error: 'Pedido não encontrado.' }, 404);
    if (pedido.forma_pagamento_online !== 'pix' || !pedido.cielo_payment_id) {
      return jsonResponse({ error: 'Só dá para estornar por aqui pedidos pagos por Pix pela Cielo.' }, 400);
    }
    if (pedido.status_pagamento === 'estornado') return jsonResponse({ error: 'Este pagamento já foi estornado.' }, 409);
    if (pedido.status_pagamento !== 'pago') {
      return jsonResponse({
        error: 'O sistema não tem este pagamento como pago. Se o dinheiro entrou, faça o estorno pelo painel da Cielo.',
      }, 409);
    }

    const total = Number(pedido.total) || 0;
    const jaEstornado = Number(pedido.estornado_valor) || 0;
    const restante = Math.round((total - jaEstornado) * 100) / 100;
    if (restante <= 0) return jsonResponse({ error: 'Não há valor a estornar.' }, 409);
    const valor = body?.valor === undefined || body?.valor === null || body?.valor === ''
      ? restante : Math.round(Number(String(body.valor).replace(',', '.')) * 100) / 100;
    if (!Number.isFinite(valor) || valor <= 0) return jsonResponse({ error: 'Valor inválido.' }, 400);
    if (valor > restante + 0.001) return jsonResponse({ error: `O valor passa do que pode ser estornado (R$ ${restante.toFixed(2).replace('.', ',')}).` }, 400);

    const { data: config } = await svc
      .from('cardapio_pagamento_config')
      .select('ambiente, merchant_id, merchant_key, provider')
      .eq('empresa_id', pedido.empresa_id)
      .maybeSingle();
    if (!config?.merchant_id || !config?.merchant_key || config.provider !== 'cielo') {
      return jsonResponse({ error: 'A Cielo não está configurada.' }, 400);
    }
    const headers = { MerchantId: config.merchant_id, MerchantKey: config.merchant_key, 'Content-Type': 'application/json' };

    // Trava contra clique duplo: só um estorno em andamento (janela de 2 min).
    const limite = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    const { data: trava } = await svc
      .from('pedidos_cardapio')
      .update({ estorno_iniciado_em: new Date().toISOString() })
      .eq('id', pedido.id)
      .or(`estorno_iniciado_em.is.null,estorno_iniciado_em.lt.${limite}`)
      .select('id');
    if (!trava?.length) return jsonResponse({ error: 'Já há um estorno em andamento para este pedido. Aguarde um instante.' }, 409);

    const liberar = () => svc.from('pedidos_cardapio').update({ estorno_iniciado_em: null }).eq('id', pedido.id);

    // Confere na Cielo que o pagamento está de fato confirmado.
    const consulta = await fetch(`${API_CONSULTA[config.ambiente as 'sandbox' | 'producao'] || API_CONSULTA.sandbox}/1/sales/${pedido.cielo_payment_id}`, { headers });
    const dadosConsulta = await consulta.json().catch(() => null);
    const statusCielo = dadosConsulta?.Payment?.Status;
    if (!consulta.ok || statusCielo === undefined) {
      await liberar();
      return jsonResponse({ error: 'Não consegui consultar a Cielo agora. Tente de novo em instantes.' }, 502);
    }
    if (statusCielo !== 2) {
      await liberar();
      return jsonResponse({
        error: statusCielo === 11 || statusCielo === 10
          ? 'A Cielo já mostra este pagamento como estornado/cancelado.'
          : 'A Cielo ainda não mostra este pagamento como confirmado; não dá para estornar agora.',
      }, 409);
    }

    const resp = await fetch(
      `${API_COMANDO[config.ambiente as 'sandbox' | 'producao'] || API_COMANDO.sandbox}/1/sales/${pedido.cielo_payment_id}/void?amount=${centavos(valor)}`,
      { method: 'PUT', headers },
    );
    const dados = await resp.json().catch(() => null);
    const statusVoid = dados?.Status;
    const ok = resp.ok && (statusVoid === 10 || statusVoid === 11 || dados?.ReasonCode === 0);
    if (!ok) {
      console.error('[cielo-estornar-pagamento] falha:', resp.status, JSON.stringify(dados));
      await liberar();
      const msgBruta = String(
        Array.isArray(dados) ? dados[0]?.Message : (dados?.ProviderReturnMessage || dados?.ReturnMessage || dados?.ReasonMessage) ?? '',
      );
      if (/insufficient balance/i.test(msgBruta)) {
        return jsonResponse({
          error: 'A Cielo recusou o estorno: não há saldo na conta Cielo para devolver (as vendas vão direto para o banco). Para estornar, a Cielo orienta pagar um boleto no mesmo valor da venda para criar saldo; depois, tente de novo.',
        }, 422);
      }
      return jsonResponse({ error: `A Cielo não aceitou o estorno${msgBruta ? ` (${msgBruta})` : ''}. Se persistir, faça pelo painel da Cielo.` }, 422);
    }

    const novoTotalEstornado = Math.round((jaEstornado + valor) * 100) / 100;
    const completo = novoTotalEstornado >= total - 0.001;
    await svc.from('pedidos_cardapio').update({
      estornado_valor: novoTotalEstornado,
      estornado_em: new Date().toISOString(),
      estornado_por: userData.user.id,
      estorno_iniciado_em: null,
      ...(completo ? { status_pagamento: 'estornado' } : {}),
    }).eq('id', pedido.id);

    return jsonResponse({ ok: true, valor, estornado_total: novoTotalEstornado, completo });
  } catch (e) {
    console.error('[cielo-estornar-pagamento]', e);
    return jsonResponse({ error: 'Erro inesperado ao estornar.' }, 500);
  }
});
