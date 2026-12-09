-- Pedidos Balcão: pagamento na hora (venda mista) com entrada no caixa.
-- O caixa soma as movimentações com caixa_id (calcular_resumo_vendas) e separa por forma de pagamento usando a venda.
-- Hoje o Pedidos Balcão não grava caixa_id, então a venda não aparecia no caixa. Esta função, numa transação só:
--   * confere que o caixa é da empresa, está aberto e é do usuário que está vendendo;
--   * valida as formas de pagamento (dinheiro, pix, cartao_debito, cartao_credito, transferencia) e que a soma cobre o total
--     da venda (só o dinheiro pode gerar troco; o troco sai do valor em dinheiro);
--   * grava forma de pagamento, pagamento recebido e baixa financeira na venda e em todas as movimentações da venda;
--   * liga todas as movimentações da venda ao caixa e ajusta o total_final delas, proporcionalmente, para que a soma
--     seja igual ao total da venda (desconto e taxa de entrega incluídos), como o PDV Rápido faz.
-- Não mexe no status do pedido nem em pedidos_cardapio.
--
-- Para desfazer: drop function public.rpc_receber_pagamento_pedido_balcao(uuid, uuid, jsonb);

create or replace function public.rpc_receber_pagamento_pedido_balcao(p_pedido_id uuid, p_caixa_id uuid, p_pagamentos jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_pedido record;
  v_venda record;
  v_caixa record;
  v_pag jsonb;
  v_metodo text;
  v_valor numeric;
  v_total numeric;
  v_pago numeric := 0;
  v_dinheiro numeric := 0;
  v_troco numeric := 0;
  v_resto_troco numeric := 0;
  v_aplicado numeric;
  v_corte numeric;
  v_detalhes jsonb := '[]'::jsonb;
  v_forma text;
  v_soma_mov numeric;
  v_n_mov integer;
  v_mov record;
  v_idx integer := 0;
  v_acumulado numeric := 0;
  v_novo numeric;
begin
  select * into v_pedido from pedidos_cardapio where id = p_pedido_id for update;
  if not found then
    raise exception 'Pedido não encontrado.';
  end if;

  perform public.exigir_empresa_do_usuario(v_pedido.empresa_id);

  if v_pedido.status in ('CANCELADO', 'ENTREGUE') then
    raise exception 'Pedido % não pode receber pagamento.', v_pedido.status;
  end if;
  if v_pedido.venda_id is null then
    raise exception 'Pedido sem venda vinculada.';
  end if;

  select * into v_venda from vendas where id = v_pedido.venda_id for update;
  if not found then
    raise exception 'Venda do pedido não encontrada.';
  end if;
  if v_venda.financeiro_baixado is true then
    raise exception 'O pagamento desse pedido já foi registrado.';
  end if;

  select * into v_caixa from caixas where id = p_caixa_id and empresa_id = v_pedido.empresa_id for share;
  if not found then
    raise exception 'Caixa não encontrado.';
  end if;
  if v_caixa.status is distinct from 'aberto' then
    raise exception 'O caixa não está aberto.';
  end if;
  if auth.uid() is not null and v_caixa.usuario_id is distinct from auth.uid() then
    raise exception 'Esse caixa pertence a outro usuário.';
  end if;

  v_total := round(coalesce(v_venda.total_final, 0), 2);
  if v_total <= 0 then
    raise exception 'Pedido sem valor a receber.';
  end if;

  if p_pagamentos is null or jsonb_typeof(p_pagamentos) <> 'array' or jsonb_array_length(p_pagamentos) = 0 then
    raise exception 'Informe a forma de pagamento.';
  end if;
  if jsonb_array_length(p_pagamentos) > 10 then
    raise exception 'Formas de pagamento demais (máximo 10).';
  end if;

  for v_pag in select * from jsonb_array_elements(p_pagamentos)
  loop
    if jsonb_typeof(v_pag) <> 'object' then
      raise exception 'Pagamento inválido.';
    end if;
    v_metodo := lower(coalesce(v_pag->>'method', ''));
    if v_metodo not in ('dinheiro', 'pix', 'cartao_debito', 'cartao_credito', 'transferencia') then
      raise exception 'Forma de pagamento inválida: %.', coalesce(nullif(v_metodo, ''), '(vazia)');
    end if;
    begin
      v_valor := round((v_pag->>'value')::numeric, 2);
    exception when others then
      raise exception 'Valor de pagamento inválido.';
    end;
    if v_valor is null or v_valor <= 0 or v_valor > 10000000 then
      raise exception 'Valor de pagamento inválido.';
    end if;
    v_pago := v_pago + v_valor;
    if v_metodo = 'dinheiro' then
      v_dinheiro := v_dinheiro + v_valor;
    end if;
  end loop;

  if v_pago < v_total then
    raise exception 'Pagamento incompleto: recebido %, total %.', v_pago, v_total;
  end if;
  v_troco := v_pago - v_total;
  if v_troco > v_dinheiro then
    raise exception 'Só o pagamento em dinheiro pode gerar troco.';
  end if;

  -- o que entra no caixa é o líquido: o troco sai das parcelas em dinheiro
  v_resto_troco := v_troco;
  for v_pag in select * from jsonb_array_elements(p_pagamentos)
  loop
    v_metodo := lower(v_pag->>'method');
    v_aplicado := round((v_pag->>'value')::numeric, 2);
    if v_metodo = 'dinheiro' and v_resto_troco > 0 then
      v_corte := least(v_aplicado, v_resto_troco);
      v_aplicado := v_aplicado - v_corte;
      v_resto_troco := v_resto_troco - v_corte;
    end if;
    if v_aplicado > 0 then
      v_detalhes := v_detalhes || jsonb_build_object('method', v_metodo, 'value', v_aplicado);
    end if;
  end loop;
  v_forma := case when jsonb_array_length(v_detalhes) = 1 then v_detalhes->0->>'method' else 'multiplo' end;

  select count(*), coalesce(sum(total_final), 0) into v_n_mov, v_soma_mov
    from movimentacoes where venda_id = v_venda.id and tipo in ('venda', 'venda_mercado', 'venda_unitario');
  if v_n_mov = 0 then
    raise exception 'A venda não tem itens.';
  end if;

  for v_mov in
    select id, total_final from movimentacoes
      where venda_id = v_venda.id and tipo in ('venda', 'venda_mercado', 'venda_unitario')
      order by id
  loop
    v_idx := v_idx + 1;
    if v_idx = v_n_mov or v_soma_mov = 0 then
      v_novo := case when v_soma_mov = 0 then coalesce(v_mov.total_final, 0) else v_total - v_acumulado end;
    else
      v_novo := round(coalesce(v_mov.total_final, 0) * v_total / v_soma_mov, 2);
    end if;
    v_acumulado := v_acumulado + v_novo;
    update movimentacoes set
      total_final = v_novo,
      caixa_id = p_caixa_id,
      forma_pagamento = v_forma,
      forma_pagamento_detalhes = v_detalhes,
      valor_recebido = v_pago,
      troco = case when v_troco > 0 then v_troco else null end,
      financeiro_baixado = true,
      data_baixa = now()
    where id = v_mov.id;
  end loop;

  update vendas set
    forma_pagamento = v_forma,
    forma_pagamento_detalhes = v_detalhes,
    financeiro_baixado = true,
    data_baixa = now()
  where id = v_venda.id;

  return jsonb_build_object('ok', true, 'total', v_total, 'recebido', v_pago, 'troco', v_troco, 'forma_pagamento', v_forma);
end;
$function$;

revoke all on function public.rpc_receber_pagamento_pedido_balcao(uuid, uuid, jsonb) from public, anon;
grant execute on function public.rpc_receber_pagamento_pedido_balcao(uuid, uuid, jsonb) to authenticated, service_role;
