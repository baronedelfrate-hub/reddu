-- Aprendizado supervisionado da IA do WhatsApp: a equipe aprova (ou descarta) respostas que ela mesma
-- deu aos clientes, e as aprovadas viram exemplos para a IA (função cardapio-whatsapp-ia).
-- Nada vira exemplo sem aprovação humana.

create table if not exists public.ia_aprendizados (
  id uuid primary key default gen_random_uuid(),
  empresa_id uuid not null references public.empresas(id) on delete cascade,
  mensagem_resposta_id uuid,                  -- mensagem da equipe que originou o exemplo (não repete candidato)
  pergunta text not null check (char_length(pergunta) between 1 and 600),
  resposta text not null check (char_length(resposta) between 1 and 1500),
  status text not null default 'aprovado' check (status in ('aprovado', 'descartado')),
  decidido_por uuid default auth.uid(),
  created_at timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create unique index if not exists ia_aprendizados_msg_uniq
  on public.ia_aprendizados (empresa_id, mensagem_resposta_id) where mensagem_resposta_id is not null;
create index if not exists ia_aprendizados_empresa_status_idx
  on public.ia_aprendizados (empresa_id, status, created_at desc);

alter table public.ia_aprendizados enable row level security;

drop policy if exists ia_aprendizados_select on public.ia_aprendizados;
create policy ia_aprendizados_select on public.ia_aprendizados
  for select to authenticated using (empresa_id = public.get_user_empresa_id());

drop policy if exists ia_aprendizados_insert on public.ia_aprendizados;
create policy ia_aprendizados_insert on public.ia_aprendizados
  for insert to authenticated with check (empresa_id = public.get_user_empresa_id());

drop policy if exists ia_aprendizados_update on public.ia_aprendizados;
create policy ia_aprendizados_update on public.ia_aprendizados
  for update to authenticated
  using (empresa_id = public.get_user_empresa_id())
  with check (empresa_id = public.get_user_empresa_id());

revoke all on public.ia_aprendizados from anon, public;
revoke all on public.ia_aprendizados from authenticated;
grant select, insert, update on public.ia_aprendizados to authenticated;

create or replace function public.ia_aprendizados_toca_atualizado()
returns trigger language plpgsql set search_path = public as $$
begin
  new.atualizado_em := now();
  return new;
end;
$$;

drop trigger if exists trg_ia_aprendizados_atualizado on public.ia_aprendizados;
create trigger trg_ia_aprendizados_atualizado
  before update on public.ia_aprendizados
  for each row execute function public.ia_aprendizados_toca_atualizado();

-- Candidatos: respostas de texto da equipe (celular da loja ou painel) ligadas à última pergunta do
-- cliente nos 30 minutos anteriores. Fora ficam: avisos em massa (mesmo texto para 3+ conversas),
-- mensagens sem texto, avisos automáticos de pedido e o que já foi decidido. Respeita a segurança
-- por linha (roda com as permissões de quem chama, só da própria empresa).
create or replace function public.rpc_candidatos_aprendizado(p_limite int default 30)
returns table (mensagem_id uuid, pergunta text, resposta text, origem text, quando timestamptz)
language sql
stable
security invoker
set search_path = public
as $$
  with emp as (select public.get_user_empresa_id() as id),
  humanas as (
    select m.id, m.conversa_id, m.timestamp_mensagem as t, m.origem, btrim(m.conteudo) as resposta
    from public.whatsapp_mensagens m, emp
    where m.empresa_id = emp.id
      and m.from_me
      and m.origem in ('celular', 'painel')
      and m.tipo = 'text'
      and length(btrim(coalesce(m.conteudo, ''))) between 15 and 700
      and btrim(m.conteudo) !~ '^\['
      and btrim(m.conteudo) !~* '^(\*?not[ií]cia boa|\*?tudo certo|\*?obaa|\*?pedido #)'
      and m.timestamp_mensagem > now() - interval '60 days'
  ),
  em_massa as (
    select resposta from humanas group by resposta having count(distinct conversa_id) >= 3
  ),
  pares as (
    select h.id, h.origem, h.t, h.resposta, p.pergunta
    from humanas h
    cross join lateral (
      select btrim(c.conteudo) as pergunta
      from public.whatsapp_mensagens c
      where c.conversa_id = h.conversa_id
        and c.origem = 'cliente'
        and c.tipo = 'text'
        and c.timestamp_mensagem < h.t
        and c.timestamp_mensagem > h.t - interval '30 minutes'
        and length(btrim(coalesce(c.conteudo, ''))) >= 4
        and btrim(c.conteudo) !~ '^\['
      order by c.timestamp_mensagem desc
      limit 1
    ) p
    where h.resposta not in (select resposta from em_massa)
      and not exists (
        select 1 from public.ia_aprendizados a, emp
        where a.empresa_id = emp.id and a.mensagem_resposta_id = h.id
      )
  )
  select distinct on (resposta) id, pergunta, resposta, origem, t
  from pares
  order by resposta, t desc
  limit greatest(1, least(coalesce(p_limite, 30), 100));
$$;

revoke all on function public.rpc_candidatos_aprendizado(int) from anon, public;
grant execute on function public.rpc_candidatos_aprendizado(int) to authenticated;
