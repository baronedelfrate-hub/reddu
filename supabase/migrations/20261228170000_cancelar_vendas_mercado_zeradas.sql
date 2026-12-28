-- Correção única (empresa Tô Coxinha): cancela as 10 vendas de MERCADO que restaram
-- PENDENTES, sem nenhum item (movimentacoes), sem nota fiscal e sem vínculo com pedido
-- consignado ou de reabastecimento. No sistema aparecem zeradas e não podem ser baixadas.
--  * Mesmo padrão dos cancelamentos anteriores: status = 'CANCELADO' e
--    financeiro_baixado = true (saem da lista de pendentes).
--  * O estado anterior fica em backup_cancelamento_mercados_vendas (tabela já existente),
--    para desfazer.
--  * Aborta sem alterar nada se não encontrar exatamente 10 vendas (R$ 3.639,10).

do $$
declare
  v_n integer;
  v_total numeric;
begin
  create temporary table _alvo on commit drop as
  select v.id
    from public.vendas v
   where v.empresa_id = 'a56d65f1-be7e-4e0b-b7fa-912ef59ecf26'
     and v.canal_venda = 'MERCADO'
     and v.status = 'PENDENTE'
     and v.financeiro_baixado is not true
     and v.nfe_id is null and v.nfe_chave is null
     and not exists (select 1 from public.movimentacoes m where m.venda_id = v.id)
     and not exists (select 1 from public.pedidos_consignado_vendas pc where pc.venda_id = v.id)
     and not exists (select 1 from public.pedidos_reabastecimento_mercados r where r.venda_id = v.id)
     and left(v.id::text, 8) in (
       '25bff18c','dfec0656','3816607e','0e787c14','9d94221c',
       '4e6c84f3','06c4fcb0','f38e1ccb','8bc9361f','3acfbc25');

  select count(*), round(coalesce(sum(v.total_final), 0), 2) into v_n, v_total
    from public.vendas v join _alvo a on a.id = v.id;
  if v_n <> 10 or v_total <> 3639.10 then
    raise exception 'Esperado 10 vendas (R$ 3639,10); encontrado % (R$ %). Nada foi alterado.', v_n, v_total;
  end if;

  insert into public.backup_cancelamento_mercados_vendas
    (venda_id, empresa_id, status, financeiro_baixado, data_baixa, total_final, cliente_referencia, data_venda)
  select v.id, v.empresa_id, v.status, v.financeiro_baixado, v.data_baixa, v.total_final, v.cliente_referencia, v.data_venda
    from public.vendas v join _alvo a on a.id = v.id
  on conflict (venda_id) do nothing;

  update public.vendas v set status = 'CANCELADO', financeiro_baixado = true
   where v.id in (select id from _alvo);
end $$;

-- Para desfazer (não executar junto):
--   update public.vendas v set status = b.status, financeiro_baixado = b.financeiro_baixado,
--     data_baixa = b.data_baixa from public.backup_cancelamento_mercados_vendas b where b.venda_id = v.id;
