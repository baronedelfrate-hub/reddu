-- Registro dos erros do pagamento no cartão do cardápio público. Esses erros acontecem no navegador da cliente
-- (validação do cartão e autenticação 3DS direto com a Cielo) e antes ficavam só num aviso na tela dela, sem rastro
-- (caso Regina, pedido #109). Agora a tela chama rpc_registrar_erro_cartao e a equipe vê o último erro no pedido.
--
-- Só guarda etapa, código, mensagem e navegador. Nunca dados do cartão (a função ainda apaga sequências longas de dígitos).
-- A função é pública (a cliente não tem login), mas só grava para pedido online existente, não pago, criado nas
-- últimas 6 horas, com no máximo 30 registros por pedido, e textos truncados.
--
-- Para desfazer: drop function public.rpc_registrar_erro_cartao(uuid,text,text,text,text);
--   drop table public.cardapio_erros_cartao;

create table if not exists public.cardapio_erros_cartao (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  pedido_id uuid not null references public.pedidos_cardapio(id) on delete cascade,
  etapa text not null,
  codigo text,
  mensagem text,
  user_agent text,
  created_at timestamptz not null default now()
);

create index if not exists cardapio_erros_cartao_pedido_idx on public.cardapio_erros_cartao (pedido_id, created_at desc);

alter table public.cardapio_erros_cartao enable row level security;

drop policy if exists cardapio_erros_cartao_select on public.cardapio_erros_cartao;
create policy cardapio_erros_cartao_select on public.cardapio_erros_cartao
  for select to authenticated using (empresa_id = public.get_user_empresa_id());

revoke all on public.cardapio_erros_cartao from anon, authenticated;
grant select on public.cardapio_erros_cartao to authenticated;

create or replace function public.rpc_registrar_erro_cartao(
  p_pedido_id uuid,
  p_etapa text,
  p_codigo text default null,
  p_mensagem text default null,
  p_user_agent text default null
)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_pedido record;
begin
  select id, empresa_id, status_pagamento, forma_pagamento_online, created_at
    into v_pedido from pedidos_cardapio where id = p_pedido_id;

  if not found
     or v_pedido.forma_pagamento_online is null
     or v_pedido.status_pagamento = 'pago'
     or v_pedido.created_at < now() - interval '6 hours' then
    return;
  end if;

  if (select count(*) from cardapio_erros_cartao where pedido_id = p_pedido_id) >= 30 then
    return;
  end if;

  insert into cardapio_erros_cartao (empresa_id, pedido_id, etapa, codigo, mensagem, user_agent)
  values (
    v_pedido.empresa_id,
    p_pedido_id,
    left(regexp_replace(coalesce(nullif(trim(p_etapa), ''), 'desconhecida'), '\d{8,}', '#', 'g'), 40),
    left(regexp_replace(coalesce(p_codigo, ''), '\d{8,}', '#', 'g'), 80),
    left(regexp_replace(coalesce(p_mensagem, ''), '\d{8,}', '#', 'g'), 500),
    left(coalesce(p_user_agent, ''), 300)
  );
end;
$function$;

revoke all on function public.rpc_registrar_erro_cartao(uuid, text, text, text, text) from public;
grant execute on function public.rpc_registrar_erro_cartao(uuid, text, text, text, text) to anon, authenticated;
