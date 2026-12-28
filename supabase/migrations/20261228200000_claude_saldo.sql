-- Badge de saldo da Claude (API) no sistema.
-- A Anthropic não deixa consultar o saldo pela chave da API; então:
--  * o dono informa o saldo (conferido no Console) e o sistema desconta o gasto
--    calculado pelos tokens que as funções de IA usam (claude_uso_log);
--  * se a Claude recusar por falta de crédito, as funções avisam e a badge fica
--    vermelha na hora (claude_marcar_sem_saldo).
-- Valores em dólar (o saldo do Console é em US$). Só super admin enxerga/edita.

create table if not exists public.claude_saldo_config (
  id integer primary key default 1 check (id = 1),
  saldo_informado_usd numeric(12,4) not null default 0,
  informado_em timestamptz,
  aviso_amarelo_usd numeric(12,4) not null default 10,
  aviso_vermelho_usd numeric(12,4) not null default 3,
  sem_saldo_em timestamptz,
  sem_saldo_motivo text,
  updated_at timestamptz not null default now()
);
insert into public.claude_saldo_config (id) values (1) on conflict do nothing;
alter table public.claude_saldo_config enable row level security;
revoke all on public.claude_saldo_config from anon, authenticated;

create table if not exists public.claude_uso_log (
  id bigint generated always as identity primary key,
  funcao text not null,
  modelo text not null,
  tokens_entrada integer not null default 0,
  tokens_saida integer not null default 0,
  custo_usd numeric(12,6) not null default 0,
  empresa_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists claude_uso_log_created_at_idx on public.claude_uso_log (created_at);
alter table public.claude_uso_log enable row level security;
revoke all on public.claude_uso_log from anon, authenticated;

-- Custo estimado em US$ (preço por milhão de tokens). Modelo desconhecido usa
-- um preço mais alto, para a estimativa errar pro lado seguro.
create or replace function public.claude_custo_usd(p_modelo text, p_entrada integer, p_saida integer)
returns numeric language sql immutable set search_path = public as $$
  select (coalesce(p_entrada, 0) * pe + coalesce(p_saida, 0) * ps) / 1000000.0
  from (
    select case
             when p_modelo ilike '%haiku-4-5%' then 1.0
             when p_modelo ilike '%haiku%'     then 1.0
             when p_modelo ilike '%opus%'      then 5.0
             else 3.0
           end as pe,
           case
             when p_modelo ilike '%haiku%'     then 5.0
             when p_modelo ilike '%opus%'      then 25.0
             else 15.0
           end as ps
  ) p;
$$;

-- Chamada pelas funções de IA (chave de serviço) depois de cada resposta OK.
-- Uma resposta OK também prova que há saldo: limpa o aviso de "sem saldo".
create or replace function public.claude_registrar_uso(
  p_funcao text, p_modelo text, p_tokens_entrada integer, p_tokens_saida integer, p_empresa_id uuid default null
) returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.claude_uso_log (funcao, modelo, tokens_entrada, tokens_saida, custo_usd, empresa_id)
  values (p_funcao, p_modelo, coalesce(p_tokens_entrada, 0), coalesce(p_tokens_saida, 0),
          public.claude_custo_usd(p_modelo, p_tokens_entrada, p_tokens_saida), p_empresa_id);
  update public.claude_saldo_config set sem_saldo_em = null, sem_saldo_motivo = null, updated_at = now()
   where id = 1 and sem_saldo_em is not null;
end $$;
revoke all on function public.claude_registrar_uso(text, text, integer, integer, uuid) from public, anon, authenticated;
grant execute on function public.claude_registrar_uso(text, text, integer, integer, uuid) to service_role;

create or replace function public.claude_marcar_sem_saldo(p_motivo text default null)
returns void language sql security definer set search_path = public as $$
  update public.claude_saldo_config
     set sem_saldo_em = now(), sem_saldo_motivo = left(p_motivo, 300), updated_at = now()
   where id = 1;
$$;
revoke all on function public.claude_marcar_sem_saldo(text) from public, anon, authenticated;
grant execute on function public.claude_marcar_sem_saldo(text) to service_role;

-- Dados da badge (só super admin).
create or replace function public.rpc_claude_saldo()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_super boolean;
  c public.claude_saldo_config%rowtype;
  v_gasto numeric := 0;
  v_gasto14 numeric := 0;
  v_dias_dados numeric := 0;
  v_saldo numeric;
  v_media numeric;
begin
  select coalesce(is_super_admin, false) into v_super from public.usuarios where id = auth.uid();
  if not coalesce(v_super, false) then
    raise exception 'Sem permissão.';
  end if;

  select * into c from public.claude_saldo_config where id = 1;

  if c.informado_em is not null then
    select coalesce(sum(custo_usd), 0) into v_gasto from public.claude_uso_log where created_at >= c.informado_em;
  end if;
  select coalesce(sum(custo_usd), 0),
         greatest(1, least(14, ceil(extract(epoch from (now() - coalesce(min(created_at), now()))) / 86400.0)))
    into v_gasto14, v_dias_dados
    from public.claude_uso_log where created_at >= now() - interval '14 days';

  v_saldo := case when c.informado_em is null then null else greatest(0, c.saldo_informado_usd - v_gasto) end;
  v_media := case when v_gasto14 > 0 then v_gasto14 / v_dias_dados else null end;

  return jsonb_build_object(
    'informado', c.informado_em is not null,
    'saldo_informado_usd', c.saldo_informado_usd,
    'informado_em', c.informado_em,
    'gasto_desde_informado_usd', round(v_gasto, 4),
    'saldo_estimado_usd', round(v_saldo, 4),
    'aviso_amarelo_usd', c.aviso_amarelo_usd,
    'aviso_vermelho_usd', c.aviso_vermelho_usd,
    'sem_saldo_em', c.sem_saldo_em,
    'gasto_medio_dia_usd', round(v_media, 4),
    'dias_restantes', case when v_saldo is not null and v_media is not null and v_media > 0 then floor(v_saldo / v_media) else null end
  );
end $$;
revoke all on function public.rpc_claude_saldo() from public, anon;
grant execute on function public.rpc_claude_saldo() to authenticated;

-- Informar o saldo (conferido no Console) e os limites de aviso (só super admin).
create or replace function public.rpc_claude_definir_saldo(p_saldo numeric, p_amarelo numeric default null, p_vermelho numeric default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_super boolean;
begin
  select coalesce(is_super_admin, false) into v_super from public.usuarios where id = auth.uid();
  if not coalesce(v_super, false) then
    raise exception 'Sem permissão.';
  end if;
  if p_saldo is null or p_saldo < 0 then
    raise exception 'Informe um saldo válido (zero ou mais).';
  end if;
  update public.claude_saldo_config
     set saldo_informado_usd = p_saldo,
         informado_em = now(),
         aviso_amarelo_usd = coalesce(p_amarelo, aviso_amarelo_usd),
         aviso_vermelho_usd = coalesce(p_vermelho, aviso_vermelho_usd),
         sem_saldo_em = null, sem_saldo_motivo = null,
         updated_at = now()
   where id = 1;
end $$;
revoke all on function public.rpc_claude_definir_saldo(numeric, numeric, numeric) from public, anon;
grant execute on function public.rpc_claude_definir_saldo(numeric, numeric, numeric) to authenticated;
