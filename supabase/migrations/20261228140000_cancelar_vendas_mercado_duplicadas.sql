-- Correção única (empresa Tô Coxinha): cancela 16 vendas de MERCADO que ficaram
-- PENDENTES, sem nenhum item (movimentacoes), e que são cópias de vendas já
-- conciliadas (mesmo mercado, mesmo dia, mesmo valor) ou tentativas anteriores
-- corrigidas depois. Cancelar evita contar o mesmo faturamento duas vezes.
--  * Mesmo padrão dos cancelamentos antigos: status = 'CANCELADO' e
--    financeiro_baixado = true (sai da lista de pendentes).
--  * Sem itens = nada de estoque nem nota fiscal a desfazer.
--  * O estado anterior fica em backup_cancelamento_mercados_vendas, para desfazer.
--  * A migration aborta se não encontrar exatamente 16 vendas (R$ 4.675,30).

create table if not exists public.backup_cancelamento_mercados_vendas (
  venda_id uuid primary key,
  empresa_id uuid not null,
  status text,
  financeiro_baixado boolean,
  data_baixa timestamptz,
  total_final numeric,
  cliente_referencia text,
  data_venda timestamptz,
  cancelado_em timestamptz not null default now()
);
alter table public.backup_cancelamento_mercados_vendas enable row level security;
revoke all on public.backup_cancelamento_mercados_vendas from anon, authenticated;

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
     and not exists (select 1 from public.movimentacoes m where m.venda_id = v.id)
     and left(v.id::text, 8) in (
       'd23241e8','3430a508','fd01e59d','4b01a22a','2560d238','d6fafac7','88700f3c','3499ccfb',
       '195f3e4c','6dbad7ac','ae09a8dd','58e2d6b9','8bfd829c','00fab357','0572ea94','02840dc1');

  select count(*), round(coalesce(sum(v.total_final), 0), 2) into v_n, v_total
    from public.vendas v join _alvo a on a.id = v.id;
  if v_n <> 16 or v_total <> 4675.30 then
    raise exception 'Esperado 16 vendas (R$ 4675,30); encontrado % (R$ %). Nada foi alterado.', v_n, v_total;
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
