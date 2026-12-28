-- Regra: ao marcar o pedido do cardápio como ENTREGUE, a venda recebe baixa no
-- financeiro (vendas + movimentacoes), com data_baixa = agora.
--  * Pedido online (Pix/cartão) com pagamento ainda não confirmado NÃO recebe baixa.
--  * Venda cancelada ou já baixada não é alterada.
--  * Se a forma de pagamento da venda ainda está "A combinar" (ou vazia) e o pedido
--    tem a forma informada (pix/dinheiro/cartao), a forma é preenchida.
create or replace function public.rpc_atualizar_status_pedido_cardapio(p_pedido_id uuid, p_novo_status text)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_pedido record;
  v_venda record;
  v_forma text;
begin
  if p_novo_status not in ('PENDENTE', 'CONFIRMADO', 'EM_PREPARO', 'PRONTO', 'ENTREGUE', 'CANCELADO') then
    raise exception 'Status inválido.';
  end if;

  select * into v_pedido from pedidos_cardapio where id = p_pedido_id for update;
  if not found then
    raise exception 'Pedido não encontrado.';
  end if;

  if not exists (select 1 from usuarios where id = auth.uid() and empresa_id = v_pedido.empresa_id) then
    raise exception 'Não autorizado.';
  end if;

  if p_novo_status in ('CONFIRMADO', 'EM_PREPARO', 'PRONTO', 'ENTREGUE') and not v_pedido.estoque_baixado then
    perform public.cardapio_baixar_estoque_pedido(p_pedido_id);
  end if;

  update pedidos_cardapio set status = p_novo_status, updated_at = now() where id = p_pedido_id;

  insert into pedidos_cardapio_status_historico (pedido_id, status) values (p_pedido_id, p_novo_status);

  -- Baixa financeira ao entregar
  if p_novo_status = 'ENTREGUE'
     and v_pedido.venda_id is not null
     and not (v_pedido.forma_pagamento_online is not null and v_pedido.status_pagamento is distinct from 'pago')
  then
    select * into v_venda from vendas where id = v_pedido.venda_id for update;
    if found and v_venda.financeiro_baixado is not true and v_venda.status is distinct from 'CANCELADO' then
      v_forma := case lower(coalesce(v_pedido.forma_pagamento_online, v_pedido.pagamento_entrega_tipo, ''))
        when 'pix' then 'pix'
        when 'dinheiro' then 'dinheiro'
        when 'cartao' then 'cartao'
        else null end;

      update vendas set
        financeiro_baixado = true,
        data_baixa = now(),
        forma_pagamento = case
          when v_forma is not null and lower(coalesce(forma_pagamento, 'a combinar')) in ('a combinar', 'nao_informado') then v_forma
          else forma_pagamento end
      where id = v_venda.id;

      update movimentacoes set
        financeiro_baixado = true,
        data_baixa = now()
      where venda_id = v_venda.id and financeiro_baixado is not true;
    end if;
  end if;
end;
$function$;
