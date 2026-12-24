-- Pedidos online com pagamento não concluído (caso #109 da Tô Coxinha: cartão com erro, cliente refez no Pix,
-- a loja confirmou o cartão "à mão" sem ter recebido e o pedido foi para produção).
--
-- 1) Registra QUEM confirmou o pagamento manualmente (pedidos_cardapio.pagamento_confirmado_por).
--    Aplicado por patch na definição atual de rpc_aceitar_pedido_cardapio; falha sem alterar nada se o formato mudou.
-- 2) Cancela sozinho, a cada 10 minutos, pedidos online que ficaram sem pagamento:
--      - ainda PENDENTE, não aceitos pela loja, criados há mais de 30 min (e há menos de 7 dias);
--      - pagamento 'falhou', OU 'pendente' sem nenhuma cobrança/QR/link gerado (cartão que nunca foi enviado).
--    Pedidos com Pix/link já gerado e ainda "pendente" NÃO são cancelados aqui (podem ser pagos depois): continuam
--    com a loja. Faz o mesmo que rpc_cancelar_pedido_cardapio (devolve estoque, cancela a venda, ajusta o cliente).
--
-- Para desfazer: select cron.unschedule('cancelar-pedidos-online-nao-pagos');
--   drop function public.cancelar_pedidos_online_nao_pagos(integer);
--   alter table public.pedidos_cardapio drop column pagamento_confirmado_por;
--   e reaplicar a definição anterior de rpc_aceitar_pedido_cardapio (sem pagamento_confirmado_por).

-- 1) Quem confirmou
alter table public.pedidos_cardapio
  add column if not exists pagamento_confirmado_por uuid references public.usuarios(id) on delete set null;

do $mig$
declare
  v_oid oid := 'public.rpc_aceitar_pedido_cardapio(uuid,boolean,text)'::regprocedure;
  v_def text;
  v_novo text;
  v_ancora constant text := E'      ELSE pagamento_confirmado_manualmente END,\n';
begin
  v_def := pg_get_functiondef(v_oid);

  if position('pagamento_confirmado_por' in v_def) > 0 then
    raise notice 'Função já registra quem confirmou; nada a fazer.';
    return;
  end if;

  if (length(v_def) - length(replace(v_def, v_ancora, ''))) / length(v_ancora) <> 1 then
    raise exception 'Definição de rpc_aceitar_pedido_cardapio fora do formato esperado; nada foi alterado.';
  end if;

  v_novo := replace(v_def, v_ancora,
    v_ancora
    || E'    pagamento_confirmado_por = CASE\n'
    || E'      WHEN forma_pagamento_online IS NOT NULL AND status_pagamento <> ''pago'' THEN auth.uid()\n'
    || E'      ELSE pagamento_confirmado_por END,\n');

  execute v_novo;
end
$mig$;

-- 2) Cancelamento automático de pedidos online não pagos
create or replace function public.cancelar_pedidos_online_nao_pagos(p_minutos integer default 30)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_pedido record;
  v_item record;
  v_total integer := 0;
begin
  for v_pedido in
    select * from pedidos_cardapio
    where status = 'PENDENTE'
      and aceito_em is null
      and arquivado = false
      and forma_pagamento_online is not null
      and created_at < now() - make_interval(mins => p_minutos)
      and created_at > now() - interval '7 days'
      and (
        status_pagamento = 'falhou'
        or (
          status_pagamento = 'pendente'
          and cielo_payment_id is null
          and mercadopago_payment_id is null
          and infinitepay_link is null
          and infinitepay_transaction_nsu is null
          and cielo_link_id is null
          and cielo_link_url is null
        )
      )
    for update skip locked
  loop
    for v_item in select * from pedidos_cardapio_itens where pedido_id = v_pedido.id and lote_id is not null
    loop
      update lotes set quantidade = quantidade + v_item.quantidade where id = v_item.lote_id;

      insert into movimentacoes (
        tipo, empresa_id, produto_id, lote_id, local_origem_id, quantidade,
        valor_unitario, subtotal, total_final, canal_venda, cliente_referencia,
        tipo_item, status, financeiro_baixado, forma_pagamento, venda_id, observacao, data_movimentacao
      ) values (
        'devolucao', v_pedido.empresa_id, v_item.produto_id, v_item.lote_id, v_item.local_id, v_item.quantidade,
        v_item.preco_unitario, 0, 0, 'CARDAPIO_DIGITAL', v_pedido.cliente_nome,
        'NORMAL', 'FINALIZADO', false, null, v_pedido.venda_id, 'Estorno - pedido online não pago (cancelamento automático)', now()
      );
    end loop;

    update pedidos_cardapio set status = 'CANCELADO', updated_at = now() where id = v_pedido.id;

    update vendas
      set status = 'CANCELADO',
          financeiro_baixado = true,
          data_baixa = coalesce(data_baixa, now())
      where id = v_pedido.venda_id;

    update cardapio_clientes
      set total_pedidos = greatest(0, total_pedidos - 1),
          total_gasto = greatest(0, total_gasto - v_pedido.total)
      where empresa_id = v_pedido.empresa_id and telefone = v_pedido.cliente_telefone;

    insert into pedidos_cardapio_status_historico (pedido_id, status) values (v_pedido.id, 'CANCELADO');

    v_total := v_total + 1;
  end loop;

  return v_total;
end;
$function$;

revoke all on function public.cancelar_pedidos_online_nao_pagos(integer) from public, anon, authenticated;

select cron.unschedule('cancelar-pedidos-online-nao-pagos')
  where exists (select 1 from cron.job where jobname = 'cancelar-pedidos-online-nao-pagos');
select cron.schedule(
  'cancelar-pedidos-online-nao-pagos',
  '*/10 * * * *',
  $$ select public.cancelar_pedidos_online_nao_pagos(30); $$
);
