-- Pedidos Balcão: venda mista (encomenda + congelados/bandejas com lote escolhido).
-- A função cria o pedido como hoje (rpc_criar_pedido_cardapio, sem alteração) e, em seguida, esta função
-- acrescenta os itens congelados ao MESMO pedido e à MESMA venda, numa transação só:
--   * trava cada lote escolhido e confere saldo, lote ativo/liberado para o PDV e não devolvido;
--   * dá baixa no lote e registra a movimentação 'venda_mercado' ligada à venda do pedido (entra nos relatórios);
--   * grava o item em pedidos_cardapio_itens (com lote_id), de modo que o cancelamento do pedido devolve o estoque;
--   * soma o valor ao total do pedido, da venda e do cliente.
-- O preço vem do cadastro do produto (bandeja: preco_bandeja; demais: preco_unitario), nunca do navegador.
-- Se qualquer item falhar, nada é gravado.
--
-- Para desfazer: drop function public.rpc_adicionar_congelados_pedido(uuid, jsonb);

create or replace function public.rpc_adicionar_congelados_pedido(p_pedido_id uuid, p_itens jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_pedido record;
  v_venda record;
  v_item jsonb;
  v_lote record;
  v_prod record;
  v_qtd_num numeric;
  v_qtd integer;
  v_preco numeric;
  v_subtotal numeric;
  v_total_add numeric := 0;
  v_resumo jsonb := '[]'::jsonb;
begin
  select * into v_pedido from pedidos_cardapio where id = p_pedido_id for update;
  if not found then
    raise exception 'Pedido não encontrado.';
  end if;

  perform public.exigir_empresa_do_usuario(v_pedido.empresa_id);

  if v_pedido.status in ('CANCELADO', 'ENTREGUE') then
    raise exception 'Pedido % não pode receber itens.', v_pedido.status;
  end if;
  if v_pedido.venda_id is null then
    raise exception 'Pedido sem venda vinculada.';
  end if;

  select * into v_venda from vendas where id = v_pedido.venda_id for update;
  if not found then
    raise exception 'Venda do pedido não encontrada.';
  end if;
  if v_venda.financeiro_baixado is true then
    raise exception 'O pagamento desse pedido já foi registrado; não dá para incluir itens.';
  end if;

  if p_itens is null or jsonb_typeof(p_itens) <> 'array' or jsonb_array_length(p_itens) = 0 then
    raise exception 'Informe ao menos um item congelado.';
  end if;
  if jsonb_array_length(p_itens) > 50 then
    raise exception 'Itens demais em um pedido (máximo 50).';
  end if;

  for v_item in select * from jsonb_array_elements(p_itens)
  loop
    if jsonb_typeof(v_item) <> 'object' or coalesce(v_item->>'lote_id', '') !~ '^[0-9a-fA-F-]{36}$' then
      raise exception 'Item inválido: informe o lote.';
    end if;
    begin
      v_qtd_num := (v_item->>'quantidade')::numeric;
    exception when others then
      raise exception 'Quantidade inválida.';
    end;
    if v_qtd_num is null or v_qtd_num <= 0 or v_qtd_num <> trunc(v_qtd_num) or v_qtd_num > 100000 then
      raise exception 'Quantidade inválida: use um número inteiro maior que zero.';
    end if;
    v_qtd := v_qtd_num::integer;

    select * into v_lote from lotes
      where id = (v_item->>'lote_id')::uuid and empresa_id = v_pedido.empresa_id
      for update;
    if not found then
      raise exception 'Lote não encontrado.';
    end if;
    if v_lote.ativo is not true or v_lote.lote_devolvido is true or v_lote.liberado_pdv is not true then
      raise exception 'O lote % não está disponível para venda.', v_lote.numero_lote;
    end if;
    if v_lote.quantidade < v_qtd then
      raise exception 'Estoque insuficiente no lote %. Disponível: %, solicitado: %.', v_lote.numero_lote, v_lote.quantidade, v_qtd;
    end if;

    select nome, preco_unitario, preco_bandeja into v_prod from produtos where id = v_lote.produto_id;
    if not found then
      raise exception 'Produto do lote % não encontrado.', v_lote.numero_lote;
    end if;
    if v_lote.tipo_lote = 'bandeja' then
      v_preco := round(coalesce(v_prod.preco_bandeja, 0), 2);
    else
      v_preco := round(coalesce(v_prod.preco_unitario, 0), 3);
    end if;
    if v_preco <= 0 then
      raise exception 'O produto "%" está sem preço cadastrado.', v_prod.nome;
    end if;
    v_subtotal := round(v_qtd * v_preco, 2);

    update lotes set quantidade = quantidade - v_qtd where id = v_lote.id;

    insert into movimentacoes (
      tipo, empresa_id, produto_id, lote_id, local_origem_id, quantidade,
      valor_unitario, subtotal, total_final, canal_venda, cliente_referencia,
      tipo_item, status, financeiro_baixado, forma_pagamento, venda_id, tipo_lote, data_movimentacao
    ) values (
      'venda_mercado', v_pedido.empresa_id, v_lote.produto_id, v_lote.id, v_lote.local_id, v_qtd,
      v_preco, v_subtotal, v_subtotal, v_venda.canal_venda, v_pedido.cliente_nome,
      'NORMAL', 'FINALIZADO', false, 'A combinar', v_venda.id, v_lote.tipo_lote, now()
    );

    insert into pedidos_cardapio_itens (
      pedido_id, cardapio_item_id, produto_id, local_id, lote_id, nome_item, quantidade, preco_unitario, subtotal
    ) values (
      v_pedido.id, null, v_lote.produto_id, v_lote.local_id, v_lote.id, v_prod.nome, v_qtd, v_preco, v_subtotal
    );

    v_total_add := v_total_add + v_subtotal;
    v_resumo := v_resumo || jsonb_build_object(
      'lote_id', v_lote.id, 'produto_id', v_lote.produto_id, 'nome', v_prod.nome,
      'numero_lote', v_lote.numero_lote, 'quantidade', v_qtd, 'preco_unitario', v_preco, 'subtotal', v_subtotal
    );
  end loop;

  update pedidos_cardapio set total = coalesce(total, 0) + v_total_add, updated_at = now() where id = v_pedido.id;
  update vendas set total_final = coalesce(total_final, 0) + v_total_add where id = v_venda.id;
  update cardapio_clientes set total_gasto = coalesce(total_gasto, 0) + v_total_add
    where empresa_id = v_pedido.empresa_id and telefone = v_pedido.cliente_telefone;

  return jsonb_build_object(
    'ok', true,
    'total_adicionado', v_total_add,
    'total_pedido', coalesce(v_pedido.total, 0) + v_total_add,
    'itens', v_resumo
  );
end;
$function$;

revoke all on function public.rpc_adicionar_congelados_pedido(uuid, jsonb) from public, anon;
grant execute on function public.rpc_adicionar_congelados_pedido(uuid, jsonb) to authenticated, service_role;
