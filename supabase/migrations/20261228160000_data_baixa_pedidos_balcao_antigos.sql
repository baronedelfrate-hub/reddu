-- Correção única (empresa Tô Coxinha): 12 pedidos de balcão entregues cuja venda e
-- itens estavam baixados SEM data de baixa. A data passa a ser o momento em que o
-- pedido foi marcado como ENTREGUE (histórico de status), o mesmo critério usado nas
-- outras correções.
-- Pedidos: 38, 43, 44, 47, 56, 58, 64, 73, 76, 100, 102, 105 (12 vendas, 61 itens).
--  * Só preenche data_baixa onde está vazia; nenhum outro campo é alterado.
--  * O estado anterior (data vazia) fica em backup_data_baixa_balcao.
--  * Aborta sem alterar nada se não achar exatamente 12 vendas e 61 itens.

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
  v_vendas integer;
  v_itens integer;
begin
  create temporary table _alvo on commit drop as
  select v.id as venda_id,
         coalesce(
           (select max(h.criado_em) from public.pedidos_cardapio_status_historico h
             where h.pedido_id = p.id and h.status = 'ENTREGUE'),
           p.updated_at) as entregue_em
    from public.pedidos_cardapio p
    join public.vendas v on v.id = p.venda_id
   where p.empresa_id = 'a56d65f1-be7e-4e0b-b7fa-912ef59ecf26'
     and p.numero_pedido in (38, 43, 44, 47, 56, 58, 64, 73, 76, 100, 102, 105)
     and p.status = 'ENTREGUE'
     and v.financeiro_baixado is true
     and v.data_baixa is null;

  select count(*) into v_vendas from _alvo;
  select count(*) into v_itens
    from public.movimentacoes m join _alvo a on a.venda_id = m.venda_id
   where m.tipo = 'venda' and m.data_baixa is null;

  if v_vendas <> 12 or v_itens <> 61 then
    raise exception 'Esperado 12 vendas e 61 itens; encontrado % e %. Nada foi alterado.', v_vendas, v_itens;
  end if;

  insert into public.backup_data_baixa_balcao (tabela, registro_id, data_baixa_anterior)
  select 'vendas', v.id, v.data_baixa from public.vendas v join _alvo a on a.venda_id = v.id
  on conflict do nothing;
  insert into public.backup_data_baixa_balcao (tabela, registro_id, data_baixa_anterior)
  select 'movimentacoes', m.id, m.data_baixa
    from public.movimentacoes m join _alvo a on a.venda_id = m.venda_id
   where m.tipo = 'venda' and m.data_baixa is null
  on conflict do nothing;

  update public.vendas v set data_baixa = a.entregue_em
    from _alvo a where v.id = a.venda_id and v.data_baixa is null;
  update public.movimentacoes m set data_baixa = a.entregue_em
    from _alvo a where m.venda_id = a.venda_id and m.tipo = 'venda' and m.data_baixa is null;
end $$;

-- Para desfazer (não executar junto):
--   update public.vendas v set data_baixa = b.data_baixa_anterior
--     from public.backup_data_baixa_balcao b where b.tabela = 'vendas' and b.registro_id = v.id;
--   update public.movimentacoes m set data_baixa = b.data_baixa_anterior
--     from public.backup_data_baixa_balcao b where b.tabela = 'movimentacoes' and b.registro_id = m.id;
