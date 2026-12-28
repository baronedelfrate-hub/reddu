-- Correção única (empresa Tô Coxinha): 12 pedidos de balcão entregues cuja VENDA já
-- estava baixada, mas cujos itens (movimentacoes) ficaram sem baixa.
-- Pedidos: 38, 43, 44, 47, 56, 58, 64, 73, 76, 100, 102, 105 (61 itens).
--  * Itens: financeiro_baixado = true; forma_pagamento "A combinar" passa a ser a
--    forma da venda; data_baixa recebe a da venda (quando a venda tem; senão fica vazia).
--  * Valores (total_final) NÃO são alterados.
--  * O pedido nº 42 fica de fora: tem itens de dois tipos (venda e venda_mercado) e
--    baixar os dois pode contar o valor duas vezes; precisa de conferência manual.
--  * O estado anterior fica em backup_baixa_itens_balcao_movimentacoes, para desfazer.
--  * Aborta sem alterar nada se não encontrar exatamente 61 itens.

create table if not exists public.backup_baixa_itens_balcao_movimentacoes (
  movimentacao_id uuid primary key,
  venda_id uuid not null,
  financeiro_baixado boolean,
  data_baixa timestamptz,
  forma_pagamento text,
  baixado_em timestamptz not null default now()
);
alter table public.backup_baixa_itens_balcao_movimentacoes enable row level security;
revoke all on public.backup_baixa_itens_balcao_movimentacoes from anon, authenticated;

do $$
declare
  v_n integer;
begin
  create temporary table _alvo on commit drop as
  select m.id as mov_id, v.id as venda_id, v.forma_pagamento as forma_venda, v.data_baixa as baixa_venda
    from public.pedidos_cardapio p
    join public.vendas v on v.id = p.venda_id
    join public.movimentacoes m on m.venda_id = v.id
   where p.empresa_id = 'a56d65f1-be7e-4e0b-b7fa-912ef59ecf26'
     and p.numero_pedido in (38, 43, 44, 47, 56, 58, 64, 73, 76, 100, 102, 105)
     and p.status = 'ENTREGUE'
     and v.financeiro_baixado is true
     and v.status is distinct from 'CANCELADO'
     and m.tipo = 'venda'
     and m.financeiro_baixado is not true;

  select count(*) into v_n from _alvo;
  if v_n <> 61 then
    raise exception 'Esperado 61 itens; encontrado %. Nada foi alterado.', v_n;
  end if;

  insert into public.backup_baixa_itens_balcao_movimentacoes
    (movimentacao_id, venda_id, financeiro_baixado, data_baixa, forma_pagamento)
  select m.id, m.venda_id, m.financeiro_baixado, m.data_baixa, m.forma_pagamento
    from public.movimentacoes m join _alvo a on a.mov_id = m.id
  on conflict (movimentacao_id) do nothing;

  update public.movimentacoes m set
    financeiro_baixado = true,
    data_baixa = coalesce(m.data_baixa, a.baixa_venda),
    forma_pagamento = case
      when lower(coalesce(m.forma_pagamento, 'a combinar')) in ('a combinar', 'nao_informado')
           and a.forma_venda is not null then a.forma_venda
      else m.forma_pagamento end
  from _alvo a
  where m.id = a.mov_id;
end $$;

-- Para desfazer (não executar junto):
--   update public.movimentacoes m set financeiro_baixado = b.financeiro_baixado,
--     data_baixa = b.data_baixa, forma_pagamento = b.forma_pagamento
--   from public.backup_baixa_itens_balcao_movimentacoes b where b.movimentacao_id = m.id;
