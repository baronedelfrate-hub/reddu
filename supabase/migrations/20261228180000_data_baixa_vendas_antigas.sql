-- Correção única (empresa Tô Coxinha): vendas antigas já baixadas (CONCILIADO,
-- financeiro_baixado = true) mas SEM data de baixa, o que as deixava de fora de
-- qualquer relatório filtrado por data de baixa.
--  * 150 vendas de abril/2026 (133 PDV + 17 App, R$ 6.272,83): a baixa acontece na hora
--    da venda; data_baixa = data_venda. Os 428 itens (movimentações) baixados sem data
--    recebem a mesma data da venda.
--  * 5 vendas de mercado de setembro/2026: data_baixa = momento em que os itens foram
--    baixados (as movimentações já têm essa data).
--  * Só preenche data_baixa onde está vazia; nenhum outro campo é alterado.
--  * As vendas CANCELADAS de mercado não entram (cancelada não tem baixa).
--  * O estado anterior (data vazia) fica em backup_data_baixa_balcao.
--  * Aborta sem alterar nada se não achar exatamente 150 vendas + 5 vendas + 428 itens.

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
  v_abril integer;
  v_mercado integer;
  v_itens integer;
begin
  create temporary table _alvo on commit drop as
  select v.id as venda_id,
         v.canal_venda,
         case when v.canal_venda = 'MERCADO'
              then (select min(m.data_baixa) from public.movimentacoes m where m.venda_id = v.id)
              else v.data_venda end as nova_data
    from public.vendas v
   where v.empresa_id = 'a56d65f1-be7e-4e0b-b7fa-912ef59ecf26'
     and v.status = 'CONCILIADO'
     and v.financeiro_baixado is true
     and v.data_baixa is null;

  select count(*) into v_abril   from _alvo where canal_venda <> 'MERCADO';
  select count(*) into v_mercado from _alvo where canal_venda = 'MERCADO';
  select count(*) into v_itens
    from public.movimentacoes m join _alvo a on a.venda_id = m.venda_id
   where a.canal_venda <> 'MERCADO' and m.financeiro_baixado is true and m.data_baixa is null;

  if v_abril <> 150 or v_mercado <> 5 or v_itens <> 428
     or exists (select 1 from _alvo where nova_data is null) then
    raise exception 'Esperado 150 + 5 vendas e 428 itens; encontrado %, % e %. Nada foi alterado.',
      v_abril, v_mercado, v_itens;
  end if;

  insert into public.backup_data_baixa_balcao (tabela, registro_id, data_baixa_anterior)
  select 'vendas', v.id, v.data_baixa from public.vendas v join _alvo a on a.venda_id = v.id
  on conflict do nothing;
  insert into public.backup_data_baixa_balcao (tabela, registro_id, data_baixa_anterior)
  select 'movimentacoes', m.id, m.data_baixa
    from public.movimentacoes m join _alvo a on a.venda_id = m.venda_id
   where a.canal_venda <> 'MERCADO' and m.financeiro_baixado is true and m.data_baixa is null
  on conflict do nothing;

  update public.vendas v set data_baixa = a.nova_data
    from _alvo a where v.id = a.venda_id and v.data_baixa is null;
  update public.movimentacoes m set data_baixa = a.nova_data
    from _alvo a
   where m.venda_id = a.venda_id and a.canal_venda <> 'MERCADO'
     and m.financeiro_baixado is true and m.data_baixa is null;
end $$;

-- Para desfazer (não executar junto):
--   update public.vendas v set data_baixa = b.data_baixa_anterior
--     from public.backup_data_baixa_balcao b where b.tabela = 'vendas' and b.registro_id = v.id;
--   update public.movimentacoes m set data_baixa = b.data_baixa_anterior
--     from public.backup_data_baixa_balcao b where b.tabela = 'movimentacoes' and b.registro_id = m.id;
