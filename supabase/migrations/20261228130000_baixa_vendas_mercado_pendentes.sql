-- Correção única (empresa Tô Coxinha): dá baixa nas vendas de MERCADO que ficaram
-- PENDENTES, mas que já têm itens (movimentacoes) lançados.
--  * Mesmo padrão das baixas antigas: vendas.status = 'CONCILIADO',
--    financeiro_baixado = true, data_baixa = hoje. Forma de pagamento mantida.
--  * Nas movimentacoes só preenche data_baixa quando estava vazia (status e demais
--    campos ficam como estão).
--  * Vendas SEM itens (possíveis duplicadas) NÃO são tocadas.
--  * O estado anterior fica guardado nas tabelas backup_baixa_mercados_* para desfazer.

create table if not exists public.backup_baixa_mercados_vendas (
  venda_id uuid primary key,
  empresa_id uuid not null,
  status text,
  financeiro_baixado boolean,
  data_baixa timestamptz,
  forma_pagamento text,
  total_final numeric,
  cliente_referencia text,
  baixado_em timestamptz not null default now()
);
create table if not exists public.backup_baixa_mercados_movimentacoes (
  movimentacao_id uuid primary key,
  venda_id uuid not null,
  status text,
  financeiro_baixado boolean,
  data_baixa timestamptz,
  baixado_em timestamptz not null default now()
);
alter table public.backup_baixa_mercados_vendas enable row level security;
alter table public.backup_baixa_mercados_movimentacoes enable row level security;
revoke all on public.backup_baixa_mercados_vendas from anon, authenticated;
revoke all on public.backup_baixa_mercados_movimentacoes from anon, authenticated;

with alvo as (
  select v.id
    from public.vendas v
   where v.empresa_id = 'a56d65f1-be7e-4e0b-b7fa-912ef59ecf26'
     and v.canal_venda = 'MERCADO'
     and v.status = 'PENDENTE'
     and v.financeiro_baixado is not true
     and exists (select 1 from public.movimentacoes m where m.venda_id = v.id)
)
insert into public.backup_baixa_mercados_vendas
  (venda_id, empresa_id, status, financeiro_baixado, data_baixa, forma_pagamento, total_final, cliente_referencia)
select v.id, v.empresa_id, v.status, v.financeiro_baixado, v.data_baixa, v.forma_pagamento, v.total_final, v.cliente_referencia
  from public.vendas v join alvo a on a.id = v.id
on conflict (venda_id) do nothing;

insert into public.backup_baixa_mercados_movimentacoes (movimentacao_id, venda_id, status, financeiro_baixado, data_baixa)
select m.id, m.venda_id, m.status, m.financeiro_baixado, m.data_baixa
  from public.movimentacoes m
 where m.venda_id in (select venda_id from public.backup_baixa_mercados_vendas)
on conflict (movimentacao_id) do nothing;

update public.movimentacoes m set data_baixa = now()
 where m.venda_id in (select venda_id from public.backup_baixa_mercados_vendas)
   and m.data_baixa is null;

update public.vendas v set
  status = 'CONCILIADO',
  financeiro_baixado = true,
  data_baixa = now()
 where v.id in (select venda_id from public.backup_baixa_mercados_vendas)
   and v.status = 'PENDENTE'
   and v.financeiro_baixado is not true;

-- Para desfazer (não executar junto):
--   update public.vendas v set status = b.status, financeiro_baixado = b.financeiro_baixado,
--     data_baixa = b.data_baixa from public.backup_baixa_mercados_vendas b where b.venda_id = v.id;
--   update public.movimentacoes m set data_baixa = b.data_baixa
--     from public.backup_baixa_mercados_movimentacoes b where b.movimentacao_id = m.id;
