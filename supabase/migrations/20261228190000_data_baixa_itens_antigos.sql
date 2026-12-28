-- Correção única (empresa Tô Coxinha): itens (movimentações) já baixados, de vendas
-- CONCILIADAS que já têm data de baixa, mas com a data do próprio item vazia.
--  * 465 itens em 117 vendas (R$ 23.766,93), de abril a dezembro/2026 (vendas de mercado, App e 99;
--    reabastecimentos faturados e vendas de mercado).
--  * data_baixa do item = data_baixa da venda (mesmo critério já usado nas outras
--    correções e nos fluxos de baixa do sistema).
--  * Só preenche data_baixa onde está vazia; nenhum outro campo é alterado.
--  * O estado anterior (data vazia) fica em backup_data_baixa_balcao.
--  * Aborta sem alterar nada se não achar exatamente 465 itens.

create table if not exists public.backup_data_baixa_balcao (
  tabela text not null,
  registro_id uuid not null,
  data_baixa_anterior timestamptz,
  alterado_em timestamptz not null default now(),
  primary key (tabela, registro_id)
);
alter table public.backup_data_baixa_balcao enable row level security;
revoke all on public.backup_data_baixa_balcao from anon, authenticated;

do $$
declare
  v_itens integer;
begin
  create temporary table _alvo on commit drop as
  select m.id as mov_id, v.data_baixa as nova_data
    from public.movimentacoes m
    join public.vendas v on v.id = m.venda_id
   where v.empresa_id = 'a56d65f1-be7e-4e0b-b7fa-912ef59ecf26'
     and v.status = 'CONCILIADO'
     and v.data_baixa is not null
     and m.financeiro_baixado is true
     and m.data_baixa is null;

  select count(*) into v_itens from _alvo;
  if v_itens <> 465 then
    raise exception 'Esperado 465 itens; encontrado %. Nada foi alterado.', v_itens;
  end if;

  insert into public.backup_data_baixa_balcao (tabela, registro_id, data_baixa_anterior)
  select 'movimentacoes', a.mov_id, null from _alvo a
  on conflict do nothing;

  update public.movimentacoes m set data_baixa = a.nova_data
    from _alvo a
   where m.id = a.mov_id and m.data_baixa is null;
end $$;

-- Para desfazer (não executar junto):
--   update public.movimentacoes m set data_baixa = b.data_baixa_anterior
--     from public.backup_data_baixa_balcao b
--    where b.tabela = 'movimentacoes' and b.registro_id = m.id
--      and b.alterado_em >= '<data/hora em que esta migration foi aplicada>';
