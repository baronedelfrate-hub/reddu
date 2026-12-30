-- Pesquisa de experiência do cardápio online: depois de enviar o pedido, o cliente dá uma nota de 1 a 5
-- (e, se quiser, um comentário). Só guarda nota, comentário, data e o pedido; nenhum dado pessoal.
--
-- A cliente não tem login, então grava por função pública (rpc_enviar_pesquisa_cardapio) que só aceita:
--   * pedido online existente (origem 'app', não balcão), não cancelado, criado nas últimas 24 horas;
--   * uma resposta por pedido (a segunda é ignorada);
--   * nota de 1 a 5; comentário cortado em 500 caracteres.
-- Leitura: só usuário logado da mesma empresa. A tela fica no catálogo de telas e é liberada
-- apenas aos perfis que já têm Cupons (os de administrador).
--
-- Para desfazer: drop function public.rpc_enviar_pesquisa_cardapio(uuid,integer,text);
--   drop table public.cardapio_pesquisas;
--   delete from public.telas where chave = '/dashboard/cardapio/pesquisa';

create table if not exists public.cardapio_pesquisas (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  pedido_id uuid not null references public.pedidos_cardapio(id) on delete cascade,
  nota smallint not null check (nota between 1 and 5),
  comentario text,
  created_at timestamptz not null default now(),
  constraint cardapio_pesquisas_pedido_uk unique (pedido_id)
);

create index if not exists cardapio_pesquisas_empresa_idx on public.cardapio_pesquisas (empresa_id, created_at desc);

alter table public.cardapio_pesquisas enable row level security;

drop policy if exists cardapio_pesquisas_select on public.cardapio_pesquisas;
create policy cardapio_pesquisas_select on public.cardapio_pesquisas
  for select to authenticated using (empresa_id = public.get_user_empresa_id());

revoke all on public.cardapio_pesquisas from anon, authenticated;
grant select on public.cardapio_pesquisas to authenticated;

create or replace function public.rpc_enviar_pesquisa_cardapio(
  p_pedido_id uuid,
  p_nota integer,
  p_comentario text default null
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_pedido record;
  v_coment text;
begin
  if p_nota is null or p_nota < 1 or p_nota > 5 then
    raise exception 'Nota inválida.';
  end if;

  select id, empresa_id, origem, status, created_at
    into v_pedido from pedidos_cardapio where id = p_pedido_id;

  if not found
     or v_pedido.origem is distinct from 'app'
     or upper(coalesce(v_pedido.status, '')) = 'CANCELADO'
     or v_pedido.created_at < now() - interval '24 hours' then
    return;
  end if;

  v_coment := nullif(left(btrim(coalesce(p_comentario, '')), 500), '');

  insert into cardapio_pesquisas (empresa_id, pedido_id, nota, comentario)
  values (v_pedido.empresa_id, v_pedido.id, p_nota::smallint, v_coment)
  on conflict (pedido_id) do nothing;
end;
$function$;

revoke all on function public.rpc_enviar_pesquisa_cardapio(uuid, integer, text) from public;
grant execute on function public.rpc_enviar_pesquisa_cardapio(uuid, integer, text) to anon, authenticated;

-- Catálogo de telas: só os perfis que já têm Cupons enxergam a nova tela.
insert into public.telas (chave, nome, descricao, modulo, ordem, rota, ativo)
select '/dashboard/cardapio/pesquisa', 'Pesquisa de experiência', 'Notas e comentários dos clientes sobre o cardápio online',
       'Cardápio', 54, '/dashboard/cardapio/pesquisa', true
where not exists (select 1 from public.telas where chave = '/dashboard/cardapio/pesquisa');

insert into public.perfil_telas (perfil_id, tela_id)
select pt.perfil_id, nova.id
from public.perfil_telas pt
join public.telas cup on cup.id = pt.tela_id and cup.chave = '/dashboard/cardapio/cupons'
cross join (select id from public.telas where chave = '/dashboard/cardapio/pesquisa') nova
where not exists (
  select 1 from public.perfil_telas x where x.perfil_id = pt.perfil_id and x.tela_id = nova.id
);
